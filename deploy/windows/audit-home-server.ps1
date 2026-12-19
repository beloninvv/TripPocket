& {
  # Read-only. No event text, product keys, user names or corporate identifiers.
  $ErrorActionPreference = 'Stop'
  function Report-Check($label, [scriptblock]$check) {
    try {
      $items = @(& $check)
      if (!$items.Count) { throw 'Empty' }
      Write-Host "$label=$($items -join ' ')"
    } catch { Write-Host "$label=UNKNOWN" }
  }
  Write-Host '--- HomeServer audit ---'
  Report-Check 'Windows' {
    $os = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    "$($os.DisplayVersion) $($os.CurrentBuild).$($os.UBR)"
  }
  Report-Check 'ESU2' {
    $lic = Get-CimInstance SoftwareLicensingProduct -Filter "ID='1043add5-23b1-4afb-9a0f-64343c8f3f8d'"
    if ($lic) { "Licensed=$($lic.LicenseStatus -eq 1)" } else { 'NotDetected' }
  }
  Report-Check 'Defender' {
    $mp = Get-MpComputerStatus
    "AV=$($mp.AntivirusEnabled) realtime=$($mp.RealTimeProtectionEnabled) ageDays=$($mp.AntivirusSignatureAge)"
  }
  Report-Check 'Disk' {
    $vol = Get-BitLockerVolume -MountPoint $env:SystemDrive
    "BitLocker=$($vol.ProtectionStatus) freeGB=$([math]::Round((Get-PSDrive C).Free/1GB,1))"
  }
  Report-Check 'Firewall' {
    foreach ($f in (Get-NetFirewallProfile -PolicyStore ActiveStore)) {
      "$($f.Name):$($f.Enabled)/$($f.DefaultInboundAction)/local:$($f.AllowLocalFirewallRules)"
    }
  }
  Report-Check 'VM' {
    $vm = Get-VM -Name HomeServer
    "$($vm.State) boot=$($vm.AutomaticStartAction) stop=$($vm.AutomaticStopAction) defaultSwitch=$(@(Get-VMNetworkAdapter -VMName HomeServer | Where-Object SwitchName -eq 'Default Switch').Count)"
  }
  foreach ($port in 2222,8443) {
    Report-Check "TCP$port" {
      $listeners = @(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq $port)
      $key = Get-Item -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\PortProxy\v4tov4\tcp'
      try { $target = $key.GetValue("192.168.1.245/$port", '') } finally { $key.Dispose() }
      $expected = if ($port -eq 2222) { '172.28.172.43/22' } else { '172.28.172.43/8443' }
      "singleLAN=$($listeners.Count -eq 1 -and $listeners[0].LocalAddress -eq '192.168.1.245') targetOK=$($target -eq $expected)"
    }
  }
  foreach ($name in 'HomeServer-SshMac-Allow','HomeServer-SshMac-BlockOthers','TripPocket-HomeServer-Stage-8443-Allow','TripPocket-HomeServer-Stage-8443-Block') {
    Report-Check $name {
      $r = Get-NetFirewallRule -PolicyStore ActiveStore -Name $name
      $addr = $r | Get-NetFirewallAddressFilter
      $p = $r | Get-NetFirewallPortFilter
      $scope = @($addr.RemoteAddress | Sort-Object) -join ','
      $expected = switch ($name) {
        'HomeServer-SshMac-Allow' { '192.168.1.158' }
        'HomeServer-SshMac-BlockOthers' { '0.0.0.0-192.168.1.157,192.168.1.159-255.255.255.255' }
        'TripPocket-HomeServer-Stage-8443-Allow' { '192.168.1.145,192.168.1.158' }
        'TripPocket-HomeServer-Stage-8443-Block' { '0.0.0.0-192.168.1.144,192.168.1.146-192.168.1.157,192.168.1.159-255.255.255.255' }
      }
      "$($r.Enabled) $($r.Direction) $($r.Action) $($p.Protocol)/$($p.LocalPort) scopeOK=$($scope -eq $expected -and ($addr.LocalAddress -join ',') -eq '192.168.1.245') $($r.EnforcementStatus)"
    }
  }
  Write-Host '--- End ---'
}
