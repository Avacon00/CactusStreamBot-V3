$ErrorActionPreference = 'Stop'
$root = $env:CACTUS_ROOT
$stage = $env:CACTUS_STAGE
$next = Join-Path $stage 'CactusStreamBot'
$old = Join-Path $stage 'previous'
$exe = Join-Path $root 'CactusStreamBot.exe'
$parent = Get-Process -Id $env:CACTUS_PID
Expand-Archive -LiteralPath (Join-Path $stage 'package.zip') -DestinationPath $stage
if (!(Test-Path -LiteralPath (Join-Path $next 'CactusStreamBot.exe') -PathType Leaf)) { throw 'Missing executable' }
New-Item -ItemType Directory -Path $old | Out-Null
[IO.File]::WriteAllText((Join-Path $stage 'ready'), 'ready')
if (!$parent.WaitForExit(60000)) { exit 1 }
$moved = @()
$added = @()
try {
    foreach ($name in 'CactusStreamBot.exe','streamdeck','licenses','README.txt','LIESMICH.txt') {
        $source = Join-Path $next $name
        if (!(Test-Path -LiteralPath $source)) { continue }
        $dest = Join-Path $root $name
        if (Test-Path -LiteralPath $dest) {
            Move-Item -LiteralPath $dest -Destination $old
            $moved += $name
        }
        Move-Item -LiteralPath $source -Destination $dest
        $added += $name
    }
    $child = Start-Process -FilePath $exe -WorkingDirectory $root -PassThru
    if ($child.WaitForExit(8000) -and $child.ExitCode -ne 0) { throw 'Startup failed' }
} catch {
    foreach ($name in $added) { Move-Item -LiteralPath (Join-Path $root $name) -Destination $next }
    foreach ($name in $moved) { Move-Item -LiteralPath (Join-Path $old $name) -Destination $root }
    Start-Process -FilePath $exe -WorkingDirectory $root
    exit 1
}
Remove-Item -LiteralPath (Join-Path $stage 'package.zip')
