#!/usr/bin/env bash
# Construye Confluo para Linux, con su propio Node.js y rclone (no necesita nada más instalado):
#   dist/confluo-<versión>-linux-<arq>.tar.gz     portable: cualquier distribución con systemd (install.sh)
#   dist/confluo-<versión>-1.<arq>.rpm             Fedora                       (si está rpmbuild)
#   dist/confluo_<versión>-1_<arq>.deb             Ubuntu y Debian              (si está dpkg-deb)
#   dist/PKGBUILD y dist/confluo.install           Arch Linux: makepkg, o packaging/arch/build-in-container.sh
#   dist/SHA256SUMS                                sumas de todo lo anterior
# Uso: packaging/build.sh [x64|arm64]
# Requisitos: Node 22.5+ y npm, curl, tar y gzip. rclone se compila desde su código si está instalado Go
# (1.21 o más reciente: compila siempre con Go 1.26.0, que descarga si hace falta, para que el binario salga
# idéntico en cualquier equipo; código verificado por sum.golang.org); si no, se descarga el binario
# oficial de rclone.org. Para el .rpm: rpm-build. Para el .deb: dpkg (en Fedora: sudo dnf install dpkg).
set -euo pipefail
umask 022
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
L="$HERE/linux"
ARCH="${1:-$(case "$(uname -m)" in aarch64|arm64) echo arm64;; *) echo x64;; esac)}"
case "$ARCH" in
  x64)   RPM_ARCH=x86_64;  DEB_ARCH=amd64; GOARCH=amd64 ;;
  arm64) RPM_ARCH=aarch64; DEB_ARCH=arm64; GOARCH=arm64 ;;
  *) echo "Arquitectura no soportada: $ARCH" >&2; exit 1 ;;
esac
HOST_ARCH="$(case "$(uname -m)" in aarch64|arm64) echo arm64;; x86_64|amd64) echo x64;; *) uname -m;; esac)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
NODE_VERSION="${NODE_VERSION:-v22.23.5}"
RCLONE_VERSION="${RCLONE_VERSION:-v1.76.1}"
GO_TOOLCHAIN="${GO_TOOLCHAIN:-go1.26.0}"
OUT="$ROOT/dist"; WORK="$ROOT/build/linux-$ARCH"; CACHE="$ROOT/build/cache"
PKG="$WORK/confluo-$VERSION"; APPDIR="$PKG/opt/confluo"
# Las notas de los paquetes (.rpm, .deb y la versión publicada) salen del changelog de confluo.spec:
# su última entrada tiene que ser la de esta versión.
SPEC_VERSION="$(sed -n '/^\* [A-Z][a-z][a-z] /{s/.* - \([0-9][^ ]*\)-[0-9][0-9]*$/\1/p;q}' "$HERE/fedora/confluo.spec")"
[ "$SPEC_VERSION" = "$VERSION" ] || {
  echo "La última entrada del changelog de packaging/fedora/confluo.spec es de la versión ${SPEC_VERSION:-?}, no de la $VERSION de package.json: añade la de $VERSION." >&2
  exit 1
}
# Fecha fija de la versión (la de su entrada en el changelog de confluo.spec): el mismo código produce
# exactamente el mismo .tar.gz, se construya cuando se construya.
if [ -z "${SOURCE_DATE_EPOCH:-}" ]; then
  RELEASED="$(sed -n '/^\* [A-Z][a-z][a-z] /{s/^\* \(... ... [0-9][0-9] [0-9]\{4\}\) .*/\1/p;q}' "$HERE/fedora/confluo.spec")"
  [ -n "$RELEASED" ] || { echo "No encuentro la fecha de la versión en packaging/fedora/confluo.spec" >&2; exit 1; }
  SOURCE_DATE_EPOCH="$(TZ=UTC date -d "$RELEASED" +%s)"
fi
export SOURCE_DATE_EPOCH
echo "==> Confluo $VERSION para linux-$ARCH (Node $NODE_VERSION, rclone $RCLONE_VERSION)"

rm -rf "$WORK"; mkdir -p "$APPDIR"/{bin,runtime/bin,server} "$PKG/packaging" "$OUT" "$CACHE"
ARTIFACTS=()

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
[ -f "$CACHE/SHASUMS256-$NODE_VERSION.txt" ] || \
  curl -fsSL --retry 3 -o "$CACHE/SHASUMS256-$NODE_VERSION.txt" "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
( cd "$CACHE" && grep " $TARBALL\$" "SHASUMS256-$NODE_VERSION.txt" | sha256sum -c --quiet - ) || { echo "Suma SHA-256 del runtime incorrecta" >&2; rm -f "$CACHE/$TARBALL"; exit 1; }
tar -xJf "$CACHE/$TARBALL" -C "$APPDIR/runtime" --strip-components=1 \
  "node-$NODE_VERSION-linux-$ARCH/bin/node" "node-$NODE_VERSION-linux-$ARCH/LICENSE"
mv "$APPDIR/runtime/LICENSE" "$APPDIR/runtime/LICENSE.node"

# 4. rclone (Google Drive sin Google Cloud): la misma versión probada en todas las distribuciones,
#    porque algunas traen una muy antigua. Confluo usa este en vez del del sistema (salvo RCLONE_BIN).
RCLONE_CACHED="$CACHE/rclone-$RCLONE_VERSION-linux-$GOARCH"
if [ -n "${RCLONE_BINARY:-}" ]; then
  install -m0755 "$RCLONE_BINARY" "$RCLONE_CACHED"
elif [ ! -x "$RCLONE_CACHED" ]; then
  if command -v go >/dev/null; then
    echo "    compilando rclone $RCLONE_VERSION desde su código (verificado por sum.golang.org)…"
    MOD="$WORK/rclone-build"; mkdir -p "$MOD"
    # El proxy y la base de sumas oficiales de Go, aunque la distribución los haya cambiado (algunas los
    # desactivan), y siempre la misma versión de Go: con otra, el binario cambiaría.
    export GOPROXY="${GOPROXY:-https://proxy.golang.org,direct}" GOSUMDB="${GOSUMDB:-sum.golang.org}" GOTOOLCHAIN="$GO_TOOLCHAIN"
    if ! ( cd "$MOD" && go mod init confluo.local/rclone-build \
      && GOFLAGS=-mod=mod go get "github.com/rclone/rclone@$RCLONE_VERSION" \
      && GOFLAGS=-mod=mod CGO_ENABLED=0 GOOS=linux GOARCH="$GOARCH" go build -trimpath \
           -ldflags "-s -X github.com/rclone/rclone/fs.Version=$RCLONE_VERSION" -o "$RCLONE_CACHED.part" github.com/rclone/rclone
    ) > "$WORK/rclone-build.log" 2>&1; then
      echo "No se pudo compilar rclone; detalles en $WORK/rclone-build.log" >&2; exit 1
    fi
    mv "$RCLONE_CACHED.part" "$RCLONE_CACHED"
  else
    echo "    descargando rclone $RCLONE_VERSION de rclone.org…"
    ZIP="rclone-$RCLONE_VERSION-linux-$GOARCH.zip"
    curl -fsSL --retry 3 -o "$CACHE/$ZIP" "https://downloads.rclone.org/$RCLONE_VERSION/$ZIP"
    curl -fsSL --retry 3 -o "$CACHE/SHA256SUMS-rclone-$RCLONE_VERSION" "https://downloads.rclone.org/$RCLONE_VERSION/SHA256SUMS"
    ( cd "$CACHE" && grep " $ZIP\$" "SHA256SUMS-rclone-$RCLONE_VERSION" | sha256sum -c --quiet - ) || { echo "Suma SHA-256 de rclone incorrecta" >&2; rm -f "$CACHE/$ZIP"; exit 1; }
    ( umask 022; unzip -p "$CACHE/$ZIP" "rclone-$RCLONE_VERSION-linux-$GOARCH/rclone" > "$RCLONE_CACHED.part" )
    chmod 0755 "$RCLONE_CACHED.part"; mv "$RCLONE_CACHED.part" "$RCLONE_CACHED"
  fi
fi
install -m0755 "$RCLONE_CACHED" "$APPDIR/runtime/bin/rclone"
install -m0644 "$L/rclone-COPYING" "$APPDIR/runtime/LICENSE.rclone"

# 5. Lanzador, metadatos y archivos de integración con el sistema
install -m0755 "$L/confluo" "$APPDIR/bin/confluo"
echo "$VERSION" > "$APPDIR/VERSION"
cp "$ROOT/LICENSE" "$APPDIR/LICENSE"
for f in confluo.service confluo.env confluo.desktop confluo.svg confluo.sysusers confluo.tmpfiles firewalld-confluo.xml ufw-confluo confluo.1; do
  install -m0644 "$L/$f" "$PKG/packaging/$f"
done
install -m0755 "$L/install.sh" "$PKG/install.sh"
install -m0755 "$L/uninstall.sh" "$PKG/uninstall.sh"
if [ "$ARCH" = "$HOST_ARCH" ]; then
  "$APPDIR/runtime/bin/node" --check "$APPDIR/server/index.js"
  RV="$("$APPDIR/runtime/bin/rclone" version)"
  [ "${RV%%$'\n'*}" = "rclone $RCLONE_VERSION" ] || { echo "rclone no es la versión $RCLONE_VERSION" >&2; exit 1; }
fi

# 6. Paquete portable, reproducible (orden, fechas y dueños fijos)
TGZ="$OUT/confluo-$VERSION-linux-$ARCH.tar.gz"
tar -C "$WORK" --sort=name --mtime="@$SOURCE_DATE_EPOCH" --owner=0 --group=0 --numeric-owner \
  --pax-option=exthdr.name=%d/PaxHeaders/%f,delete=atime,delete=ctime -cf - "confluo-$VERSION" | gzip -9n > "$TGZ"
ARTIFACTS+=("$TGZ"); echo "==> $TGZ"

# 7. Fedora (.rpm)
if command -v rpmbuild >/dev/null; then
  TOP="$WORK/rpmbuild"; mkdir -p "$TOP"/{SOURCES,SPECS,BUILD,RPMS,SRPMS}
  cp "$TGZ" "$TOP/SOURCES/"
  rpmbuild -bb "$HERE/fedora/confluo.spec" --quiet \
    --define "_topdir $TOP" --define "confluo_version $VERSION" \
    --define "confluo_arch $ARCH" --define "rpm_arch $RPM_ARCH" \
    --define "dist %{nil}" --target "$RPM_ARCH" \
    --define "_binary_payload w19.zstdio" --define "_buildhost reproducible" \
    --define "use_source_date_epoch_as_buildtime 1" --define "clamp_mtime_to_source_date_epoch 1"
  RPM="$OUT/confluo-$VERSION-1.$RPM_ARCH.rpm"
  cp "$TOP/RPMS/$RPM_ARCH/confluo-$VERSION-1.$RPM_ARCH.rpm" "$RPM"
  ARTIFACTS+=("$RPM"); echo "==> $RPM"
else
  echo "(rpmbuild no está instalado: sudo dnf install rpm-build — se omite el .rpm)"
fi

# 8. Ubuntu y Debian (.deb)
if command -v dpkg-deb >/dev/null; then
  D="$WORK/deb"; rm -rf "$D"; mkdir -p "$D/opt" "$D/usr/bin" "$D/DEBIAN"
  cp -a "$APPDIR" "$D/opt/confluo"
  ln -s /opt/confluo/bin/confluo "$D/usr/bin/confluo"
  install -Dm0644 "$L/confluo.service" "$D/usr/lib/systemd/system/confluo.service"
  install -Dm0644 "$L/confluo.sysusers" "$D/usr/lib/sysusers.d/confluo.conf"
  install -Dm0644 "$L/confluo.tmpfiles" "$D/usr/lib/tmpfiles.d/confluo.conf"
  install -Dm0600 "$L/confluo.env" "$D/etc/confluo/confluo.env"; chmod 0700 "$D/etc/confluo"
  install -Dm0644 "$L/ufw-confluo" "$D/etc/ufw/applications.d/confluo"
  install -Dm0644 "$L/firewalld-confluo.xml" "$D/usr/lib/firewalld/services/confluo.xml"
  install -Dm0644 "$L/confluo.desktop" "$D/usr/share/applications/confluo.desktop"
  install -Dm0644 "$L/confluo.svg" "$D/usr/share/icons/hicolor/scalable/apps/confluo.svg"
  install -Dm0644 "$HERE/debian/copyright" "$D/usr/share/doc/confluo/copyright"
  node "$HERE/debian/changelog.mjs" "$HERE/fedora/confluo.spec" | gzip -9n > "$D/usr/share/doc/confluo/changelog.Debian.gz"
  install -d "$D/usr/share/man/man1"; gzip -9n < "$L/confluo.1" > "$D/usr/share/man/man1/confluo.1.gz"
  install -Dm0644 "$HERE/debian/lintian-overrides" "$D/usr/share/lintian/overrides/confluo"
  # Tamaño instalado en KiB, archivo por archivo como dpkg-gencontrol: no depende del sistema de archivos.
  SIZE="$(cd "$D" && find . -mindepth 1 -path ./DEBIAN -prune -o -printf '%y %s\n' \
    | awk '{ n += ($1 == "f" || $1 == "l") ? int(($2 + 1023) / 1024) : 1 } END { print n + 1 }')"
  sed -e "s/@VERSION@/$VERSION/" -e "s/@DEB_ARCH@/$DEB_ARCH/" -e "s/@SIZE@/$SIZE/" "$HERE/debian/control.in" > "$D/DEBIAN/control"
  install -m0644 "$HERE/debian/conffiles" "$D/DEBIAN/conffiles"
  for s in postinst prerm postrm; do install -m0755 "$HERE/debian/$s" "$D/DEBIAN/$s"; done
  ( cd "$D" && find . -path ./DEBIAN -prune -o -path ./etc -prune -o -type f -printf '%P\0' \
      | LC_ALL=C sort -z | xargs -0 md5sum > DEBIAN/md5sums )
  find "$D" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
  DEB="$OUT/confluo_${VERSION}-1_${DEB_ARCH}.deb"
  dpkg-deb --root-owner-group -Zxz --build "$D" "$DEB" >/dev/null
  ARTIFACTS+=("$DEB"); echo "==> $DEB"
else
  echo "(dpkg-deb no está instalado — se omite el .deb)"
fi

# 9. Arch Linux: PKGBUILD con la suma de este .tar.gz (solo x86_64, la arquitectura de Arch)
if [ "$ARCH" = x64 ]; then
  SUM="$(sha256sum "$TGZ" | cut -d' ' -f1)"
  sed -i -e "s/^pkgver=.*/pkgver=$VERSION/" -e "s/^sha256sums_x86_64=.*/sha256sums_x86_64=('$SUM')/" "$HERE/arch/PKGBUILD"
  cp "$HERE/arch/PKGBUILD" "$HERE/arch/confluo.install" "$OUT/"
  ARTIFACTS+=("$OUT/PKGBUILD" "$OUT/confluo.install"); echo "==> $OUT/PKGBUILD"
  if command -v makepkg >/dev/null && [ "$(id -u)" != 0 ]; then
    A="$ROOT/build/arch"; rm -rf "$A"; mkdir -p "$A"
    cp "$OUT/PKGBUILD" "$OUT/confluo.install" "$TGZ" "$A/"
    ( cd "$A" && makepkg --noconfirm --cleanbuild >/dev/null )
    cp "$A"/confluo-"$VERSION"-*.pkg.tar.zst "$OUT/"
    ARTIFACTS+=("$(ls "$OUT"/confluo-"$VERSION"-*.pkg.tar.zst)"); echo "==> ${ARTIFACTS[-1]}"
  else
    echo "    (para el paquete de Arch: makepkg en Arch, o packaging/arch/build-in-container.sh con podman o docker)"
  fi
fi

# 10. Sumas SHA-256 de lo que se publica
( cd "$OUT" && for a in "${ARTIFACTS[@]}"; do basename "$a"; done | xargs sha256sum > "SHA256SUMS" )
echo "==> $OUT/SHA256SUMS"
