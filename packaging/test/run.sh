#!/usr/bin/env bash
# Prueba los paquetes de dist/ instalándolos en contenedores limpios de cada distribución, sin red:
# instalación, servicio del sistema y su primera cuenta, modo escritorio sin contraseña (y que otro usuario
# no pueda entrar), subida y descarga cifradas, Google con el rclone incluido («Continuar con Google» en el
# servicio y conectar Google Drive en el escritorio), reinstalación y desinstalación (los datos se quedan).
# Uso: packaging/test/run.sh [fedora-43 fedora-45 ubuntu-22.04 ubuntu-24.04 ubuntu-26.04 debian-12 debian-13 arch portable]
#      (sin nombres: todas a la vez). Antes: packaging/build.sh y packaging/arch/build-in-container.sh.
# Necesita podman o docker (CONTAINER_ENGINE=docker para elegir). Las imágenes se descargan con
# packaging/pull-images.sh, que reintenta y, si Docker Hub limita las descargas, usa sus copias oficiales.
# Otro registro: REGISTRY=mirror.gcr.io/library packaging/test/run.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
ENGINE="${CONTAINER_ENGINE:-$(command -v podman || command -v docker || true)}"
[ -n "$ENGINE" ] || { echo "Necesitas podman o docker." >&2; exit 1; }
REGISTRY="${REGISTRY:-docker.io/library}"

# Distribución → imagen y tipo de paquete.
declare -A IMAGE=(
  [fedora-43]="fedora:43 rpm" [fedora-45]="fedora:45 rpm"
  [ubuntu-22.04]="ubuntu:22.04 deb" [ubuntu-24.04]="ubuntu:24.04 deb" [ubuntu-26.04]="ubuntu:26.04 deb"
  [debian-12]="debian:12 deb" [debian-13]="debian:13 deb"
  [arch]="archlinux:latest arch" [portable]="debian:12 tgz"
)
NAMES=(fedora-43 fedora-45 ubuntu-22.04 ubuntu-24.04 ubuntu-26.04 debian-12 debian-13 arch portable)
[ $# -gt 0 ] && NAMES=("$@")
for name in "${NAMES[@]}"; do
  [ -n "${IMAGE[$name]:-}" ] || { echo "No conozco «$name». Opciones: ${!IMAGE[*]}" >&2; exit 1; }
done
for f in "confluo-$VERSION-1.x86_64.rpm" "confluo_$VERSION-1_amd64.deb" "confluo-$VERSION-1-x86_64.pkg.tar.zst" \
  "confluo-$VERSION-linux-x64.tar.gz"; do
  [ -f "$ROOT/dist/$f" ] || echo "Aviso: falta dist/$f; fallarán las pruebas de ese paquete." >&2
done

images=()
for name in "${NAMES[@]}"; do read -r image _ <<< "${IMAGE[$name]}"; images+=("$image"); done
mapfile -t images < <(printf '%s\n' "${images[@]}" | sort -u)
REGISTRY="$REGISTRY" CONTAINER_ENGINE="$ENGINE" "$ROOT/packaging/pull-images.sh" "${images[@]}"

OUT="$ROOT/build/test"; mkdir -p "$OUT"
echo "==> Probando Confluo $VERSION en: ${NAMES[*]} (registros en build/test/)"
pids=(); logs=()
for name in "${NAMES[@]}"; do
  read -r image kind <<< "${IMAGE[$name]}"
  "$ENGINE" run --rm --network none -e CONFLUO_VERSION="$VERSION" \
    -v "$ROOT/dist:/pkgs:ro,z" -v "$HERE:/t:ro,z" "$REGISTRY/$image" \
    bash /t/in-container.sh "$kind" > "$OUT/$name.log" 2>&1 &
  pids+=("$!"); logs+=("$OUT/$name.log")
done
status=0
for pid in "${pids[@]}"; do wait "$pid" || status=1; done
for i in "${!NAMES[@]}"; do
  grep -h '^=== RESULTADO' "${logs[$i]}" || echo "=== ${NAMES[$i]}: no terminó; mira ${logs[$i]}"
done
grep -H '^FAIL' "${logs[@]}" || true
exit "$status"
