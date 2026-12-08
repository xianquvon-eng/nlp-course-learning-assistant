#requires -Version 7.2
param([Parameter(Mandatory)][string]$Output)

$ErrorActionPreference = "Stop"
if (!$IsWindows) { throw "The Windows inference engine requires Windows and the Visual Studio C++ tools." }

$cmake = if ($env:NLPPRO_CMAKE) { $env:NLPPRO_CMAKE } else { "cmake" }
if (!(Get-Command $cmake -ErrorAction SilentlyContinue)) { throw "CMake 3.25 or later is required." }
$cache = if ($env:NLPPRO_MODEL_CACHE) { $env:NLPPRO_MODEL_CACHE } else {
    Join-Path $env:LOCALAPPDATA "NLPpro/embedded-model"
}
$cache = [IO.Path]::GetFullPath($cache)
$scratch = Join-Path ([IO.Path]::GetTempPath()) ("nlppro-model-" + [Guid]::NewGuid())
$resources = [IO.Path]::GetFullPath($Output)

# Keep these revisions and checksums aligned with prepare.sh.
$llamaRevision = "90a6562cd4bdf1b920af4e129f37ca3ef0347684"
$llamaSha = "5624e9e5804258cac1769623fbc6092fe6afe6684368f373e3a791209ae7d0b8"
$weightsSha = "aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223"
$licenseSha = "bbedc3fda3305820b977265f01b8619d87570a6739de3a5582c3464840f1e57a"

function Test-VerifiedFile([string]$Path, [string]$Sha256, [long]$Bytes) {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    if ($Bytes -gt 0 -and (Get-Item -LiteralPath $Path).Length -ne $Bytes) { return $false }
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ieq $Sha256
}

function Get-VerifiedFile([string]$Name, [string]$Url, [string]$Sha256, [long]$Bytes = 0) {
    $finalPath = Join-Path $cache $Name
    if (Test-VerifiedFile $finalPath $Sha256 $Bytes) { return $finalPath }

    $download = Join-Path $scratch $Name
    curl.exe --fail --silent --show-error --location --retry 3 --retry-all-errors --connect-timeout 15 --proto '=https' --proto-redir '=https' -o $download $Url
    if ($LASTEXITCODE) { throw "Download failed: $Name" }
    if (!(Test-VerifiedFile $download $Sha256 $Bytes)) { throw "Checksum mismatch: $Name" }
    Move-Item -LiteralPath $download -Destination $finalPath -Force
    return $finalPath
}

try {
    New-Item -ItemType Directory -Force -Path $cache, $scratch | Out-Null
    $llamaArchive = Get-VerifiedFile "llama-$llamaRevision.tar.gz" "https://codeload.github.com/ggml-org/llama.cpp/tar.gz/$llamaRevision" $llamaSha
    $weights = Get-VerifiedFile "qwen3.5-2b-q4_k_m.gguf" "https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_K_M.gguf" $weightsSha 1280835840
    $license = Get-VerifiedFile "qwen-apache-2.0.txt" "https://huggingface.co/Qwen/Qwen3.5-2B/resolve/15852e8c16360a2fea060d615a32b45270f8a8fc/LICENSE" $licenseSha
    tar.exe -xzf $llamaArchive -C $scratch
    if ($LASTEXITCODE) { throw "Cannot extract the pinned llama.cpp source." }

    $llamaSource = Join-Path $scratch "llama.cpp-$llamaRevision"
    $engine = Join-Path $scratch "build"
    $cmakeArgs = @(
        "-S", $PSScriptRoot, "-B", $engine, "-A", "x64",
        "-DLLAMA_SOURCE_DIR=$llamaSource", "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded",
        "-DGGML_METAL=OFF", "-DGGML_SSE42=ON"
    )
    $parallel = [Math]::Min(8, [Environment]::ProcessorCount)
    New-Item -ItemType Directory -Force -Path $resources | Out-Null

    # Reuse the same build tree so CPU-independent translation units need only one build.
    foreach ($variant in @(
        @{ Name = "NLPproInference.exe"; Avx2 = "OFF" },
        @{ Name = "NLPproInference-avx2.exe"; Avx2 = "ON" }
    )) {
        $avx2 = $variant.Avx2
        & $cmake @cmakeArgs "-DGGML_AVX=$avx2" "-DGGML_AVX2=$avx2" "-DGGML_BMI2=$avx2" "-DGGML_FMA=$avx2" "-DGGML_F16C=$avx2"
        if ($LASTEXITCODE) { throw "Windows inference engine configuration failed (AVX2 $avx2)." }
        & $cmake --build $engine --config Release --target NLPproInference --parallel $parallel
        if ($LASTEXITCODE) { throw "Windows inference engine build failed (AVX2 $avx2)." }
        Copy-Item -LiteralPath "$engine/Release/NLPproInference.exe" -Destination (Join-Path $resources $variant.Name)
    }

    Copy-Item -LiteralPath $weights -Destination "$resources/model.gguf"
    Copy-Item -LiteralPath "$PSScriptRoot/homework.gbnf", "$PSScriptRoot/THIRD-PARTY.txt" -Destination $resources
    Copy-Item -LiteralPath "$llamaSource/LICENSE" -Destination "$resources/LICENSE-llama.cpp.txt"
    Copy-Item -LiteralPath $license -Destination "$resources/LICENSE-Qwen.txt"
} finally {
    if (Test-Path -LiteralPath $scratch) { Remove-Item -Recurse -Force -LiteralPath $scratch }
}
