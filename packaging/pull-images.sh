#!/usr/bin/env bash
# Descarga las imágenes de contenedor de las pruebas y del paquete de Arch, con reintentos.
# Si Docker Hub limita las descargas (pasa en equipos compartidos, como los de GitHub Actions), usa las
# copias oficiales de las mismas imágenes en AWS (public.ecr.aws/docker/library) o en Google
# (mirror.gcr.io/library) y les pone el nombre de $REGISTRY, que es el que buscan los demás scripts.
# Uso: packaging/pull-images.sh imagen...        (por ejemplo: fedora:43 debian:12 archlinux:base-devel)
#      REGISTRY=otro.registro/library packaging/pull-images.sh ...
set -euo pipefail
ENGINE="${CONTAINER_ENGINE:-$(command -v podman || command -v docker || true)}"
[ -n "$ENGINE" ] || { echo "Necesitas podman o docker." >&2; exit 1; }
REGISTRY="${REGISTRY:-docker.io/library}"

SOURCES=("$REGISTRY")
for s in docker.io/library public.ecr.aws/docker/library mirror.gcr.io/library; do
  [ "$s" = "$REGISTRY" ] || SOURCES+=("$s")
done

for image in "$@"; do
  want="$REGISTRY/$image"
  # Ya está (de una descarga anterior): no hace falta volver a bajarla.
  "$ENGINE" image inspect "$want" >/dev/null 2>&1 && continue
  got=""
  for attempt in 1 2 3; do
    for src in "${SOURCES[@]}"; do
      if "$ENGINE" pull -q "$src/$image" >/dev/null 2>&1; then
        [ "$src" = "$REGISTRY" ] || "$ENGINE" tag "$src/$image" "$want"
        echo "    $want (de $src)"
        got=1
        break 2
      fi
    done
    [ "$attempt" = 3 ] || sleep $((attempt * 20))
  done
  [ -n "$got" ] || { echo "No se pudo descargar la imagen $image de ${SOURCES[*]}" >&2; exit 1; }
done
