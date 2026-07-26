$ErrorActionPreference = "Stop"

function Get-JavaVersion {
    param([string]$JavaHome)
    $versionOutput = (cmd /c "`"$JavaHome\bin\java.exe`" -version 2>&1" | Out-String).Trim()
    if ($versionOutput -match 'version "(\d+)') {
        return [int]$Matches[1]
    }
    return 0
}

$searchPaths = @(
    $env:JAVA_HOME,
    "C:\Program Files\Eclipse Adoptium",
    "C:\Program Files\Java",
    "C:\Program Files\Android\Android Studio\jbr"
) | Where-Object { $_ }

$jdkHomes = @()
foreach ($path in $searchPaths) {
    if (Test-Path "$path\bin\java.exe") {
        $jdkHomes += $path
        continue
    }
    if (Test-Path $path -PathType Container) {
        Get-ChildItem $path -Directory -ErrorAction SilentlyContinue | ForEach-Object {
            if (Test-Path "$($_.FullName)\bin\java.exe") {
                $jdkHomes += $_.FullName
            }
        }
    }
}

$jdkHomes = $jdkHomes | Select-Object -Unique
$jdk21Plus = $jdkHomes |
    ForEach-Object {
        [PSCustomObject]@{
            Home = $_
            Version = Get-JavaVersion -JavaHome $_
        }
    } |
    Where-Object { $_.Version -ge 21 } |
    Sort-Object Version -Descending

if (-not $jdk21Plus -or $jdk21Plus.Count -eq 0) {
    Write-Error "Se requiere JDK 21 o superior. Instala Temurin 21 o actualiza JAVA_HOME."
}

$env:JAVA_HOME = $jdk21Plus[0].Home
Write-Host "Usando JAVA_HOME=$($env:JAVA_HOME) (Java $($jdk21Plus[0].Version))"

$androidDir = Join-Path $PSScriptRoot "..\android"
Set-Location $androidDir
& .\gradlew.bat assembleDebug
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$apk = Join-Path $androidDir "app\build\outputs\apk\debug\app-debug.apk"
Write-Host ""
Write-Host "APK generado: $apk"
