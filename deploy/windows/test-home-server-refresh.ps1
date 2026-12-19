# Offline PowerShell tests. Replace OS calls before invoking the worker.
$ErrorActionPreference = 'Stop'
$text = Get-Content -Raw (Join-Path $PSScriptRoot 'install-home-server-refresh.ps1')
$ast = [scriptblock]::Create($text).Ast
$node = $ast.Find({param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$worker'},$true)
$body = $node.Right.Extent.Text.Replace('REPLACE_VM_MAC','020000000001')
if ($body.Contains([char]34)) { throw 'Unexpected quoting' }
$null = [scriptblock]::Create('& '+$body+'; if ($?) { exit 0 } else { exit 1 }')
$body = $body.Substring(1,$body.Length-2)
$body = $body.Substring(0,$body.IndexOf('    function Read-Proxy')) + $body.Substring($body.IndexOf('    function Assert-Firewall'))
$body = $body.Replace('Join-Path $env:SystemRoot ''System32\netsh.exe''', "'Invoke-MockProxy'")
if ($body -match 'netsh.exe|Get-Item |ssh.exe') { throw 'Unexpected native call' }
$worker = [scriptblock]::Create($body)
function Get-VM { @{State='Running'} }
function Get-Service { @{Status='Running'} }
function Get-NetIPAddress { $true }
function Get-VMNetworkAdapter {
  [pscustomobject]@{SwitchName='Default Switch';MacAddress='020000000001';IPAddresses=$addresses}
}
function Read-Proxy($port) { $rules[$port] }
function Get-NetTCPConnection {
  foreach ($n in 2222,8443) { [pscustomobject]@{LocalAddress=$lan;LocalPort=$n} }
}
function Get-NetFirewallProfile { [pscustomobject]@{Enabled='True';AllowLocalFirewallRules='True'} }
function Get-NetFirewallRule($Name) {
  [pscustomobject]@{Enabled='True';Direction='Inbound';Profile='Any';Action=if ($name -like '*-Allow') { 'Allow' } else { 'Block' };EnforcementStatus=@('ProfileInactive','Enforced')}
}
function Get-NetFirewallAddressFilter {
  $remote = $expected[$name] -split ','
  if ($case -eq 'unsafe firewall') { $remote = 'Any' }
  [pscustomobject]@{LocalAddress=$lan;RemoteAddress=$remote}
}
function Get-NetFirewallPortFilter {
  [pscustomobject]@{Protocol='TCP';LocalPort=if ($name -like '*SshMac*') {2222} else {8443}}
}
function Find-NetRoute { [pscustomobject]@{InterfaceAlias=$switchName} }
function Test-GuestKey { $case -ne 'wrong key' }
function Get-NetNeighbor {
  [pscustomobject]@{LinkLayerAddress=if ($case -eq 'wrong mac') {'bad'} else {'02-00-00-00-00-01'};IPAddress='172.28.172.43';State='Reachable'}
}
function Invoke-MockProxy {
  if (($args -join ' ') -notmatch 'set v4tov4 listenaddress=192.168.1.245 listenport=(2222|8443) connectaddress=172.28.172.43 connectport=(22|8443) protocol=tcp') { throw 'Unexpected mapping' }
  $rules[$Matches[1]] = '172.28.172.43/'+$Matches[2]
  $script:writes++
  $script:LASTEXITCODE = 0
}
function Start-Sleep {}
foreach ($case in 'changed','unchanged','preflight','partial','wrong key','wrong mac','unsafe firewall','missing rule','ambiguous','neighbor') {
  $writes = 0
  $addresses = @('172.28.172.43')
  $rules = @{'2222'='172.28.167.199/22';'8443'='172.28.167.199/8443'}
  if ($case -eq 'ambiguous') { $addresses += '172.28.172.44' }
  if ($case -eq 'neighbor') { $addresses = @() }
  if ($case -eq 'missing rule') { $rules.Remove('2222') }
  if ($case -in 'unchanged','partial') { $rules['2222']='172.28.172.43/22' }
  if ($case -eq 'unchanged') { $rules['8443']='172.28.172.43/8443' }
  $failure = $null
  try { & $worker -CheckOnly:($case -eq 'preflight') } catch { $failure = $_ }
  $reject = $case -in 'wrong key','wrong mac','unsafe firewall','missing rule','ambiguous'
  $count = if ($case -in 'changed','neighbor') {2} elseif ($case -eq 'partial') {1} else {0}
  if ([bool]$failure -ne $reject -or $writes -ne $count) { throw "$case failed: $failure writes=$writes" }
  Write-Host "PASS $case"
}

# Build the actual installer XML, stopping before any Windows registration call.
$start = $text.IndexOf('  $argsText =')
$schedule = [scriptblock]::Create($text.Substring($start,$text.IndexOf('  Register-ScheduledTask',$start)-$start))
if ($text -notmatch 'Register-ScheduledTask .* -Xml \$xml -Force' -or $text -match 'New-CimInstance') { throw 'Expected XML registration' }
$body = $node.Right.Extent.Text.Trim().Substring(1,$node.Right.Extent.Text.Trim().Length-2)
$description = 'HomeServer & test'
$exe = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
function Get-WinEvent($ListLog,$ErrorAction) {
  if ($ListLog -ne 'Microsoft-Windows-Hyper-V-Worker-Admin') { throw 'Wrong event log' }
  @{IsEnabled=$available}
}
foreach ($available in $true,$false) {
  . $schedule
  $definition = ([xml]$xml).Task
  $triggers = $definition.Triggers
  if ($definition.Actions.Exec.Arguments.Replace([string][char]13,'') -cne $argsText.Replace([string][char]13,'') -or
      $definition.Principals.Principal.UserId -ne 'S-1-5-18') { throw 'Bad task action or principal' }
  if ($triggers.BootTrigger.Delay -ne 'PT1M' -or $triggers.TimeTrigger.Repetition.Interval -ne 'PT15M' -or
      [math]::Abs((([datetime]$triggers.TimeTrigger.StartBoundary)-(Get-Date)).TotalSeconds-900) -gt 3) { throw 'Incorrect timing' }
  if ($triggers.ChildNodes.Count -ne (2+[int]$available)) { throw 'Incorrect trigger count' }
  if ($available) {
    $select = ([xml]$triggers.EventTrigger.Subscription).QueryList.Query.Select
    if ($select.Path -ne $channel -or $select.InnerText -ne '*[System[EventID=18500]]' -or
        $triggers.EventTrigger.Delay -ne 'PT1M') { throw 'Incorrect event trigger' }
  }
  Write-Host "PASS schedule with $($triggers.ChildNodes.Count) triggers"
}
