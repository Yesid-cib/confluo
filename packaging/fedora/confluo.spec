# Paquete RPM de Confluo. Se construye con packaging/build.sh, que prepara el árbol
# precompilado (servidor empaquetado + web + Node.js + rclone) en Source0.
%global debug_package %{nil}
%global __os_install_post %{nil}
%global _build_id_links none
# Licencias en /usr/share/licenses/confluo, como en Fedora, aunque se construya en otra distribución.
%global _docdir_fmt %{name}
%global __requires_exclude_from ^/opt/confluo/.*$
%global __provides_exclude_from ^/opt/confluo/.*$

Name:           confluo
Version:        %{confluo_version}
Release:        1%{?dist}
Summary:        Une varias cuentas de almacenamiento en un solo drive autoalojado
License:        Apache-2.0
URL:            https://github.com/Yesid-cib/confluo
Source0:        confluo-%{version}-linux-%{confluo_arch}.tar.gz
ExclusiveArch:  %{rpm_arch}
AutoReqProv:    no

# Lo que necesitan el Node.js y el rclone incluidos (rclone es estático).
Requires:       glibc >= 2.28
Requires:       libstdc++
Requires:       libgcc
Requires:       bash
Requires(pre):  shadow-utils
Recommends:     xdg-utils
Recommends:     curl
Suggests:       libnotify

%description
Confluo une Google Drive, S3, WebDAV y discos locales en un solo drive con
interfaz web: orden alfabético, etiqueta de cuenta y fecha en cada archivo,
cifrado AES-256-GCM de los archivos, verificación en dos pasos y enlaces
compartidos con contraseña.

Se puede usar como aplicación de escritorio (comando "confluo" o el menú de
aplicaciones) o como servicio del sistema (systemctl enable --now confluo).
Incluye su propio Node.js y rclone (para Google Drive sin Google Cloud), así
que no necesita dependencias extra.

%prep
%setup -q -n confluo-%{version}

%build
# Nada que compilar: el árbol viene precompilado.

%install
mkdir -p %{buildroot}/opt/confluo
cp -a opt/confluo/. %{buildroot}/opt/confluo/
mkdir -p %{buildroot}%{_bindir}
ln -s ../../opt/confluo/bin/confluo %{buildroot}%{_bindir}/confluo
install -Dm0644 packaging/confluo.service  %{buildroot}/usr/lib/systemd/system/confluo.service
install -Dm0644 packaging/confluo.sysusers %{buildroot}/usr/lib/sysusers.d/confluo.conf
install -Dm0644 packaging/confluo.tmpfiles %{buildroot}/usr/lib/tmpfiles.d/confluo.conf
install -Dm0600 packaging/confluo.env      %{buildroot}%{_sysconfdir}/confluo/confluo.env
install -Dm0644 packaging/confluo.desktop  %{buildroot}%{_datadir}/applications/confluo.desktop
install -Dm0644 packaging/confluo.svg      %{buildroot}%{_datadir}/icons/hicolor/scalable/apps/confluo.svg
install -Dm0644 packaging/firewalld-confluo.xml %{buildroot}%{_prefix}/lib/firewalld/services/confluo.xml
install -Dm0644 packaging/confluo.1        %{buildroot}%{_mandir}/man1/confluo.1
gzip -9n %{buildroot}%{_mandir}/man1/confluo.1
install -dm0700 %{buildroot}/var/lib/confluo

%pre
# El usuario del servicio, tal como lo describe sysusers.d (o con useradd si no hay systemd).
if ! getent passwd confluo >/dev/null && command -v systemd-sysusers >/dev/null 2>&1; then
  echo 'u confluo - "Confluo" /var/lib/confluo /usr/sbin/nologin' | systemd-sysusers - >/dev/null 2>&1 || :
fi
getent group confluo >/dev/null || groupadd -r confluo
getent passwd confluo >/dev/null || useradd -r -g confluo -d /var/lib/confluo -s /usr/sbin/nologin -c "Confluo" confluo
exit 0

%post
if [ -d /run/systemd/system ]; then systemctl daemon-reload >/dev/null 2>&1 || :; fi
touch --no-create %{_datadir}/icons/hicolor >/dev/null 2>&1 || :
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -q %{_datadir}/icons/hicolor >/dev/null 2>&1 || :
command -v update-desktop-database >/dev/null && update-desktop-database -q %{_datadir}/applications >/dev/null 2>&1 || :
if [ $1 -eq 1 ]; then
  echo "Confluo instalado. Ábrelo desde el menú de aplicaciones o con: confluo"
  echo "Como servicio para toda la red: sudo systemctl enable --now confluo"
fi
exit 0

%preun
if [ $1 -eq 0 ] && [ -d /run/systemd/system ]; then
  systemctl --no-reload disable --now confluo.service >/dev/null 2>&1 || :
fi
exit 0

%postun
if [ -d /run/systemd/system ]; then
  systemctl daemon-reload >/dev/null 2>&1 || :
  if [ $1 -ge 1 ]; then systemctl try-restart confluo.service >/dev/null 2>&1 || :; fi
fi
command -v update-desktop-database >/dev/null && update-desktop-database -q %{_datadir}/applications >/dev/null 2>&1 || :
exit 0

%files
%license opt/confluo/LICENSE opt/confluo/runtime/LICENSE.node opt/confluo/runtime/LICENSE.rclone
/opt/confluo
%{_bindir}/confluo
/usr/lib/systemd/system/confluo.service
/usr/lib/sysusers.d/confluo.conf
/usr/lib/tmpfiles.d/confluo.conf
%dir %attr(0700,root,root) %{_sysconfdir}/confluo
%config(noreplace) %attr(0600,root,root) %{_sysconfdir}/confluo/confluo.env
%{_datadir}/applications/confluo.desktop
%{_datadir}/icons/hicolor/scalable/apps/confluo.svg
%{_prefix}/lib/firewalld/services/confluo.xml
%{_mandir}/man1/confluo.1.gz
%dir %attr(0700,confluo,confluo) /var/lib/confluo

%changelog
* Sat Dec 12 2026 Yesid-cib <365786532+Yesid-cib@users.noreply.github.com> - 1.3.0-1
- Se abre sin usuario ni contraseña en este equipo: el lanzador entrega al navegador una clave de
  un solo uso que solo tu usuario puede leer, y Confluo comprueba que la conexión viene de tu
  usuario del sistema, sin proxies ni otros equipos.
- En el modo escritorio, Google Drive es solo una conexión de almacenamiento (Almacenamiento →
  Google Drive): no sirve para entrar, y Google pide permiso solo al conectar.
- El modo servidor para la red (confluo.service o HOST=0.0.0.0) sigue pidiendo cuentas.
- rclone se compila siempre con Go 1.26.0, así que su binario sale idéntico en cualquier equipo; el
  .rpm ya no guarda el nombre del equipo que lo construye.
- Al publicar una versión en GitHub, los paquetes se construyen, se prueban y se adjuntan solos.

* Sat Dec 12 2026 Yesid-cib <365786532+Yesid-cib@users.noreply.github.com> - 1.2.1-1
- Seguridad (ronda 5): solo responde a sus propios nombres (protección contra DNS rebinding).
- El primer administrador necesita un código de configuración si se crea desde otro equipo.
- Las acciones delicadas piden confirmar la identidad si la sesión tiene más de 15 minutos.
- Procesos de rclone limitados y repartidos de forma justa; cerrar una descarga a medias ya no deja
  procesos colgados. Lector WebDAV lineal y límites de intentos por red IPv6 y por cuenta.
- Hash de contraseñas más costoso (scrypt p=5); los antiguos se actualizan al entrar.
- TRUST_PROXY: vacío ya no impide arrancar, "1" son saltos y un valor erróneo se explica.
- Enlaces con contraseña: tras un intento fallido, la contraseña correcta ya abre el archivo.
- Actividad: las confirmaciones de identidad, la verificación en dos pasos y la administración
  se muestran con texto legible.
- Incluye rclone 1.76.1 (compilado desde su código verificado): Google Drive funciona igual en
  Fedora, Ubuntu, Debian y Arch, sin depender del rclone de cada distribución.
- Nuevos paquetes para Ubuntu/Debian (.deb) y Arch Linux; perfil de ufw además del de firewalld
  y página de manual (man confluo).

* Mon Dec 07 2026 Yesid-cib <365786532+Yesid-cib@users.noreply.github.com> - 1.2.0-1
- Google Drive sin proyecto de Google Cloud (a través de rclone), hasta 4 cuentas de Google.
- "Pasar desde Google Drive": copia o mueve archivos y carpetas a Confluo.
- Los proveedores solo ven nombres aleatorios de los archivos cifrados.
- Aspecto nuevo más minimalista, con efectos en los botones y un modo oscuro revisado.

* Sun Dec 06 2026 Yesid-cib <365786532+Yesid-cib@users.noreply.github.com> - 1.1.0-1
- Primer paquete para Fedora: aplicación de escritorio y servicio systemd.
