$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Test-RebaseCommand($directory) {
  try {
    & (Join-Path $directory "bin\rebase.cmd") --version *> $null
    return $LASTEXITCODE -eq 0
  } catch {
    return $false
  }
}

function Move-RebaseDirectory($source, $destination) {
  $elapsed = [Diagnostics.Stopwatch]::StartNew()
  $wait = [Threading.SpinWait]::new()
  while ($true) {
    try {
      [IO.Directory]::Move($source, $destination)
      return
    } catch [IO.IOException], [UnauthorizedAccessException] {
      if (($_.Exception.HResult -band 0xffff) -notin 5, 32 -or $elapsed.Elapsed.TotalSeconds -ge 5) { throw }
      $wait.SpinOnce()
    }
  }
}

$releases = if ($env:REBASE_RELEASE_BASE_URL) { $env:REBASE_RELEASE_BASE_URL } else { "https://github.com/Ion-Alexandru-Cristian-PFA/rebase-git/releases" }
$versions = Join-Path $env:USERPROFILE ".rebase\runtime\versions"
$binDir = Join-Path $env:USERPROFILE ".rebase\bin"

$arch = switch ([Environment]::GetEnvironmentVariable("PROCESSOR_ARCHITECTURE", "Machine")) {
  "AMD64" { "x64" }
  "Arm64" { "arm64" }
  default { throw "Unsupported architecture $_." }
}

$version = $env:REBASE_VERSION
if (-not $version -and $env:REBASE_CHANNEL -eq "nightly") {
  $registry = if ($env:REBASE_RELEASE_BASE_URL) { $releases } else { "https://registry.npmjs.org/-/package/rebase-git" }
  $version = (Invoke-RestMethod -UseBasicParsing -Uri "$registry/dist-tags").nightly
  if ($version -notlike "*-nightly.*") { throw "Could not find the latest nightly." }
} elseif (-not $version) {
  if ($env:REBASE_CHANNEL -and $env:REBASE_CHANNEL -ne "stable") { throw "REBASE_CHANNEL must be stable or nightly." }
  $request = [System.Net.WebRequest]::Create("$releases/latest")
  $request.Method = "HEAD"
  $response = $request.GetResponse()
  $latest = $response.ResponseUri.AbsoluteUri
  $response.Close()
  if ($latest -notmatch "/tag/v([^/]+)$") { throw "Could not find the latest release." }
  $version = $Matches[1]
}
$version = $version -replace "^v", ""
$versionPattern = '^[0-9]+\.[0-9]+\.[0-9]+(-nightly\.[0-9]+\.[0-9]+)?\z'
if ($version -notmatch $versionPattern) { throw "Invalid release version." }

$archive = "rebase-$version-win32-$arch.zip"
$temporary = Join-Path ([System.IO.Path]::GetTempPath()) ("rebase-" + [guid]::NewGuid())
$staging = Join-Path $versions ".$version-$([guid]::NewGuid())"
New-Item -ItemType Directory -Path $temporary | Out-Null
try {
  Write-Host "Downloading Rebase $version for Windows $arch..."
  $archivePath = Join-Path $temporary $archive
  $checksumsPath = Join-Path $temporary "SHA256SUMS"
  Invoke-WebRequest -UseBasicParsing -Uri "$releases/download/v$version/$archive" -OutFile $archivePath
  Invoke-WebRequest -UseBasicParsing -Uri "$releases/download/v$version/SHA256SUMS" -OutFile $checksumsPath

  $expected = Get-Content $checksumsPath | ForEach-Object {
    $hash, $file = $_ -split "\s+\*?", 2
    if ($file -eq $archive) { $hash }
  } | Select-Object -First 1
  if (-not $expected) { throw "SHA256SUMS has no $archive." }
  if ((Get-FileHash -Algorithm SHA256 $archivePath).Hash -ne $expected) {
    throw "The checksum of $archive does not match SHA256SUMS."
  }

  New-Item -ItemType Directory -Force -Path $versions, $binDir | Out-Null
  New-Item -ItemType Directory -Path $staging | Out-Null
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($archivePath, $staging)
  if (-not (Test-RebaseCommand $staging)) { throw "The downloaded rebase command does not run." }
  $target = Join-Path $versions $version
  if (-not (Test-Path -LiteralPath $target)) {
    Move-RebaseDirectory $staging $target
  } elseif (-not (Test-RebaseCommand $target)) {
    $replaced = "$staging.old"
    Move-RebaseDirectory $target $replaced
    try { Move-RebaseDirectory $staging $target }
    catch { Move-RebaseDirectory $replaced $target; throw }
    Remove-Item -LiteralPath $replaced -Recurse -Force -ErrorAction SilentlyContinue
  }
} finally {
  Remove-Item -LiteralPath $temporary, $staging -Recurse -Force -ErrorAction SilentlyContinue
}

$launcher = Join-Path $binDir "rebase.cmd"
$previous = $null
if ((Test-Path -LiteralPath $launcher) -and ([IO.File]::ReadAllText($launcher) -match '\\runtime\\versions\\([^\\]+)\\bin\\rebase.cmd')) {
  $previous = $Matches[1]
}
$launcherTemporary = "$launcher.$([guid]::NewGuid()).tmp"
[System.IO.File]::WriteAllText($launcherTemporary, "@`"%~dp0..\runtime\versions\$version\bin\rebase.cmd`" %*`r`n")
if (Test-Path -LiteralPath $launcher) {
  [IO.File]::Replace($launcherTemporary, $launcher, "$launcherTemporary.bak")
  Remove-Item -LiteralPath "$launcherTemporary.bak" -Force -ErrorAction SilentlyContinue
} else {
  [IO.File]::Move($launcherTemporary, $launcher)
}
if ($previous -and $previous -ne $version) {
  Get-ChildItem -LiteralPath $versions -Directory |
    Where-Object { $_.Name -match $versionPattern -and $_.Name -notin @($previous, $version) } |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host "Installed Rebase $version. Run rebase to open it."

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not (($userPath -split ";") -contains $binDir)) {
  [Environment]::SetEnvironmentVariable("Path", ((@($userPath, $binDir) | Where-Object { $_ }) -join ";"), "User")
  Write-Host "Added $binDir to your PATH. Open a new terminal to run rebase."
}
