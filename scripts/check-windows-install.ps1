# Disposable GitHub runner only: install baseline, upgrade, relaunch with the
# same isolated profile. This tests NSIS replacement, not an updater download.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'Installer verification is restricted to disposable Windows GitHub runners.'
}
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$baseline = '0.1.11'
$directory = Join-Path $env:RUNNER_TEMP 'iris-installer-check'
$installPath = Join-Path $directory 'installed'
$smokeProfile = node -e "process.stdout.write(require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'iris-packaged-smoke-')))"
if ($LASTEXITCODE -ne 0) { throw 'Could not create an isolated smoke profile.' }
New-Item -ItemType Directory -Force $directory, $smokeProfile | Out-Null
gh release download "v$baseline" --pattern "Iris-$baseline-setup.exe" --dir $directory
if ($LASTEXITCODE -ne 0) { throw 'Could not download the installer baseline.' }
function Install-Iris([string]$installer) {
  $process = Start-Process -FilePath $installer -ArgumentList @('/S', '/currentuser', "/D=$installPath") -WindowStyle Hidden -PassThru
  if (-not $process.WaitForExit(120000)) {
    Stop-Process -Id $process.Id -Force
    throw 'Installer timed out.'
  }
  if ($process.ExitCode -ne 0) { throw "Installer failed: $($process.ExitCode)" }
}
Install-Iris (Join-Path $directory "Iris-$baseline-setup.exe")
$executable = Join-Path $installPath 'Iris.exe'
node scripts/smoke-packaged.mjs $executable $baseline $smokeProfile
if ($LASTEXITCODE -ne 0) { throw 'Baseline installed app failed.' }
Copy-Item .cache/packaged-smoke/result.json .cache/packaged-smoke/baseline-result.json
Copy-Item .cache/packaged-smoke/launch.log .cache/packaged-smoke/baseline-launch.log
$marker = Join-Path $smokeProfile '.iris/ci-preservation-marker.txt'
New-Item -ItemType Directory -Force (Split-Path $marker) | Out-Null
[IO.File]::WriteAllText($marker, 'preserve installed user data')
Install-Iris (Join-Path (Get-Location) "dist/release/$version/Iris-$version-setup.exe")
node scripts/smoke-packaged.mjs $executable $version $smokeProfile
if ($LASTEXITCODE -ne 0) { throw 'Upgraded installed app failed.' }
if ([IO.File]::ReadAllText($marker) -ne 'preserve installed user data') { throw 'User data marker was lost.' }
Write-Output "PASS: NSIS $baseline -> $version, installed app relaunch and isolated profile preservation"
