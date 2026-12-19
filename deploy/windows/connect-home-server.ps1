# Fill the four values below before pasting the whole block into elevated PowerShell.
# This is local LAN access, not an Internet-facing deployment.
& {
  $ErrorActionPreference = 'Stop'
  $hsWindowsIp = ''
  $hsMacIp = ''
  $hsVmIp = ''
  $hsPublicKey = ''
  $hsPort = 2222
  $hsAllowName = 'HomeServer-SshMac-Allow'
  $hsBlockName = 'HomeServer-SshMac-BlockOthers'

  function ConvertTo-HsIPv4Number([string]$Address) {
    $hsParsed = [Net.IPAddress]::Parse($Address)
    if ($hsParsed.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork) { throw 'IPv4 required.' }
    $hsBytes = $hsParsed.GetAddressBytes()
    return ([uint64]$hsBytes[0] * 16777216 + [uint64]$hsBytes[1] * 65536 + [uint64]$hsBytes[2] * 256 + [uint64]$hsBytes[3])
  }
  function ConvertFrom-HsIPv4Number([uint64]$Number) {
    return (@(
      [Math]::Floor($Number / 16777216),
      ([Math]::Floor($Number / 65536) % 256),
      ([Math]::Floor($Number / 256) % 256),
      ($Number % 256)
    ) -join '.')
  }

  $hsPrincipal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $hsPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Open PowerShell with Run as administrator.'
  }
  foreach ($hsAddress in @($hsWindowsIp, $hsMacIp, $hsVmIp)) {
    $null = ConvertTo-HsIPv4Number $hsAddress
    if ($hsAddress -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)') {
      throw 'Only private RFC1918 IPv4 addresses are accepted.'
    }
  }
  if ($hsWindowsIp -eq $hsMacIp -or $hsWindowsIp -eq $hsVmIp -or $hsMacIp -eq $hsVmIp) {
    throw 'Windows, Mac and VM must have different addresses.'
  }
  if ($hsPublicKey -notmatch '^ssh-ed25519 [A-Za-z0-9+/]{68}( [A-Za-z0-9_.@-]+)?$') {
    throw 'A single valid Ed25519 public key is required. Never paste a private key.'
  }
  $hsSsh = Join-Path $env:WINDIR 'System32\OpenSSH\ssh.exe'
  if (-not (Test-Path -LiteralPath $hsSsh)) { throw 'Windows OpenSSH client is not installed.' }
  $hsWifi = @(Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias 'Wi-Fi' | Where-Object IPAddress -eq $hsWindowsIp)
  if ($hsWifi.Count -ne 1) { throw 'The expected Windows IP is not assigned to Wi-Fi. No changes made.' }
  if ((Get-VM -Name 'HomeServer').State -ne 'Running') { throw 'HomeServer VM must be running.' }
  $hsProfiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
  if (@($hsProfiles | Where-Object { $_.Enabled -ne 'True' }).Count -gt 0) {
    throw 'Windows Firewall must be enabled. This script does not change firewall policy.'
  }
  if (@($hsProfiles | Where-Object { $_.AllowLocalFirewallRules -eq 'False' }).Count -gt 0) {
    throw 'Policy forbids local firewall rules. Ask the administrator; policy was not changed.'
  }
  foreach ($hsRuleName in @($hsAllowName, $hsBlockName)) {
    if (Get-NetFirewallRule -Name $hsRuleName -ErrorAction SilentlyContinue) {
      throw 'A HomeServer SSH rule already exists. Keep it and report this message; no rules were overwritten.'
    }
  }
  foreach ($hsMode in @('v4tov4', 'v4tov6', 'v6tov4', 'v6tov6')) {
    $hsRegistry = 'HKLM:\SYSTEM\CurrentControlSet\Services\PortProxy\' + $hsMode + '\tcp'
    if (Test-Path -LiteralPath $hsRegistry) {
      $hsEntries = (Get-ItemProperty -LiteralPath $hsRegistry).PSObject.Properties
      if (@($hsEntries | Where-Object { $_.Name -match ('/' + $hsPort + '$') }).Count -gt 0) {
        throw 'A port proxy already uses this port. It was not changed.'
      }
    }
  }
  if (@(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq $hsPort).Count -gt 0) {
    throw 'TCP port 2222 is already in use. No changes made.'
  }
  if ((Get-Service iphlpsvc).StartType -eq 'Disabled') {
    throw 'IP Helper is disabled. Ask the administrator; policy was not changed.'
  }
  if (-not (Test-NetConnection -ComputerName $hsVmIp -Port 22 -InformationLevel Quiet)) {
    throw 'Ubuntu SSH is not reachable from Windows. Check the VM address and OpenSSH installation.'
  }

  # Install only the public key in the guest. Keep existing keys and password
  # authentication until an independent key login from the Mac is verified.
  $hsGuestScript = @'
set -eu
test "$(id -un)" = serveradmin
test "$(hostname)" = home-server
test "$HOME" = /home/serveradmin
test ! -L "$HOME/.ssh"
test ! -L "$HOME/.ssh/authorized_keys"
umask 077
mkdir -p "$HOME/.ssh"
test "$(stat -c %u "$HOME/.ssh")" = "$(id -u)"
chmod 700 "$HOME/.ssh"
if test -e "$HOME/.ssh/authorized_keys"; then
  test -f "$HOME/.ssh/authorized_keys"
  test "$(stat -c %u "$HOME/.ssh/authorized_keys")" = "$(id -u)"
fi
key=$(printf %s __PUBLIC_KEY_BASE64__ | base64 -d)
line="restrict,pty $key"
touch "$HOME/.ssh/authorized_keys"
chmod 600 "$HOME/.ssh/authorized_keys"
if ! grep -Fxq -- "$line" "$HOME/.ssh/authorized_keys"; then
  printf '\n%s\n' "$line" >> "$HOME/.ssh/authorized_keys"
fi
printf 'HOST_KEY: '
cat /etc/ssh/ssh_host_ed25519_key.pub
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
printf 'GUEST_KEY_INSTALLED\n'
'@
  $hsKeyBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($hsPublicKey))
  $hsGuestScript = $hsGuestScript.Replace('__PUBLIC_KEY_BASE64__', $hsKeyBase64).Replace("`r", '')
  $hsPayload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($hsGuestScript))
  Write-Host 'Connecting directly to Ubuntu. Enter its password locally when asked.'
  Write-Host 'On the first connection verify the SSH fingerprint in the VM console before answering yes.'
  $hsOutput = @(& $hsSsh -T -o StrictHostKeyChecking=ask -o HostKeyAlgorithms=ssh-ed25519 -o ConnectTimeout=10 "serveradmin@$hsVmIp" "echo $hsPayload | base64 -d | bash")
  if ($LASTEXITCODE -ne 0 -or -not ($hsOutput -contains 'GUEST_KEY_INSTALLED')) {
    $hsOutput | ForEach-Object { Write-Host $_ }
    throw 'Guest key installation failed. No Windows forwarding or firewall rules created.'
  }

  # The explicit deny complements the allow. A pre-existing broad allow rule
  # cannot accidentally admit the rest of the LAN to this new listener.
  [uint64]$hsMacNumber = ConvertTo-HsIPv4Number $hsMacIp
  $hsDenied = @(
    ('0.0.0.0-' + (ConvertFrom-HsIPv4Number ($hsMacNumber - 1))),
    ((ConvertFrom-HsIPv4Number ($hsMacNumber + 1)) + '-255.255.255.255')
  )
  $hsCreatedRules = @()
  $hsProxyAttempted = $false
  try {
    New-NetFirewallRule -Name $hsBlockName -DisplayName 'HomeServer SSH: block other addresses' -Direction Inbound -Action Block -Enabled True -Profile Any -Protocol TCP -LocalAddress $hsWindowsIp -LocalPort $hsPort -RemoteAddress $hsDenied -EdgeTraversalPolicy Block | Out-Null
    $hsCreatedRules += $hsBlockName
    New-NetFirewallRule -Name $hsAllowName -DisplayName 'HomeServer SSH: allow this Mac' -Direction Inbound -Action Allow -Enabled True -Profile Any -Protocol TCP -LocalAddress $hsWindowsIp -LocalPort $hsPort -RemoteAddress $hsMacIp -EdgeTraversalPolicy Block | Out-Null
    $hsCreatedRules += $hsAllowName
    foreach ($hsRuleName in $hsCreatedRules) {
      $hsActive = Get-NetFirewallRule -PolicyStore ActiveStore -Name $hsRuleName
      if ($hsActive.Enabled -ne 'True' -or $hsActive.PrimaryStatus -ne 'OK') {
        throw 'The local firewall rules are not effective. Corporate policies were not bypassed.'
      }
    }
    Start-Service iphlpsvc
    $hsProxyAttempted = $true
    & netsh.exe interface portproxy add v4tov4 "listenaddress=$hsWindowsIp" "listenport=$hsPort" "connectaddress=$hsVmIp" connectport=22 protocol=tcp | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Port proxy creation failed.' }
    Write-Host 'READY: SSH forwarding configured. It is not yet verified from the Mac.'
    Write-Host ("Windows {0}:{1} -> Ubuntu {2}:22; allowed Mac {3}" -f $hsWindowsIp, $hsPort, $hsVmIp, $hsMacIp)
    $hsOutput | ForEach-Object { Write-Host $_ }
  } catch {
    if ($hsProxyAttempted) {
      & netsh.exe interface portproxy delete v4tov4 "listenaddress=$hsWindowsIp" "listenport=$hsPort" protocol=tcp | Out-Null
      if ($LASTEXITCODE -ne 0) { Write-Warning 'Could not remove the attempted proxy. Keep the deny rule and report this error.'; throw }
    }
    foreach ($hsRuleName in $hsCreatedRules) {
      Remove-NetFirewallRule -Name $hsRuleName
    }
    throw
  }
}
