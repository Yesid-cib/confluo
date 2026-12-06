#!/usr/bin/env bash
# Construye Confluo para Linux:
#   dist/confluo-<versión>-linux-<arq>.tar.gz   (portable, con install.sh)
#   dist/confluo-<versión>-1.<arq>.rpm           (Fedora/RHEL; si rpmbuild está instalado)
# Uso: packaging/fedora/build.sh [x64|arm64]
# Requisitos: Node 22.5+ y npm (para compilar), curl, tar; rpm-build para el .rpm.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
ARCH="${1:-$(case "$(uname -m)" in aarch64|arm64) echo arm64;; *) echo x64;; esac)}"
case "$ARCH" in x64) RPM_ARCH=x86_64;; arm64) RPM_ARCH=aarch64;; *) echo "Arquitectura no soportada: $ARCH" >&2; exit 1;; esac
VERSION="$(node -p "require('$ROOT/package.json').version")"
NODE_VERSION="${NODE_VERSION:-v22.23.5}"
OUT="$ROOT/dist"; WORK="$ROOT/build/linux-$ARCH"; CACHE="$ROOT/build/cache"
PKG="$WORK/confluo-$VERSION"; APPDIR="$PKG/opt/confluo"
echo "==> Confluo $VERSION para linux-$ARCH (runtime Node $NODE_VERSION)"

rm -rf "$WORK"; mkdir -p "$APPDIR"/{bin,runtime/bin,server} "$PKG/packaging" "$OUT" "$CACHE"

# 1. Interfaz web
cd "$ROOT"
[ -d node_modules ] || npm ci
npm run build -w web >/dev/null
cp -a web/dist "$APPDIR/web"

# 2. Servidor en un solo archivo (sin node_modules)
BANNER="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
"$ROOT/node_modules/.bin/esbuild" server/src/index.ts server/src/cli/set-role.ts \
  --bundle --platform=node --target=node22 --format=esm --outdir="$APPDIR/server" \
  --banner:js="$BANNER" --minify-syntax --legal-comments=external --log-level=warning
echo '{"type":"module"}' > "$APPDIR/server/package.json"

# 3. Runtime oficial de Node.js, verificado con su suma SHA-256
TARBALL="node-$NODE_VERSION-linux-$ARCH.tar.xz"
if [ ! -f "$CACHE/$TARBALL" ]; then
  curl -fsSL --retry 3 -o "$CACHE/$TARBALL.part" "https://nodejs.org/dist/$NODE_VERSION/$TARBALL"
  mv "$CACHE/$TARBALL.part" "$CACHE/$TARBALL"
fi
curl -fsSL --retry 3 -o "$CACHE/SHASUMS256-$NODE_VERSION.txt" "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
( cd "$CACHE" && grep " $TARBALL\$" "SHASUMS256-$NODE_VERSION.txt" | sha256sum -c --quiet - ) || { echo "Suma SHA-256 del runtime incorrecta" >&2; rm -f "$CACHE/$TARBALL"; exit 1; }
tar -xJf "$CACHE/$TARBALL" -C "$APPDIR/runtime" --strip-components=1 \
  "node-$NODE_VERSION-linux-$ARCH/bin/node" "node-$NODE_VERSION-linux-$ARCH/LICENSE"
mv "$APPDIR/runtime/LICENSE" "$APPDIR/runtime/LICENSE.node"

# 4. Lanzador, metadatos y archivos de integración con el sistema
install -m0755 "$HERE/confluo" "$APPDIR/bin/confluo"
echo "$VERSION" > "$APPDIR/VERSION"
cp "$ROOT/LICENSE" "$APPDIR/LICENSE"
for f in confluo.service confluo.env confluo.desktop confluo.svg confluo.sysusers firewalld-confluo.xml; do cp "$HERE/$f" "$PKG/packaging/"; done
install -m0755 "$HERE/install.sh" "$PKG/install.sh"
install -m0755 "$HERE/uninstall.sh" "$PKG/uninstall.sh"
"$APPDIR/runtime/bin/node" --check "$APPDIR/server/index.js"

# 5. Paquete portable
TGZ="$OUT/confluo-$VERSION-linux-$ARCH.tar.gz"
tar -C "$WORK" --owner=0 --group=0 -czf "$TGZ" "confluo-$VERSION"
echo "==> $TGZ"

# 6. Paquete RPM
if command -v rpmbuild >/dev/null; then
  TOP="$WORK/rpmbuild"; mkdir -p "$TOP"/{SOURCES,SPECS,BUILD,RPMS,SRPMS}
  cp "$TGZ" "$TOP/SOURCES/"
  rpmbuild -bb "$HERE/confluo.spec" --quiet \
    --define "_topdir $TOP" --define "confluo_version $VERSION" \
    --define "confluo_arch $ARCH" --define "rpm_arch $RPM_ARCH" \
    --define "dist %{nil}" --target "$RPM_ARCH" \
    --define "_binary_payload w19.zstdio"
  cp "$TOP"/RPMS/*/confluo-*.rpm "$OUT/"
  echo "==> $(ls "$OUT"/confluo-"$VERSION"-*.rpm)"
else
  echo "(rpmbuild no está instalado: sudo dnf install rpm-build  — se omite el .rpm)"
fi
