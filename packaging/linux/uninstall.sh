#!/usr/bin/env bash
# Quita Confluo instalado con install.sh. Tus datos NO se borran:
#   servicio: /var/lib/confluo · escritorio: ~/.local/share/confluo
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Ejecuta: sudo $0" >&2; exit 1; }
[ -d /run/systemd/system ] && systemctl disable --now confluo.service 2>/dev/null || true
rm -rf /opt/confluo /usr/bin/confluo /usr/lib/systemd/system/confluo.service /usr/lib/sysusers.d/confluo.conf \
  /usr/lib/tmpfiles.d/confluo.conf /etc/ufw/applications.d/confluo \
  /usr/share/applications/confluo.desktop /usr/share/icons/hicolor/scalable/apps/confluo.svg \
  /usr/lib/firewalld/services/confluo.xml /usr/share/man/man1/confluo.1
[ -d /run/systemd/system ] && systemctl daemon-reload || true
echo "Confluo desinstalado. Datos conservados en /var/lib/confluo y /etc/confluo (bórralos a mano si quieres)."
