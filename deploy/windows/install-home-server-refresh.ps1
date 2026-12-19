& {
  $ErrorActionPreference = 'Stop'
  $task = 'HomeServer-RefreshPorts'
  $description = 'HomeServer: refresh existing 2222 and 8443 proxies after Hyper-V address changes.'
  $admin = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
  if (!$admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run as administrator' }
  if (![Environment]::Is64BitProcess) { throw 'Use 64-bit PowerShell' }
  $worker = {
    param([switch]$CheckOnly)
    $ErrorActionPreference = 'Stop'
    $lan = '192.168.1.245'
    $switchName = 'vEthernet (Default Switch)'
    $nicMac = 'REPLACE_VM_MAC'
    $ports = [ordered]@{'2222'='22';'8443'='8443'}
    function Read-Proxy($port) {
      $key = Get-Item -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Services\PortProxy\v4tov4\tcp'
      try { return $key.GetValue($lan+'/'+$port) } finally { $key.Dispose() }
    }
    function Test-GuestKey($ip) {
      # Verify the SSH key exchange without passwords, private keys or a remote login.
      $ssh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
      if (!(Test-Path -LiteralPath $ssh)) { throw 'Windows OpenSSH Client is required' }
      $pin = [IO.Path]::GetTempFileName()
      try {
        $line = 'home-pinned ssh-ed25519 REPLACE_ED25519_BASE64'
        [IO.File]::WriteAllText($pin,$line+[Environment]::NewLine,[Text.Encoding]::ASCII)
        $q = [char]34
        $options = @('-F','NUL','-v','-T','-p','22','-o','ConnectTimeout=5',
          '-o','HostKeyAlgorithms=ssh-ed25519','-o','HostKeyAlias=home-pinned',
          '-o','StrictHostKeyChecking=yes','-o','CheckHostIP=no','-o','GlobalKnownHostsFile=NUL',
          '-o',('UserKnownHostsFile='+$q+$pin.Replace('\','/')+$q),
          '-o','BatchMode=yes','-o','PreferredAuthentications=none','-o','PubkeyAuthentication=no',
          '-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no')
        $ErrorActionPreference = 'Continue'
        $trace = @(& $ssh @options ('serveradmin@'+$ip) true 2>&1) -join [Environment]::NewLine
        return ($trace -match 'SSH2_MSG_NEWKEYS received' -and $trace -match 'is known and matches the ED25519 host key')
      } finally { [IO.File]::Delete($pin) }
    }
    function Assert-Firewall {
      $profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore)
      if (!$profiles.Count -or ($profiles | Where-Object { $_.Enabled -ne 'True' -or $_.AllowLocalFirewallRules -eq 'False' })) { throw 'Firewall policy' }
      $expected = @{
        'HomeServer-SshMac-Allow' = '192.168.1.158'
        'HomeServer-SshMac-BlockOthers' = '0.0.0.0-192.168.1.157,192.168.1.159-255.255.255.255'
        'TripPocket-HomeServer-Stage-8443-Allow' = '192.168.1.145,192.168.1.158'
        'TripPocket-HomeServer-Stage-8443-Block' = '0.0.0.0-192.168.1.144,192.168.1.146-192.168.1.157,192.168.1.159-255.255.255.255'
      }
      foreach ($name in $expected.Keys) {
        $r = Get-NetFirewallRule -Name $name -PolicyStore ActiveStore
        $addr = $r | Get-NetFirewallAddressFilter
        $p = $r | Get-NetFirewallPortFilter
        $states = ($r.EnforcementStatus -join ' ') -split '[,\s]+'
        $action = if ($name -like '*-Allow') { 'Allow' } else { 'Block' }
        $port = if ($name -like '*SshMac*') { '2222' } else { '8443' }
        if (@($r).Count -ne 1 -or $r.Enabled -ne 'True' -or $r.Direction -ne 'Inbound' -or
          $r.Action -ne $action -or $r.Profile -ne 'Any' -or $p.Protocol -ne 'TCP' -or
          ($p.LocalPort -join ',') -ne $port -or ($addr.LocalAddress -join ',') -ne $lan -or
          (($addr.RemoteAddress | Sort-Object) -join ',') -ne $expected[$name] -or
          !($states -match '^(Enforced|Full)$') -or ($states -notmatch '^(Enforced|Full|ProfileInactive|InactiveProfile)$')) {
          throw ('Check firewall: '+$name)
        }
      }
    }
    function Get-Listeners {
      Get-NetTCPConnection -State Listen | Where-Object { $_.LocalAddress -eq $lan -and $_.LocalPort -in 2222,8443 } | ForEach-Object { [string]$_.LocalPort }
    }
    if ((Get-VM -Name HomeServer).State -ne 'Running') { throw 'VM is not running' }
    if ((Get-Service -Name iphlpsvc).Status -ne 'Running') { throw 'IP Helper unavailable' }
    if (!(Get-NetIPAddress -IPAddress $lan -InterfaceAlias 'Wi-Fi' -AddressFamily IPv4)) { throw 'Check Wi-Fi address' }
    $nic = @(Get-VMNetworkAdapter -VMName HomeServer | Where-Object SwitchName -eq 'Default Switch')
    if ($nic.Count -ne 1 -or $nic[0].MacAddress -ne $nicMac) { throw 'Unexpected HomeServer adapter' }
    $pattern = '^172\.(1[6-9]|2[0-9]|3[01])\.[0-9]{1,3}\.[0-9]{1,3}$'
    $ips = @($nic[0].IPAddresses | Where-Object { $_ -match $pattern } | Sort-Object -Unique)
    if (!$ips.Count) {
      $ips = @(Get-NetNeighbor -InterfaceAlias $switchName -AddressFamily IPv4 |
        Where-Object { ($_.LinkLayerAddress -replace '[:-]','') -eq $nicMac -and $_.IPAddress -match $pattern -and $_.State -notin 'Unreachable','Incomplete' } |
        Select-Object -ExpandProperty IPAddress -Unique)
    }
    if (!$ips.Count -or $ips.Count -gt 4) { throw 'Waiting for Hyper-V IP' }
    $old = @{}
    $listeners = @(Get-Listeners)
    foreach ($port in $ports.Keys) {
      $old[$port] = Read-Proxy $port
      $parts = $old[$port] -split '/'
      if ($parts.Count -ne 2 -or $parts[0] -notmatch $pattern -or $parts[1] -ne $ports[$port]) { throw ('Unexpected proxy '+$port) }
    }
    if (!$CheckOnly -and $ips.Count -eq 1 -and $listeners.Count -eq 2 -and
      $old['2222'] -eq ($ips[0]+'/22') -and $old['8443'] -eq ($ips[0]+'/8443')) { return }
    Assert-Firewall
    $verified = @(foreach ($ip in $ips) {
      if (([ipaddress]$ip).IPAddressToString -ne $ip) { continue }
      $routes = @(Find-NetRoute -RemoteIPAddress $ip | Select-Object -ExpandProperty InterfaceAlias -Unique)
      if ($routes.Count -ne 1 -or $routes[0] -ne $switchName) { continue }
      if (!(Test-GuestKey $ip)) { continue }
      $neighbor = @(Get-NetNeighbor -InterfaceAlias $switchName -IPAddress $ip)
      if ($neighbor.Count -eq 1 -and ($neighbor[0].LinkLayerAddress -replace '[:-]','') -eq $nicMac) { $ip }
    })
    if ($verified.Count -ne 1) { throw ('Cannot verify unique HomeServer SSH key and MAC. Candidates: '+($ips -join ',')) }
    $guest = $verified[0]
    if ($CheckOnly) { Write-Host ('Verified HomeServer '+$guest); return }
    $netsh = Join-Path $env:SystemRoot 'System32\netsh.exe'
    foreach ($port in $ports.Keys) {
      $dest = $ports[$port]
      if ($old[$port] -eq ($guest+'/'+$dest) -and $listeners -contains $port) { continue }
      if ((Read-Proxy $port) -ne $old[$port]) { throw 'Proxy changed during check' }
      & $netsh interface portproxy set v4tov4 ('listenaddress='+$lan) ('listenport='+$port) ('connectaddress='+$guest) ('connectport='+$dest) protocol=tcp | Out-Null
      if ($LASTEXITCODE -or (Read-Proxy $port) -ne ($guest+'/'+$dest)) { throw ('Proxy update failed '+$port) }
    }
    Start-Sleep -Seconds 2
    if (@(Get-Listeners).Count -ne 2) { throw 'Check IP Helper listeners' }
  }
  & $worker -CheckOnly
  $existing = Get-ScheduledTask -TaskPath '\' -TaskName $task -ErrorAction SilentlyContinue
  if ($existing -and $existing.Description -ne $description) { throw 'Task name already used' }
  # Keep the fixed action in the protected Task Scheduler store. No writable script file.
  $body = $worker.ToString()
  if ($body.Contains([char]34) -or $body.Length -gt 24000) { throw 'Unexpected action text' }
  $exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $argsText = '-NoLogo -NoProfile -NonInteractive -Command "& {'+$body+'}; if ($?) { exit 0 } else { exit 1 }"'
  # Register one XML document. No CIM trigger type binding on Windows PowerShell.
  $firstRun = (Get-Date).AddMinutes(15).ToString('yyyy-MM-ddTHH:mm:ss',[Globalization.CultureInfo]::InvariantCulture)
  $channel = 'Microsoft-Windows-Hyper-V-Worker-Admin'
  $log = Get-WinEvent -ListLog $channel -ErrorAction SilentlyContinue
  $eventXml = ''
  if ($log -and $log.IsEnabled) {
    $subscription = '<QueryList><Query Id="0" Path="'+$channel+'"><Select Path="'+$channel+'">*[System[EventID=18500]]</Select></Query></QueryList>'
    $eventXml = '<EventTrigger><Enabled>true</Enabled><Subscription>'+[Security.SecurityElement]::Escape($subscription)+'</Subscription><Delay>PT1M</Delay></EventTrigger>'
  } else {
    Write-Warning 'Hyper-V start log unavailable. Boot and 15-minute checks remain active.'
  }
  $xml = @(
    '<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">'
    ('<RegistrationInfo><Description>'+[Security.SecurityElement]::Escape($description)+'</Description></RegistrationInfo>')
    '<Triggers>'
    '<BootTrigger><Enabled>true</Enabled><Delay>PT1M</Delay></BootTrigger>'
    ('<TimeTrigger><Enabled>true</Enabled><StartBoundary>'+$firstRun+'</StartBoundary>')
    '<Repetition><Interval>PT15M</Interval></Repetition></TimeTrigger>'
    $eventXml
    '</Triggers>'
    '<Principals><Principal id="HomeServer"><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>'
    '<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>'
    '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>'
    '<StartWhenAvailable>true</StartWhenAvailable><Enabled>true</Enabled><ExecutionTimeLimit>PT1M</ExecutionTimeLimit></Settings>'
    '<Actions Context="HomeServer"><Exec>'
    ('<Command>'+[Security.SecurityElement]::Escape($exe)+'</Command>')
    ('<Arguments>'+[Security.SecurityElement]::Escape($argsText)+'</Arguments>')
    '</Exec></Actions></Task>'
  ) -join ''
  Register-ScheduledTask -TaskName $task -TaskPath '\' -Xml $xml -Force | Out-Null
  $saved = Get-ScheduledTask -TaskPath '\' -TaskName $task
  if ($saved.Actions[0].Arguments.Replace([string][char]13,'') -cne $argsText.Replace([string][char]13,'')) {
    Disable-ScheduledTask -TaskName $task -TaskPath '\' | Out-Null
    throw 'Task arguments changed on storage, disabled'
  }
  Start-ScheduledTask -TaskPath '\' -TaskName $task
  for ($i=0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 2
    $info = Get-ScheduledTaskInfo -TaskPath '\' -TaskName $task
    if ((Get-ScheduledTask -TaskPath '\' -TaskName $task).State -ne 'Running' -and $info.LastRunTime.Year -gt 2000) { break }
  }
  Write-Host "HomeServer task: result=$($info.LastTaskResult) next=$($info.NextRunTime) triggers=$(@($saved.Triggers).Count)"
}
