& {
  $ErrorActionPreference = 'Stop'
  $lan = '192.168.1.245'
  $guest = (Read-Host 'HomeServer eth0 IPv4 (Enter = 172.28.172.43)').Trim()
  if (!$guest) { $guest = '172.28.172.43' }
  if ($guest -notmatch '^172\.(1[6-9]|2[0-9]|3[01])\.[0-9]{1,3}\.[0-9]{1,3}$' -or ([ipaddress]$guest).IPAddressToString -ne $guest) { throw 'Check IPv4' }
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
  # Pinned HTTPS above identifies the guest. Keep the existing SSH host key check on the Mac.
  $link = @(Get-VMNetworkAdapter -VMName HomeServer | Where-Object SwitchName -eq 'Default Switch')
  $neighbor = @(Get-NetNeighbor -InterfaceAlias 'vEthernet (Default Switch)' -IPAddress $guest)
  if ($link.Count -ne 1 -or $neighbor.Count -ne 1 -or ($neighbor[0].LinkLayerAddress -replace '[:-]','') -ne $link[0].MacAddress) { throw 'VM network identity mismatch' }
  $key = Get-Item -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\PortProxy\v4tov4\tcp'
  try {
    foreach ($pair in @(@(2222,22),@(8443,8443))) {
      $port,$dest = $pair
      $old = $key.GetValue("$lan/$port")
      if ($old -notmatch "^172\.(1[6-9]|2[0-9]|3[01])\.\d+\.\d+/$dest$") { throw "Unexpected proxy $port" }
    }
    foreach ($pair in @(@(2222,22),@(8443,8443))) {
      $port,$dest = $pair
      if ($key.GetValue("$lan/$port") -ne "$guest/$dest") {
        netsh.exe interface portproxy set v4tov4 "listenaddress=$lan" "listenport=$port" "connectaddress=$guest" "connectport=$dest" protocol=tcp
        if ($LASTEXITCODE -or $key.GetValue("$lan/$port") -ne "$guest/$dest") { throw "Check proxy $port" }
      }
      Write-Host "OK $port -> $guest/$dest"
    }
  } finally { $key.Dispose() }
  Start-Sleep -Seconds 2
  $listening = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalAddress -eq $lan -and $_.LocalPort -in 2222,8443 })
  Write-Host "Listeners=$($listening.Count) of 2"
}
