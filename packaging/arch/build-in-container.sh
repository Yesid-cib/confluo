#!/usr/bin/env bash
# Construye el paquete de Arch Linux con el makepkg oficial dentro de un contenedor archlinux:base-devel,
# para poder hacerlo desde Fedora o Ubuntu. Antes ejecuta packaging/build.sh (crea dist/PKGBUILD y el .tar.gz).
# Uso: packaging/arch/build-in-container.sh      (CONTAINER_ENGINE=docker para elegir el motor; otra imagen:
#      ARCH_IMAGE=..., u otro registro para la oficial: REGISTRY=mirror.gcr.io/library)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
ENGINE="${CONTAINER_ENGINE:-$(command -v podman || command -v docker || true)}"
[ -n "$ENGINE" ] || { echo "Necesitas podman o docker." >&2; exit 1; }
REGISTRY="${REGISTRY:-docker.io/library}"
IMAGE="${ARCH_IMAGE:-$REGISTRY/archlinux:base-devel}"
TGZ="confluo-$VERSION-linux-x64.tar.gz"
for f in PKGBUILD confluo.install "$TGZ"; do
  [ -f "$ROOT/dist/$f" ] || { echo "Falta dist/$f: ejecuta antes packaging/build.sh" >&2; exit 1; }
done
[ -n "${ARCH_IMAGE:-}" ] || REGISTRY="$REGISTRY" CONTAINER_ENGINE="$ENGINE" "$ROOT/packaging/pull-images.sh" archlinux:base-devel

# La misma fecha fija que packaging/build.sh: la de la versión en el changelog de confluo.spec.
if [ -z "${SOURCE_DATE_EPOCH:-}" ]; then
  RELEASED="$(sed -n '/^\* [A-Z][a-z][a-z] /{s/^\* \(... ... [0-9][0-9] [0-9]\{4\}\) .*/\1/p;q}' "$ROOT/packaging/fedora/confluo.spec")"
  SOURCE_DATE_EPOCH="$(TZ=UTC date -d "$RELEASED" +%s)"
fi

W="$ROOT/build/arch"; rm -rf "$W"; mkdir -p "$W"
cp "$ROOT/dist/PKGBUILD" "$ROOT/dist/confluo.install" "$ROOT/dist/$TGZ" "$W/"
# makepkg no se ejecuta como root: lo hace un usuario temporal del contenedor. El .tar.gz ya está
# en la carpeta, así que no descarga nada, pero comprueba su suma SHA-256 con la del PKGBUILD.
# Al terminar, los archivos vuelven a ser tuyos (con podman sin root, tu usuario es el root del contenedor).
case "$ENGINE" in *podman) OWNER=0:0 ;; *) OWNER="$(id -u):$(id -g)" ;; esac
"$ENGINE" run --rm -v "$W:/build:Z" -e OWNER="$OWNER" \
  -e PACKAGER="${PACKAGER:-Yesid-cib <365786532+Yesid-cib@users.noreply.github.com>}" \
  -e SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" \
  "$IMAGE" bash -euc '
    useradd -m constructor
    chown -R constructor /build
    runuser -u constructor -- env PACKAGER="$PACKAGER" SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" \
      bash -c "cd /build && makepkg --noconfirm --cleanbuild"
    chown -R "$OWNER" /build
  '
cp "$W"/confluo-"$VERSION"-*.pkg.tar.zst "$ROOT/dist/"
# Añade el paquete a dist/SHA256SUMS (sustituye la línea si ya estaba).
( cd "$ROOT/dist" && PKGFILE="$(basename "$(ls "$W"/confluo-"$VERSION"-*.pkg.tar.zst)")" \
  && { grep -v "  $PKGFILE\$" SHA256SUMS 2>/dev/null || true; sha256sum "$PKGFILE"; } > SHA256SUMS.new \
  && mv SHA256SUMS.new SHA256SUMS && echo "==> dist/$PKGFILE" )
