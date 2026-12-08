#!/bin/bash
set -euo pipefail

if [[ $# -ne 1 || -z "$1" ]]; then
  printf 'Usage: %s <output-directory>\n' "$0" >&2
  exit 2
fi

if [[ "$(uname -s)" != Darwin ]]; then
  printf 'NLPpro macOS packaging requires macOS and the Apple developer tools.\n' >&2
  exit 1
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
app_dir="$(cd "$script_dir/.." && pwd -P)"
plist="$script_dir/Info.plist"
version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]

mkdir -p -- "$1"
output="$(cd -- "$1" && pwd -P)"
bundle_name="NLPpro.app"
image_name="NLPpro-$version-macOS.dmg"
for name in "$bundle_name" "$image_name"; do
  if [[ -e "$output/$name" || -L "$output/$name" ]]; then
    printf 'Output already exists, choose a clean directory: %s\n' "$output/$name" >&2
    exit 1
  fi
done

work_dir="$(mktemp -d "$output/.nlppro-macos.XXXXXXXX")"
web_dir="$(mktemp -d "${TMPDIR:-/tmp}/nlppro-desktop-web.XXXXXXXX")"
trap 'rm -rf -- "$work_dir" "$web_dir"' EXIT

bundle="$work_dir/$bundle_name"
resources="$bundle/Contents/Resources"
executable="$bundle/Contents/MacOS/NLPpro"
mkdir -p "$resources" "$(dirname "$executable")"
cp "$plist" "$bundle/Contents/Info.plist"
node "$app_dir/build.cjs" "$web_dir"
ditto "$web_dir" "$resources/web"

sdk="$(xcrun --sdk macosx --show-sdk-path)"
frameworks=(-framework AppKit -framework WebKit -framework PDFKit -framework Vision -framework ImageIO)
if [[ -d "$sdk/System/Library/Frameworks/FoundationModels.framework" ]]; then
  frameworks+=(-Xlinker -weak_framework -Xlinker FoundationModels)
fi
for architecture in arm64 x86_64; do
  xcrun --sdk macosx swiftc -parse-as-library -O \
    -sdk "$sdk" -target "$architecture-apple-macosx13.0" \
    "${frameworks[@]}" -module-name NLPpro \
    "$script_dir/NLPpro.swift" "$script_dir/HomeworkDocument.swift" \
    "$script_dir/HomeworkModel.swift" "$script_dir/HomeworkBridge.swift" \
    "$script_dir/HomeworkSelfTest.swift" -o "$work_dir/NLPpro-$architecture"
done
xcrun lipo -create "$work_dir/NLPpro-arm64" "$work_dir/NLPpro-x86_64" -output "$executable"
xcrun lipo "$executable" -verify_arch arm64 x86_64
chmod 755 "$executable"

iconset="$work_dir/NLPpro.iconset"
mkdir "$iconset"
for logical_size in 16 32 128 256 512; do
  for scale in 1 2; do
    pixels=$((logical_size * scale))
    suffix=""
    [[ "$scale" -ne 2 ]] || suffix="@2x"
    icon="$iconset/icon_${logical_size}x${logical_size}${suffix}.png"
    sips -z "$pixels" "$pixels" "$app_dir/icons/nlppro-512.png" --out "$icon" >/dev/null
  done
done
iconutil -c icns "$iconset" -o "$resources/NLPpro.icns"

codesign --force --sign - --timestamp=none "$bundle"
codesign --verify --deep --strict "$bundle"

disk_contents="$work_dir/disk"
mkdir "$disk_contents"
ditto "$bundle" "$disk_contents/$bundle_name"
ln -s /Applications "$disk_contents/Applications"
disk_image="$work_dir/$image_name"
hdiutil create -srcfolder "$disk_contents" -volname NLPpro -fs HFS+ -format UDZO "$disk_image"
hdiutil verify "$disk_image"

mkdir "$output/$bundle_name"
ditto "$bundle" "$output/$bundle_name"
node -e 'require("node:fs").linkSync(process.argv[1], process.argv[2])' "$disk_image" "$output/$image_name"
printf 'NLPpro app: %s\nDisk image: %s\n' "$output/$bundle_name" "$output/$image_name"
