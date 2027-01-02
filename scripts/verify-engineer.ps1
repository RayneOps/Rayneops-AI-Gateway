param([string]$ForgeRoot=(Join-Path $HOME 'Desktop/RayneOps/Future/Aeryn/ForgeMind'),[string[]]$Only)
$ErrorActionPreference='Stop'
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    python -u scripts/verify_engineer.py $ForgeRoot @Only
    $result=$LASTEXITCODE
} finally { Pop-Location }
exit $result
