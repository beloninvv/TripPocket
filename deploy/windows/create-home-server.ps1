# Paste this complete block into an elevated PowerShell on the Windows host.
# No execution-policy changes, physical-disk passthrough or host-network changes.
& {
  $ErrorActionPreference = 'Stop'
  $hsName = 'HomeServer'
  $hsRoot = Join-Path $env:ProgramData 'HomeServer'
  $hsIsoName = 'ubuntu-24.04.5-live-server-amd64.iso'
  $hsIsoUrl = 'https://releases.ubuntu.com/24.04/' + $hsIsoName
  # Official releases.ubuntu.com/24.04/SHA256SUMS, verified 2026-12-07.
  $hsExpectedHash = '97f3d7ffb032c3eb3b23d2c8be9cc76e60c2c1f2c0146ba5ba9fe01cafae0fd8'
  $hsIsoDir = Join-Path $hsRoot 'iso'
  $hsVmDir = Join-Path $hsRoot 'vm'
  $hsIso = Join-Path $hsIsoDir $hsIsoName
  $hsPartial = $hsIso + '.download'
  [int64]$hsIsoBytes = 4080486400
  $hsVhd = Join-Path $hsVmDir 'HomeServer.vhdx'
  $hsMarker = Join-Path $hsRoot '.home-server-bootstrap'

  $hsPrincipal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $hsPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Open PowerShell with Run as administrator, then paste the block again.'
  }
  if ((Get-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All).State -ne 'Enabled') {
    throw 'Hyper-V must already be enabled. This script does not change Windows features.'
  }
  if (Get-VM -Name $hsName -ErrorAction SilentlyContinue) {
    throw 'HomeServer VM already exists. It will NOT be changed or deleted.'
  }
  # An earlier project-specific guide may already have been used. Reuse its
  # machine deliberately rather than allocating another VM/disk automatically.
  $hsLegacyVhd = Join-Path $env:ProgramData 'TripPocketServer\vm\TripPocket.vhdx'
  if ((Get-VM -Name 'TripPocket' -ErrorAction SilentlyContinue) -or
      (Test-Path -LiteralPath $hsLegacyVhd)) {
    throw 'An earlier TripPocket VM or disk exists. Keep it; we can reuse it as the shared server. No second VM created.'
  }
  Get-VMSwitch -Name 'Default Switch' -ErrorAction Stop | Out-Null
  if (Test-Path -LiteralPath $hsVhd) {
    throw 'HomeServer.vhdx already exists. It will NOT be overwritten.'
  }
  $hsDriveName = [IO.Path]::GetPathRoot($hsRoot).TrimEnd([char]92).TrimEnd([char]58)
  [int64]$hsStoredBytes = 0
  if (Test-Path -LiteralPath $hsIso) {
    $hsStoredBytes = (Get-Item -LiteralPath $hsIso).Length
  } elseif (Test-Path -LiteralPath $hsPartial) {
    $hsStoredBytes = (Get-Item -LiteralPath $hsPartial).Length
  }
  # Reserve 30 GiB for the VHD, 20 GiB for Windows, 1 GiB margin, and only
  # the ISO bytes still missing. A resume must not fail the fresh-download check.
  $hsRequiredFree = 51GB + [Math]::Max([int64]0, ($hsIsoBytes - $hsStoredBytes))
  if ((Get-PSDrive -Name $hsDriveName).Free -lt $hsRequiredFree) {
    throw ('Need at least {0} GiB free, accounting for the cached ISO.' -f [Math]::Ceiling($hsRequiredFree / 1GB))
  }

  if (Test-Path -LiteralPath $hsRoot) {
    if (((Get-Item -LiteralPath $hsRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        -not (Test-Path -LiteralPath $hsMarker) -or
        (Get-Content -LiteralPath $hsMarker -Raw).Trim() -ne 'home-server-hyperv-v1') {
      throw 'Existing HomeServer directory is not owned by this setup. No files changed.'
    }
  } else {
    New-Item -ItemType Directory -Path $hsRoot | Out-Null
    & icacls.exe $hsRoot /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Cannot restrict the VM directory to SYSTEM and Administrators.' }
    Set-Content -LiteralPath $hsMarker -Value 'home-server-hyperv-v1' -Encoding Ascii
  }
  New-Item -ItemType Directory -Path $hsIsoDir, $hsVmDir -Force | Out-Null

  $hsImageToVerify = $hsIso
  if (-not (Test-Path -LiteralPath $hsIso)) {
    $hsImageToVerify = $hsPartial
    if ($hsStoredBytes -gt $hsIsoBytes) { throw 'Partial ISO is too large. It was kept; VM was not created.' }
    if ($hsStoredBytes -lt $hsIsoBytes) {
      $hsCurl = Join-Path $env:WINDIR 'System32\curl.exe'
      if (-not (Test-Path -LiteralPath $hsCurl)) { throw 'Windows curl.exe not found. Partial ISO was kept.' }
      Write-Host ('Downloading Ubuntu ISO with resume: {0} / {1} bytes already on disk.' -f $hsStoredBytes, $hsIsoBytes)
      & $hsCurl --fail --location --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 30 --continue-at - --output $hsPartial $hsIsoUrl
      if ($LASTEXITCODE -ne 0) {
        throw ('Download interrupted (curl exit {0}). Partial ISO kept; rerun this block to resume.' -f $LASTEXITCODE)
      }
    }
  }
  if ((Get-Item -LiteralPath $hsImageToVerify).Length -ne $hsIsoBytes) {
    throw 'Ubuntu ISO has an unexpected size. It was kept; VM was not created.'
  }
  Write-Host 'Verifying Ubuntu ISO SHA-256. This may take a little time.'
  if ((Get-FileHash -LiteralPath $hsImageToVerify -Algorithm SHA256).Hash -ne $hsExpectedHash) {
    throw 'Ubuntu ISO checksum mismatch. It was kept; VM was not created.'
  }
  if ($hsImageToVerify -eq $hsPartial) {
    Move-Item -LiteralPath $hsPartial -Destination $hsIso
  }

  New-VHD -Path $hsVhd -SizeBytes 30GB -Dynamic | Out-Null
  New-VM -Name $hsName -Generation 2 -MemoryStartupBytes 4GB -VHDPath $hsVhd -Path $hsVmDir -SwitchName 'Default Switch' | Out-Null
  Set-VMProcessor -VMName $hsName -Count 2
  Set-VMMemory -VMName $hsName -DynamicMemoryEnabled $false
  Set-VM -Name $hsName -CheckpointType Disabled -AutomaticCheckpointsEnabled $false -AutomaticStartAction Nothing -AutomaticStopAction ShutDown
  Set-VMFirmware -VMName $hsName -EnableSecureBoot On -SecureBootTemplate MicrosoftUEFICertificateAuthority
  $hsDvd = Add-VMDvdDrive -VMName $hsName -Path $hsIso -Passthru
  Set-VMFirmware -VMName $hsName -FirstBootDevice $hsDvd
  Start-VM -Name $hsName
  Start-Process -FilePath (Join-Path $env:WINDIR 'System32\vmconnect.exe') -ArgumentList @('localhost', $hsName)
  Write-Host 'READY: HomeServer VM created. Continue installation in its console.'
  Write-Host 'Only the new 30 GiB virtual disk is attached. Windows disks are not passed through.'
  Get-VM -Name $hsName | Select-Object Name, State, Generation, ProcessorCount
}
