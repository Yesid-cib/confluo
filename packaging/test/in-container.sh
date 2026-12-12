#!/bin/bash
# Prueba de instalación de Confluo dentro de un contenedor limpio (la lanza packaging/test/run.sh).
#   /pkgs  paquetes de dist/ (solo lectura)      /t  esta carpeta (client.mjs, asuser.mjs)
# Uso: CONFLUO_VERSION=1.3.0 in-container.sh deb|apt|rpm|arch|tgz      (tgz: el portable con install.sh)
set -u
KIND="$1"
V="${CONFLUO_VERSION:?falta CONFLUO_VERSION}"
PASS=0; FAIL=0
ok() { echo "PASS $*"; PASS=$((PASS + 1)); }
ko() { echo "FAIL $*"; FAIL=$((FAIL + 1)); }
check() {
  local d="$1"; shift
  if "$@" > /tmp/check.out 2>&1; then ok "$d"; else ko "$d → $(tail -n 6 /tmp/check.out | tr '\n' ' ' | cut -c1-400)"; fi
}
. /etc/os-release
echo "=== $PRETTY_NAME — paquete: $KIND"
DEB=/pkgs/confluo_${V}-1_amd64.deb; RPM=/pkgs/confluo-${V}-1.x86_64.rpm; ZST=/pkgs/confluo-${V}-1-x86_64.pkg.tar.zst
TGZ=/pkgs/confluo-${V}-linux-x64.tar.gz; T=/tmp/portable/confluo-$V
NODE=/opt/confluo/runtime/bin/node
# Las imágenes mínimas de contenedor no instalan manuales; un sistema normal sí: se simula uno normal.
rm -f /etc/dpkg/dpkg.cfg.d/excludes
[ -f /etc/pacman.conf ] && sed -i '/^NoExtract *= *usr\/share\/man/d' /etc/pacman.conf

install_pkg() {
  case "$KIND" in
    deb) dpkg -i "$DEB" ;;
    apt) DEBIAN_FRONTEND=noninteractive apt-get install -y "$DEB" ;;
    rpm) dnf install -y --disablerepo='*' "$RPM" ;;
    arch) pacman -U --noconfirm "$ZST" ;;
    tgz) mkdir -p /tmp/portable && tar -xzf "$TGZ" -C /tmp/portable && "$T/install.sh" ;;
  esac
}
reinstall_pkg() {
  case "$KIND" in
    deb|apt) dpkg -i "$DEB" ;;
    rpm) dnf reinstall -y --disablerepo='*' "$RPM" ;;
    arch) pacman -U --noconfirm "$ZST" ;;
    tgz) "$T/install.sh" ;;
  esac
}
remove_pkg() {
  case "$KIND" in
    deb|apt) dpkg --purge confluo ;;
    rpm) dnf remove -y --disablerepo='*' confluo ;;
    arch) pacman -R --noconfirm confluo ;;
    tgz) "$T/uninstall.sh" ;;
  esac
}
verify_pkg() {
  case "$KIND" in
    deb|apt) out="$(dpkg --verify confluo 2>&1)"; echo "$out"; [ -z "$out" ] ;;
    rpm) rpm -V confluo ;;
    arch) pacman -Qkk confluo && pacman -Qkk confluo 2>&1 | grep -q ' 0 altered files' ;;
    tgz) diff -r "$T/opt/confluo" /opt/confluo ;;
  esac
}
# Igual que el servicio systemd: usuario confluo, umask 077, entorno limpio, Environment= y EnvironmentFile=.
start_service() {
  local envf; envf="$(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' /etc/confluo/confluo.env | tr '\n' ' ')"
  # shellcheck disable=SC2086
  ( cd /var/lib/confluo && umask 0077 && exec env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/var/lib/confluo \
      USER=confluo LOGNAME=confluo LANG=C.UTF-8 \
      NODE_ENV=production DATA_DIR=/var/lib/confluo WEB_DIST=/opt/confluo/web PORT=8080 HOST=0.0.0.0 $envf \
      "$NODE" /t/asuser.mjs confluo /opt/confluo/runtime/bin/node --disable-warning=ExperimentalWarning /opt/confluo/server/index.js
  ) >> /tmp/service.log 2>&1 &
}
stop_user_procs() {
  local u="$1" p
  for p in /proc/[0-9]*; do [ "$(stat -c %U "$p" 2>/dev/null)" = "$u" ] && kill "${p#/proc/}" 2>/dev/null; done
  for _ in $(seq 1 40); do
    local left=0
    for p in /proc/[0-9]*; do [ "$(stat -c %U "$p" 2>/dev/null)" = "$u" ] && left=1; done
    [ "$left" = 0 ] && return 0
    sleep 0.25
  done
  return 1
}
client() { "$NODE" /t/client.mjs "$@" > /tmp/client.out 2>&1; client_result; }
# El mismo cliente, pero como el usuario «prueba» (el del modo escritorio).
client_prueba() { "${AS_USER[@]}" "$NODE" /t/client.mjs "$@" > /tmp/client.out 2>&1; client_result; }
client_result() {
  cat /tmp/client.out
  PASS=$((PASS + $(grep -c '^PASS' /tmp/client.out))); FAIL=$((FAIL + $(grep -c '^FAIL' /tmp/client.out)))
  grep -q '^\(PASS\|FAIL\)' /tmp/client.out || ko "cliente de prueba: $(tail -n 5 /tmp/client.out | tr '\n' ' ')"
}

# 1. Instalación y archivos
check "se instala con el gestor de paquetes" install_pkg
grep -v '^\s*$' /tmp/check.out | grep -i 'confluo instalado\|ábrelo\|servicio' | sed 's/^/      | /'
check "integridad de los archivos instalados" verify_pkg
FIRST="$(confluo version 2>&1)"
echo "      | $FIRST"
check "confluo version (Confluo, Node.js y rclone incluidos)" \
  sh -c 'echo "$1" | grep -Eqx "Confluo $2 \(Node v[0-9]+\.[0-9]+\.[0-9]+, rclone v[0-9]+\.[0-9]+\.[0-9]+\)"' _ "$FIRST" "$V"
check "confluo version, 300 veces seguidas (sin cortes)" \
  sh -c 'for i in $(seq 1 300); do [ "$(confluo version)" = "$1" ] || { echo "vuelta $i"; exit 1; }; done' _ "$FIRST"
check "usuario del sistema confluo (sin shell, casa en /var/lib/confluo)" \
  sh -c 'getent passwd confluo | cut -d: -f6,7 | grep -Eq "^/var/lib/confluo:/usr/s?bin/nologin$"'
check "/var/lib/confluo: 700, del usuario confluo" test "$(stat -c %a:%U:%G /var/lib/confluo)" = 700:confluo:confluo
check "/etc/confluo: 700 root" test "$(stat -c %a:%U /etc/confluo)" = 700:root
check "/etc/confluo/confluo.env: 600 root" test "$(stat -c %a:%U /etc/confluo/confluo.env)" = 600:root
FILES="/usr/bin/confluo /opt/confluo/runtime/bin/node /opt/confluo/runtime/bin/rclone /opt/confluo/server/index.js
  /opt/confluo/server/cli/set-role.js /opt/confluo/web/index.html /usr/lib/systemd/system/confluo.service
  /usr/lib/sysusers.d/confluo.conf /usr/lib/tmpfiles.d/confluo.conf /usr/share/applications/confluo.desktop
  /usr/share/icons/hicolor/scalable/apps/confluo.svg"
# install.sh solo añade los perfiles de cortafuegos que el sistema usa; los paquetes los traen siempre.
[ "$KIND" = tgz ] || FILES="$FILES /usr/lib/firewalld/services/confluo.xml"
case "$KIND" in
  deb|apt) FILES="$FILES /etc/ufw/applications.d/confluo /usr/share/doc/confluo/copyright /usr/share/doc/confluo/changelog.Debian.gz /usr/share/man/man1/confluo.1.gz" ;;
  rpm) FILES="$FILES /usr/share/licenses/confluo/LICENSE /usr/share/licenses/confluo/LICENSE.rclone" ;;
  arch) FILES="$FILES /etc/ufw/applications.d/confluo /usr/share/licenses/confluo/LICENSE /usr/share/licenses/confluo/LICENSE.rclone /usr/share/man/man1/confluo.1.gz" ;;
  tgz) FILES="$FILES /usr/share/man/man1/confluo.1 /opt/confluo/LICENSE /opt/confluo/runtime/LICENSE.rclone" ;;
esac
missing=""; n=0; for f in $FILES; do n=$((n + 1)); [ -e "$f" ] || missing="$missing $f"; done
check "están los $n archivos clave (programa, servicio, menú, icono, cortafuegos, manual, licencias)" test -z "$missing"
[ -n "$missing" ] && echo "      | faltan:$missing"
# La imagen de Fedora para contenedores no instala documentación (tsflags=nodocs): se mira la lista del paquete.
[ "$KIND" = rpm ] && check "página de manual en el paquete" sh -c 'rpm -qld confluo | grep -qx /usr/share/man/man1/confluo.1.gz'
check "rclone incluido: funciona" sh -c 'v="$(/opt/confluo/runtime/bin/rclone version)" && echo "${v%%
*}" | grep -Eqx "rclone v[0-9]+\.[0-9]+\.[0-9]+"'
if command -v systemd-analyze > /dev/null; then
  check "systemd-analyze verify confluo.service" systemd-analyze verify /usr/lib/systemd/system/confluo.service
  sed 's/^/      | /' /tmp/check.out
fi

# 2. El servicio del sistema, como lo arranca systemd
start_service
for _ in $(seq 1 120); do grep -q '^\[setup\]' /tmp/service.log && break; sleep 0.25; done
check "anuncia el código de configuración en el registro" grep -q '^\[setup\]   · Desde otro equipo te pedirá este código' /tmp/service.log
check "código de configuración privado (600, del usuario confluo)" test "$(stat -c %a:%U /var/lib/confluo/.setup-code)" = 600:confluo
check "el servicio escucha en toda la red (0.0.0.0:8080)" grep -q ' 00000000:1F90 00000000:0000 0A ' /proc/net/tcp
check "el servicio corre como el usuario confluo (no como root)" sh -c 'found=0; for p in /proc/[0-9]*; do tr "\0" " " < $p/cmdline 2>/dev/null | grep -q "^/opt/confluo/runtime/bin/node --disable-warning=ExperimentalWarning /opt/confluo/server/index.js" || continue; found=1; [ "$(stat -c %U $p)" = confluo ] || exit 1; done; [ $found = 1 ]'
client fresh http://127.0.0.1:8080
check "datos del servicio privados (base de datos y claves 600, del usuario confluo)" \
  sh -c 'for f in confluo.db .encryption_key .session_secret; do [ "$(stat -c %a:%U /var/lib/confluo/$f)" = 600:confluo ] || { ls -la /var/lib/confluo; exit 1; }; done'
check "el archivo se guarda cifrado en el volumen (sin texto legible)" \
  sh -c '! grep -rq "contenido secreto" /var/lib/confluo/volumes && [ -n "$(find /var/lib/confluo/volumes -type f | head -1)" ]'
check "el servicio se detiene limpio" stop_user_procs confluo

# 3. Modo escritorio para una persona normal: solo este equipo, sin usuario ni contraseña
useradd -m prueba > /dev/null 2>&1
AS_USER=(env -i HOME=/home/prueba USER=prueba LOGNAME=prueba PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 "$NODE" /t/asuser.mjs prueba)
check "modo escritorio: confluo start" "${AS_USER[@]}" confluo start
client quick http://127.0.0.1:8484
check "modo escritorio: clave de apertura privada (600, solo de prueba)" test "$(stat -c %a:%U /home/prueba/.local/share/confluo/.local-key)" = 600:prueba
check "modo escritorio: «confluo» abre la dirección con la clave de un solo uso" sh -c '"$@" confluo open > /tmp/open.out 2>&1 && grep -q "http://localhost:8484/#clave=" /tmp/open.out' _ "${AS_USER[@]}"
OPEN_URL="$(grep -o 'http://localhost:8484/#clave=[A-Za-z0-9_-]*' /tmp/open.out | head -n 1)"
client local-otro "$OPEN_URL"
client_prueba local "$OPEN_URL"
check "modo escritorio: confluo status" sh -c '"$@" confluo status | grep -q "^En marcha"' _ "${AS_USER[@]}"
check "modo escritorio: datos en ~/.local/share/confluo (700)" test "$(stat -c %a:%U /home/prueba/.local/share/confluo)" = 700:prueba
check "modo escritorio: solo escucha en este equipo (127.0.0.1:8484)" grep -q ' 0100007F:2124 00000000:0000 0A ' /proc/net/tcp
check "modo escritorio: registro en ~/.local/state/confluo" grep -q 'Confluo listening on http://127.0.0.1:8484' /home/prueba/.local/state/confluo/confluo.log
check "modo escritorio: confluo stop" "${AS_USER[@]}" confluo stop
check "modo escritorio: sin procesos sueltos" stop_user_procs prueba

# 4. Reinstalar (como una actualización): conserva datos y cuentas
check "reinstala / actualiza" reinstall_pkg
check "la base de datos sigue ahí" test -s /var/lib/confluo/confluo.db
start_service
client existing http://127.0.0.1:8080
check "el servicio se detiene limpio otra vez" stop_user_procs confluo

# 5. Desinstalar: se va el programa, se quedan los datos
check "se desinstala" remove_pkg
check "ya no está el programa" sh -c '! [ -e /opt/confluo ] && ! [ -e /usr/bin/confluo ] && ! [ -e /usr/lib/systemd/system/confluo.service ]'
check "los datos se conservan tras desinstalar" sh -c 'test -s /var/lib/confluo/confluo.db && test -s /var/lib/confluo/.encryption_key'

echo "=== RESULTADO $PRETTY_NAME ($KIND): $PASS correctas, $FAIL fallidas"
[ "$FAIL" = 0 ]
