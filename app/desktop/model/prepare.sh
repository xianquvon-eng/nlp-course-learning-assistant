#!/bin/bash
set -euo pipefail

if [[ $# -ne 1 || ! -d "$1" ]]; then
  printf 'Usage: %s <existing-app-Contents-directory>\n' "$0" >&2
  exit 2
fi

model_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
contents="$(cd "$1" && pwd -P)"
cmake="${NLPPRO_CMAKE:-cmake}"
if ! command -v "$cmake" >/dev/null; then
  printf 'CMake 3.25 or later is required to package the embedded model.\n' >&2
  exit 1
fi

cache_dir="${NLPPRO_MODEL_CACHE:-$HOME/Library/Caches/NLPpro/embedded-model}"
mkdir -p "$cache_dir"
cache_dir="$(cd "$cache_dir" && pwd -P)"
scratch="$(mktemp -d "$cache_dir/staging.XXXXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT

verify_sha() {
  local file="$1" expected="$2" actual
  [[ -f "$file" ]] || return 1
  actual="$(shasum -a 256 "$file")"
  [[ "${actual%% *}" == "$expected" ]]
}

fetch() {
  local filename="$1" sha="$2" url="$3"
  if ! verify_sha "$cache_dir/$filename" "$sha"; then
    curl --fail --silent --show-error --location --retry 3 --connect-timeout 15 \
      --proto '=https' --proto-redir '=https' "$url" -o "$scratch/$filename"
    if ! verify_sha "$scratch/$filename" "$sha"; then
      printf 'Checksum mismatch for %s.\n' "$filename" >&2
      exit 1
    fi
    mv -f "$scratch/$filename" "$cache_dir/$filename"
  fi
}

llama_revision=90a6562cd4bdf1b920af4e129f37ca3ef0347684
llama_archive="llama-$llama_revision.tar.gz"
llama_source="$cache_dir/llama.cpp-$llama_revision"
weights=qwen3.5-2b-q4_k_m.gguf
fetch "$llama_archive" 5624e9e5804258cac1769623fbc6092fe6afe6684368f373e3a791209ae7d0b8 \
  "https://codeload.github.com/ggml-org/llama.cpp/tar.gz/$llama_revision"
fetch "$weights" aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223 \
  "https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_K_M.gguf"
fetch qwen-apache-2.0.txt bbedc3fda3305820b977265f01b8619d87570a6739de3a5582c3464840f1e57a \
  "https://huggingface.co/Qwen/Qwen3.5-2B/resolve/15852e8c16360a2fea060d615a32b45270f8a8fc/LICENSE"

# Only one invocation updates cached CMake files. Concurrent builds use private build trees.
cache_lock="$cache_dir/build.lock"
build_root="$cache_dir"
if mkdir "$cache_lock" 2>/dev/null; then
  trap 'rm -rf -- "$scratch"; rmdir "$cache_lock"' EXIT
else
  build_root="$scratch"
  llama_source="$scratch/llama.cpp-$llama_revision"
fi
if [[ ! -f "$llama_source/CMakeLists.txt" ]]; then
  tar -xzf "$cache_dir/$llama_archive" -C "$scratch"
  if [[ "$build_root" == "$cache_dir" ]]; then
    mv "$scratch/llama.cpp-$llama_revision" "$llama_source"
  fi
fi

sdk="$(xcrun --sdk macosx --show-sdk-path)"
parallel="$(sysctl -n hw.logicalcpu)"
[[ "$parallel" -le 8 ]] || parallel=8
source_key="$(printf '%s' "$model_dir" | shasum -a 256)"
source_key="${source_key:0:16}"
executables=()
for architecture in arm64 x86_64; do
  build_dir="$build_root/build-$architecture"
  if [[ -f "$build_dir/CMakeCache.txt" ]] &&
     ! grep -Fqx "CMAKE_HOME_DIRECTORY:INTERNAL=$model_dir" "$build_dir/CMakeCache.txt"; then
    build_dir="$build_root/build-$architecture-$source_key"
  fi
  metal=OFF
  [[ "$architecture" != arm64 ]] || metal=ON
  "$cmake" -S "$model_dir" -B "$build_dir" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_OSX_ARCHITECTURES="$architecture" -DCMAKE_OSX_DEPLOYMENT_TARGET=13.0 \
    -DCMAKE_OSX_SYSROOT="$sdk" -DLLAMA_SOURCE_DIR="$llama_source" -DGGML_METAL="$metal"
  "$cmake" --build "$build_dir" --config Release --target NLPproInference --parallel "$parallel"
  executables+=("$build_dir/NLPproInference")
done

resources="$contents/Resources/model"
helper="$contents/Helpers/NLPproInference"
mkdir -p "$resources" "$(dirname "$helper")"
xcrun lipo -create "${executables[@]}" -output "$helper"
xcrun lipo "$helper" -verify_arch arm64 x86_64
chmod 755 "$helper"
codesign --force --sign - --timestamp=none "$helper"
codesign --verify --strict "$helper"
cp -c "$cache_dir/$weights" "$resources/model.gguf"
cp "$model_dir/homework.gbnf" "$resources/homework.gbnf"
cp "$model_dir/THIRD-PARTY.txt" "$resources/THIRD-PARTY.txt"
cp "$llama_source/LICENSE" "$resources/LICENSE-llama.cpp.txt"
cp "$cache_dir/qwen-apache-2.0.txt" "$resources/LICENSE-Qwen.txt"
