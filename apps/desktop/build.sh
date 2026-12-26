#!/usr/bin/env bash
set -euo pipefail
umask 022
cd "$(dirname "$0")"
root=$(realpath ../..)
alpha=$(awk '$1=="const" && $2=="desktopAlpha" {print $4}' updates.go)
[[ "$alpha" =~ ^[1-9][0-9]*$ ]]
out="$root/work/desktop/dist-alpha$alpha"
key=$(openssl pkey -pubin -in release.pub -outform DER | od -An -v -tx1 | tr -d ' \n')
[[ "$key" =~ ^302a300506032b6570032100[0-9a-f]{64}$ ]] || exit 1
mkdir -p "$out"
rm -f "$out/manifest.sig"
build=$(mktemp -d "$root/work/desktop/build.XXXXXX")
trap 'rm -rf -- "$build"' EXIT
export CGO_ENABLED=0 GOARCH=amd64
win="$build/windows"
arch="$build/arch"
linux="$arch/opt/browser-bridge"
mkdir -p "$win" "$linux"
GOOS=linux go build -trimpath -buildvcs=false -ldflags="-s -w" -o "$linux/browser-bridge" .
GOOS=windows go build -trimpath -buildvcs=false -ldflags="-s -w -H windowsgui" -o "$win/BrowserBridge.exe" .
for dir in "$linux" "$win"; do
  mkdir -p "$dir"/{apps/engine,apps/desktop,node_modules,licenses}
  cp "$root"/{LICENSE,NOTICE} "$dir"
  cp "$root"/apps/engine/{browser,control,health}.js "$dir/apps/engine"
  echo '{"type":"module"}' > "$dir/package.json"
  cp ../files.js "$dir/apps"
  cp worker.mjs viewer.mjs files.mjs assist.mjs record.mjs "$dir/apps/desktop"
  cp -R "$root/node_modules/playwright-core" "$dir/node_modules/"
  cp "$(go env GOROOT)/LICENSE" "$dir/licenses/go.txt"
  for mod in github.com/energye/systray github.com/godbus/dbus/v5 github.com/gorilla/websocket golang.org/x/sys; do
    src=$(go list -m -f '{{.Dir}}' "$mod")
    cp "$src/LICENSE" "$dir/licenses/$(basename "$mod").txt"
  done
done
cp "$NODE_WIN_DIR/node.exe" "$win/"
cp "$NODE_WIN_DIR/LICENSE" "$win/licenses/node.txt"
python3 - "$out" "$win" "$linux" <<'PYZIP'
import pathlib, sys, zipfile
out, win, linux = map(pathlib.Path,sys.argv[1:])
for platform, root in [('windows',win),('linux',linux)]:
    with zipfile.ZipFile(out/f'desktop-{platform}-amd64.zip','w',zipfile.ZIP_DEFLATED) as z:
        for path in sorted(root.rglob('*')):
            if path.is_symlink():
                raise ValueError(path)
            if path.is_file():
                z.write(path,path.relative_to(root))
PYZIP
sed "s/@VERSION@/0.1.0-alpha.$alpha/g" windows.nsi > "$build/windows.nsi"
cd "$build"
python3 - <<'PY'
from pathlib import Path
with open("remove.nsh","w") as f:
 for path in sorted(Path("windows").rglob("*"),reverse=True):
  rel=str(path.relative_to("windows")).replace("/","\\")
  print(('RMDir' if path.is_dir() else 'Delete')+' "$INSTDIR\\'+rel+'"',file=f)
PY
makensis -V2 windows.nsi
mv BrowserBridge-Setup-x64.exe "$out/BrowserBridge-Setup-alpha${alpha}-x64.exe"
cd "$arch"
mkdir -p usr/bin usr/share/applications usr/share/licenses/browser-bridge
cp opt/browser-bridge/LICENSE usr/share/licenses/browser-bridge/
mkdir -p usr/share/icons/hicolor/128x128/apps
cp "$root/apps/desktop/argon.png" usr/share/icons/hicolor/128x128/apps/browser-bridge.png
ln -s /opt/browser-bridge/browser-bridge usr/bin/browser-bridge
cat > usr/share/applications/browser-bridge.desktop <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Browser Bridge
Comment=Vincular un navegador dedicado con agentes MCP
Exec=/usr/bin/browser-bridge
Icon=browser-bridge
Categories=Network;
Terminal=false
DESKTOP
cat > .PKGINFO <<INFO
pkgname = browser-bridge
pkgbase = browser-bridge
pkgver = 0.1.0alpha${alpha}-1
pkgdesc = Browser Bridge desktop device for MCP
url = https://github.com/ArgonTechSolutions/agentic-browser-bridge
builddate = $(date +%s)
packager = Argon Tech Solutions
size = $(du -sb opt usr | awk '{s+=$1}END{print s}')
arch = x86_64
license = Apache-2.0
optdepend = google-chrome: default browser (Chrome Stable)
optdepend = chromium: alternative with ABB_DESKTOP_BROWSER=chromium
depend = nodejs>=24
depend = zenity
depend = libsecret
optdepend = gnome-keyring: Secret Service if the desktop has no provider
optdepend = xdg-utils: open the official download page
INFO
bsdtar --uid 0 --gid 0 --uname root --gname root -c --format=mtree --options='!all,use-set,type,uid,gid,mode,time,size,sha256' .PKGINFO opt usr | gzip -n > .MTREE
bsdtar --uid 0 --gid 0 --uname root --gname root --zstd -cf "$out/browser-bridge-0.1.0alpha${alpha}-1-x86_64.pkg.tar.zst" .PKGINFO .MTREE opt usr
cd "$out"
sha256sum BrowserBridge-Setup-alpha${alpha}-x64.exe browser-bridge-0.1.0alpha${alpha}-1-x86_64.pkg.tar.zst desktop-{windows,linux}-amd64.zip > SHA256SUMS
python3 - "$alpha" <<'PYMAN'
import json, pathlib, sys, time
files = {}
for line in pathlib.Path('SHA256SUMS').read_text().splitlines():
    digest, name = line.split()
    files[name] = dict(size=pathlib.Path(name).stat().st_size, sha256=digest)
manifest = dict(schema=1, product='ArgonTechSolutions/agentic-browser-bridge',
                tag='desktop-v0.1.0-alpha.' + sys.argv[1], expires=int(time.time())+90*86400, files=files)
pathlib.Path('manifest.json').write_text(json.dumps(manifest, sort_keys=True, indent=2)+'\n')
PYMAN
cat SHA256SUMS
