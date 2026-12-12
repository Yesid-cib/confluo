#!/usr/bin/env bash
# Instala Confluo sin rpm ni deb (cualquier distribución con systemd): sudo ./install.sh
# Si prefieres no instalar nada, puedes ejecutarlo directamente: ./opt/confluo/bin/confluo
set -euo pipefail
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ "$(id -u)" = 0 ] || { echo "Ejecuta: sudo $0" >&2; exit 1; }
P="$SRC/packaging"

echo "Instalando Confluo $(cat "$SRC/opt/confluo/VERSION") en /opt/confluo…"
rm -rf /opt/confluo.new && cp -a "$SRC/opt/confluo" /opt/confluo.new
chown -R root:root /opt/confluo.new && chmod -R go-w /opt/confluo.new
rm -rf /opt/confluo && mv /opt/confluo.new /opt/confluo
ln -sf /opt/confluo/bin/confluo /usr/bin/confluo

getent group confluo >/dev/null || groupadd -r confluo
getent passwd confluo >/dev/null || useradd -r -g confluo -d /var/lib/confluo -s /usr/sbin/nologin -c "Confluo" confluo
install -dm0700 -o confluo -g confluo /var/lib/confluo
install -Dm0644 "$P/confluo.service" /usr/lib/systemd/system/confluo.service
install -Dm0644 "$P/confluo.sysusers" /usr/lib/sysusers.d/confluo.conf
install -Dm0644 "$P/confluo.tmpfiles" /usr/lib/tmpfiles.d/confluo.conf
install -dm0700 /etc/confluo
[ -f /etc/confluo/confluo.env ] || install -m0600 "$P/confluo.env" /etc/confluo/confluo.env
install -Dm0644 "$P/confluo.desktop" /usr/share/applications/confluo.desktop
install -Dm0644 "$P/confluo.svg" /usr/share/icons/hicolor/scalable/apps/confluo.svg
install -Dm0644 "$P/confluo.1" /usr/share/man/man1/confluo.1
[ -d /usr/lib/firewalld/services ] && install -m0644 "$P/firewalld-confluo.xml" /usr/lib/firewalld/services/confluo.xml || true
[ -d /etc/ufw/applications.d ] && { [ -f /etc/ufw/applications.d/confluo ] || install -m0644 "$P/ufw-confluo" /etc/ufw/applications.d/confluo; } || true
# En Fedora con SELinux, devuelve las etiquetas correctas a lo copiado.
command -v restorecon >/dev/null && restorecon -RF /opt/confluo /usr/bin/confluo /var/lib/confluo /etc/confluo >/dev/null 2>&1 || true
command -v update-desktop-database >/dev/null && update-desktop-database -q /usr/share/applications || true
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -q /usr/share/icons/hicolor 2>/dev/null || true
[ -d /run/systemd/system ] && systemctl daemon-reload && systemctl try-restart confluo.service || true

cat <<MSG
Listo.
  · Aplicación de escritorio: búscala como "Confluo" en el menú, o escribe: confluo
  · Servicio para toda la red: sudo systemctl enable --now confluo   (puerto 8080)
    y abre el puerto: sudo firewall-cmd --permanent --add-service=confluo && sudo firewall-cmd --reload  (firewalld)
                      sudo ufw allow Confluo                                                               (ufw)
  · Desinstalar: sudo $SRC/uninstall.sh
MSG
