& {
  $ErrorActionPreference = 'Stop'
  $lan = '192.168.1.245'
  $guest = '172.28.172.43'
  $mac = '192.168.1.158'
  $pin = 'REPLACE_TLS_SHA256'
  $admin = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
  if (!$admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run as administrator' }
  if ((Get-VM -Name HomeServer).State -ne 'Running') { throw 'Start HomeServer first' }
  $nic = Get-NetIPAddress -IPAddress $lan -AddressFamily IPv4
  if (@($nic).Count -ne 1) { throw 'Check Wi-Fi IP' }
  $profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
  if (!$profiles.Count -or ($profiles | Where-Object { $_.Enabled -ne 'True' -or $_.AllowLocalFirewallRules -eq 'False' })) {
    throw 'Check firewall policy with administrator. No changes.'
  }
  function Assert-StageFirewallRule($active, $action) {
    # ActiveStore can return multiple statuses for an Any-profile rule.
    $states = @(($active.EnforcementStatus -join ' ') -split '[,\s]+' | Where-Object { $_ })
    $applied = @($states | Where-Object { $_ -in 'Enforced','Full' })
    $unexpected = @($states | Where-Object { $_ -notin 'Enforced','Full','ProfileInactive','InactiveProfile' })
    if (@($active).Count -ne 1 -or $active.Enabled -ne 'True' -or $active.Action -ne $action -or
        !$applied.Count -or $unexpected.Count) {
      throw "Firewall policy: $action Enabled=$($active.Enabled) Status=$states"
    }
  }
  $tcp = [Net.Sockets.TcpClient]::new()
  try {
    if (!$tcp.ConnectAsync($guest,8443).Wait(5000)) { throw 'Check guest IP' }
    $tcp.ReceiveTimeout = 5000
    $tls = [Net.Security.SslStream]::new($tcp.GetStream(),$false, { param($s,$cert,$chain,$errors)
      $sha = [Security.Cryptography.SHA256]::Create()
      try { return ([BitConverter]::ToString($sha.ComputeHash($cert.GetRawCertData())).Replace('-','') -eq $pin) }
      finally { $sha.Dispose() }
    })
    $tls.AuthenticateAsClient($lan)
    if ([datetime]::Parse($tls.RemoteCertificate.GetExpirationDateString()) -lt (Get-Date)) { throw 'Certificate expired' }
  } finally { $tcp.Dispose() }
  $phone = (Read-Host 'iPhone Wi-Fi IPv4 (192.168.1.x), Enter for Mac only').Trim()
  $allowed = @($mac)
  if ($phone) {
    if ($phone -notmatch '^192\.168\.1\.([1-9][0-9]{0,2})$' -or [int]$Matches[1] -gt 254 -or $phone -in @($lan,$mac)) { throw 'Check phone IP' }
    $allowed += $phone
  }
  $power = Read-Host 'Start VM on boot and disable AC sleep/hibernate including lid close? y/N'
  $blocked = @()
  $first = '0.0.0.0'
  foreach ($n in ($allowed | ForEach-Object { [int]$_.Split('.')[3] } | Sort-Object)) {
    $last = "192.168.1.$($n-1)"
    if ($first -ne "192.168.1.$n") { $blocked += "$first-$last" }
    $first = "192.168.1.$($n+1)"
  }
  $blocked += "$first-255.255.255.255"
  $rule = 'TripPocket-HomeServer-Stage-8443'
  $key = 'HKLM:\SYSTEM\CurrentControlSet\Services\PortProxy\v4tov4\tcp'
  # A first install has no value for this port. Keep registry access errors fatal.
  $old = $null
  if (Test-Path -LiteralPath $key) {
    $registry = Get-Item -LiteralPath $key
    try { $old = $registry.GetValue("$lan/8443", $null) }
    finally { $registry.Dispose() }
  }
  $owned = Get-NetFirewallRule -Name "$rule-Allow" -ErrorAction SilentlyContinue
  if ($old -and (!$owned -or $old -ne "$guest/8443")) { throw 'Existing port proxy. No changes.' }
  if (!$old -and (Get-NetTCPConnection -LocalPort 8443 -State Listen -ErrorAction SilentlyContinue)) { throw 'Port in use' }
  function Remove-StageProxy {
    netsh.exe interface portproxy delete v4tov4 listenaddress=$lan listenport=8443 | Out-Null
    if ($LASTEXITCODE) { throw 'Could not remove stage proxy' }
  }
  if ($old) { Remove-StageProxy }
  foreach ($suffix in 'Allow','Block') {
    Get-NetFirewallRule -Name "$rule-$suffix" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  }
  $params = @{Direction='Inbound'; Protocol='TCP'; LocalPort=8443; LocalAddress=$lan; Profile='Any'; InterfaceAlias=$nic.InterfaceAlias}
  foreach ($action in 'Block','Allow') {
    $scope = if ($action -eq 'Allow') { $allowed } else { $blocked }
    $name = "$rule-$action"
    New-NetFirewallRule @params -Name $name -DisplayName $name -Action $action -RemoteAddress $scope | Out-Null
    $active = Get-NetFirewallRule -PolicyStore ActiveStore -Name $name
    Assert-StageFirewallRule $active $action
  }
  netsh.exe interface portproxy add v4tov4 listenaddress=$lan listenport=8443 connectaddress=$guest connectport=8443
  if ($LASTEXITCODE) { throw 'Could not add proxy' }
  Start-Sleep -Seconds 3
  if (!(Get-NetTCPConnection -LocalAddress $lan -LocalPort 8443 -State Listen -ErrorAction SilentlyContinue)) {
    Remove-StageProxy
    throw 'No listener. Check IP Helper.'
  }
  Write-Host "READY https://$lan`:8443/  Allowed: $allowed"
  if ($power -eq 'y') {
    Set-VM -Name HomeServer -AutomaticStartAction Start -AutomaticStartDelay 30 -AutomaticStopAction ShutDown
    foreach ($setting in 'SUB_SLEEP STANDBYIDLE','SUB_SLEEP HIBERNATEIDLE','SUB_BUTTONS LIDACTION') {
      $parts = $setting.Split(' ')
      powercfg.exe /setacvalueindex SCHEME_CURRENT $parts[0] $parts[1] 0
      if ($LASTEXITCODE) { throw "Check power policy: $setting" }
    }
    powercfg.exe /setactive SCHEME_CURRENT
    if ($LASTEXITCODE) { throw 'Check power policy' }
    Write-Host 'VM autostart and AC settings applied'
  }
}
