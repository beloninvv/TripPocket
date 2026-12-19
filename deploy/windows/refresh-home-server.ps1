# Fill these values from the verified Mac SSH profile and the HomeServer VM.
# Run in elevated Windows PowerShell. No changes to firewall rules or services.
& {
  $ErrorActionPreference = 'Stop'
  $hsWindows = ''
  $hsMac = ''
  $hsGuestHint = ''
  $hsHostKey = ''
  $hsPort = 2222

  function Test-HomeServerKey([string]$Address, [int]$Port) {
    # Compare against a separately verified host key. Never trust a new key.
    $hsScan = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh-keyscan.exe'
    # Windows PowerShell 5.1 can treat the SSH banner on stderr as an error.
    $ErrorActionPreference = 'Continue'
    if (Test-Path -LiteralPath $hsScan) {
      $hsLines = @(& $hsScan -T 4 -p $Port -t ed25519 $Address 2>$null)
      foreach ($hsLine in $hsLines) {
        $hsParts = $hsLine.Trim() -split '\s+'
        if ($hsParts.Count -ge 3 -and $hsParts[1] -ceq 'ssh-ed25519') {
          if ($hsParts[2] -ceq $hsHostKey) { return $true }
          Write-Host "$Address KEY_MISMATCH"
          return $false
        }
      }
    }
    # Some Windows builds cannot negotiate with keyscan. Use the regular
    # client with the pinned key and no credentials. Check the completed
    # key exchange, not the expected nonzero exit from user authentication.
    $ErrorActionPreference = 'Stop'
    $hsSsh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
    $hsPin = [IO.Path]::GetTempFileName()
    try {
      [IO.File]::WriteAllText($hsPin, "homeserver-pinned ssh-ed25519 $hsHostKey" + [Environment]::NewLine, [Text.Encoding]::ASCII)
      $hsOptions = @('-F','NUL','-v','-T','-p',"$Port",'-o','ConnectTimeout=5',
        '-o','HostKeyAlgorithms=ssh-ed25519','-o','HostKeyAlias=homeserver-pinned',
        '-o','StrictHostKeyChecking=yes','-o','CheckHostIP=no','-o','GlobalKnownHostsFile=NUL',
        '-o',('UserKnownHostsFile="' + $hsPin.Replace('\','/') + '"'),
        '-o','BatchMode=yes','-o','PreferredAuthentications=none','-o','PubkeyAuthentication=no',
        '-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no')
      $ErrorActionPreference = 'Continue'
      $hsTrace = @(& $hsSsh @hsOptions "serveradmin@$Address" true 2>&1) -join [Environment]::NewLine
      if ($hsTrace -match 'SSH2_MSG_NEWKEYS received' -and $hsTrace -match 'is known and matches the ED25519 host key') {
        Write-Host "$Address PIN_OK_SSH"
        return $true
      }
      if ($hsTrace -match 'REMOTE HOST IDENTIFICATION HAS CHANGED') { Write-Host "$Address KEY_MISMATCH" }
      else { Write-Host "$Address SSH_HANDSHAKE_FAILED" }
    } finally { Remove-Item -LiteralPath $hsPin -Force -ErrorAction Stop }
    return $false
  }

  function Get-HomeServerTarget {
    $hsPath = 'HKLM:\SYSTEM\CurrentControlSet\Services\PortProxy\v4tov4\tcp'
    return (Get-Item -LiteralPath $hsPath).GetValue("$hsWindows/$hsPort")
  }

  function Test-HomeServerListener {
    return (@(Get-NetTCPConnection -State Listen | Where-Object {
      $_.LocalAddress -eq $hsWindows -and $_.LocalPort -eq $hsPort
    }).Count -gt 0)
  }

  if ($hsHostKey -cnotmatch '^[A-Za-z0-9+/]{68}$' -or -not $hsWindows -or -not $hsMac) {
    throw 'Fill in the trusted addresses and the base64 part of the verified Ed25519 host key.'
  }
  $hsVm = Get-VM -Name HomeServer
  $hsWiFi = @(Get-NetIPAddress -InterfaceAlias 'Wi-Fi' -AddressFamily IPv4 | Select-Object -ExpandProperty IPAddress)
  $hsOld = Get-HomeServerTarget
  $hsListening = Test-HomeServerListener
  $hsHelper = (Get-Service -Name iphlpsvc).Status
  Write-Host "WiFi=$hsWiFi VM=$($hsVm.State) Helper=$hsHelper"
  Write-Host "Listen2222=$hsListening Target=$hsOld"
  $hsProfiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
  $hsSafe = $hsProfiles.Count -gt 0 -and @($hsProfiles | Where-Object {
    $_.Enabled -ne 'True' -or $_.AllowLocalFirewallRules -eq 'False'
  }).Count -eq 0
  foreach ($hsName in @('Allow', 'BlockOthers')) {
    $hsRule = Get-NetFirewallRule -Name "HomeServer-SshMac-$hsName" -PolicyStore ActiveStore -ErrorAction SilentlyContinue
    if (-not $hsRule) {
      Write-Host "$hsName=MISSING"
      $hsSafe = $false
      continue
    }
    $hsAddress = $hsRule | Get-NetFirewallAddressFilter
    $hsPorts = $hsRule | Get-NetFirewallPortFilter
    $hsRemote = $hsAddress.RemoteAddress -join ','
    Write-Host "$hsName=$($hsRule.Enabled) $($hsRule.EnforcementStatus) remote=$hsRemote"
    $hsAction = if ($hsName -eq 'Allow') { 'Allow' } else { 'Block' }
    if ($hsRule.Enabled -ne 'True' -or $hsRule.Direction -ne 'Inbound' -or
        $hsRule.Action -ne $hsAction -or $hsRule.PrimaryStatus -ne 'OK' -or
        ($hsAddress.LocalAddress -join ',') -ne $hsWindows -or
        ($hsPorts.LocalPort -join ',') -ne "$hsPort" -or $hsPorts.Protocol -ne 'TCP' -or
        ($hsName -eq 'Allow' -and $hsRemote -ne $hsMac)) { $hsSafe = $false }
  }
  if ($hsWiFi -notcontains $hsWindows -or $hsVm.State -ne 'Running' -or $hsHelper -ne 'Running') {
    throw 'Check Wi-Fi, VM and IP Helper. No changes.'
  }
  $hsAdapter = @(Get-VMNetworkAdapter -VMName HomeServer | Where-Object SwitchName -eq 'Default Switch')
  if ($hsAdapter.Count -ne 1) { throw 'Expected one HomeServer adapter on Default Switch.' }
  $hsDevice = $hsAdapter[0].MacAddress -replace '[:-]', ''
  $hsSwitch = 'vEthernet (Default Switch)'
  $hsCandidates = @($hsAdapter[0].IPAddresses)
  if ($hsDevice -match '^[0-9A-Fa-f]{12}$' -and $hsDevice -ne '000000000000') {
    $hsCandidates += @(Get-NetNeighbor -InterfaceAlias $hsSwitch -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { ($_.LinkLayerAddress -replace '[:-]', '') -eq $hsDevice } |
      Select-Object -ExpandProperty IPAddress)
  }
  if ($hsGuestHint -and $hsCandidates -notcontains $hsGuestHint) { $hsCandidates += $hsGuestHint }
  $hsCandidates = @($hsCandidates | Where-Object {
    $_ -match '^(172\.(1[6-9]|2[0-9]|3[01])|192\.168|10\.\d{1,3})\.\d{1,3}\.\d{1,3}$'
  } | Select-Object -Unique)
  $hsVerified = @()
  foreach ($hsIp in $hsCandidates) {
    $hsRoutes = @(Find-NetRoute -RemoteIPAddress $hsIp | Select-Object -ExpandProperty InterfaceAlias -Unique)
    if ($hsRoutes -notcontains $hsSwitch) {
      Write-Host "$hsIp ROUTE_NOT_DEFAULT_SWITCH via=$hsRoutes"
      continue
    }
    if (Test-HomeServerKey $hsIp 22) { $hsVerified += $hsIp }
  }
  Write-Host "Candidates=$hsCandidates Verified=$hsVerified"
  if ($hsVerified.Count -eq 0) { throw 'No verified address. See checks above. No changes.' }
  if ($hsVerified.Count -gt 1) { throw 'Multiple verified addresses. No changes.' }
  $hsGuest = $hsVerified[0]
  if (-not $hsSafe -or $hsOld -notmatch '^(172\.(1[6-9]|2[0-9]|3[01])|192\.168|10\.\d{1,3})\.\d{1,3}\.\d{1,3}/22$') {
    throw 'Unexpected firewall or forwarding settings. No changes.'
  }
  if ($hsOld -ne "$hsGuest/22" -or -not $hsListening) {
    if ((Get-HomeServerTarget) -ne $hsOld) { throw 'Rule changed during checks. No changes.' }
    $hsNetsh = Join-Path $env:SystemRoot 'System32\netsh.exe'
    & $hsNetsh interface portproxy set v4tov4 "listenaddress=$hsWindows" "listenport=$hsPort" "connectaddress=$hsGuest" connectport=22 protocol=tcp
    if ($LASTEXITCODE -ne 0 -or (Get-HomeServerTarget) -ne "$hsGuest/22") { throw 'Could not verify the proxy update.' }
    Start-Sleep -Seconds 2
  }
  if (-not (Test-HomeServerListener)) { throw 'Windows is not listening on the configured Wi-Fi address.' }
  Write-Host "OK: $hsWindows port $hsPort -> $hsGuest port 22. Check from Mac."
}
