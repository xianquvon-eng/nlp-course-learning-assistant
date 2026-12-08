param([string]$Output = "dist/windows")
$ErrorActionPreference = "Stop"
$stage = Join-Path ([IO.Path]::GetTempPath()) ("nlppro-build-" + [Guid]::NewGuid())
$bundle = Join-Path $stage "NLPpro"
$archive = Join-Path $Output "NLPpro-0.2.0-Windows-x64.zip"
if (Test-Path $archive) { throw "Archive already exists: $archive" }
try {
    dotnet publish "$PSScriptRoot/windows/NLPpro.csproj" -c Release -r win-x64 --self-contained true -o $bundle
    if ($LASTEXITCODE) { throw "Windows build failed." }
    node "$PSScriptRoot/../build.cjs" "$bundle/web"
    if ($LASTEXITCODE) { throw "Web build failed." }
    New-Item -ItemType Directory -Force -Path $Output | Out-Null
    [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, [IO.Path]::GetFullPath($archive))
} finally {
    if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
}
