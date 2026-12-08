#requires -Version 7.2
param([string]$Output = "dist/windows")

$ErrorActionPreference = "Stop"
if (!$IsWindows) { throw "NLPpro Windows packaging requires Windows and the Visual Studio C++ tools." }

$project = Join-Path $PSScriptRoot "windows/NLPpro.csproj"
$version = ([xml](Get-Content -Raw -LiteralPath $project)).Project.PropertyGroup.Version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "Invalid app version." }

$outputRoot = [IO.Path]::GetFullPath($Output)
$archiveName = "NLPpro-$version-Windows-x64.zip"
$archive = Join-Path $outputRoot $archiveName
$checksum = Join-Path $outputRoot "SHA256SUMS-Windows-x64.txt"
foreach ($path in @($archive, $checksum)) {
    if (Test-Path -LiteralPath $path) { throw "Output already exists: $path" }
}

$scratch = Join-Path ([IO.Path]::GetTempPath()) ("nlppro-build-" + [Guid]::NewGuid())
$stage = Join-Path $scratch "stage"
$bundle = Join-Path $stage "NLPpro"
$temporaryArchive = Join-Path $outputRoot (".nlppro-" + [Guid]::NewGuid() + ".zip")
try {
    dotnet publish $project -c Release -r win-x64 --self-contained true -o $bundle
    if ($LASTEXITCODE) { throw "Windows build failed." }
    node "$PSScriptRoot/../build.cjs" "$bundle/web"
    if ($LASTEXITCODE) { throw "Web build failed." }
    & "$PSScriptRoot/model/prepare-windows.ps1" -Output "$bundle/model"

    New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null
    [IO.Compression.ZipFile]::CreateFromDirectory($stage, $temporaryArchive, [IO.Compression.CompressionLevel]::Fastest, $false)
    $hash = (Get-FileHash -LiteralPath $temporaryArchive -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::Move($temporaryArchive, $archive)
    [IO.File]::WriteAllText($checksum, "$hash  $archiveName" + [char]10, [Text.Encoding]::ASCII)
    Write-Host "Windows portable ZIP: $archive"
    Write-Host "SHA-256: $checksum"
} finally {
    if (Test-Path -LiteralPath $temporaryArchive) { Remove-Item -Force -LiteralPath $temporaryArchive }
    if (Test-Path -LiteralPath $scratch) { Remove-Item -Recurse -Force -LiteralPath $scratch }
}
