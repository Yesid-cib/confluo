<p align="center"><img src="web/public/favicon.svg" width="72" alt="" /></p>
<h1 align="center">Confluo</h1>
<p align="center"><b>Todo tu almacenamiento gratuito, en una sola unidad.</b><br/>
Une cuentas de Google Drive, buckets S3, servidores WebDAV y discos locales en un gestor de archivos autoalojado. Confluo decide en qué cuenta guardar cada archivo.</p>

---

Confluo es una reimplementación **desde cero** de la idea de [9Drive](https://github.com/zenhosta/9drive) (Apache-2.0): agregar varias cuentas de almacenamiento y usarlas como una sola. No reutiliza código del proyecto original; se diseñó a partir de su comportamiento público (README, API y pantallas) con otra arquitectura y bastantes funciones nuevas.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/02-drive-menu.png" alt="Mi unidad con menú contextual" /><br/><sub><b>Mi unidad</b>: menú contextual, selección múltiple, arrastrar y soltar.</sub></td>
<td width="50%"><img src="docs/screenshots/07-storage.png" alt="Almacenamiento" /><br/><sub><b>Almacenamiento</b>: cuota combinada, cuentas y política de subida.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/04-share.png" alt="Compartir" /><br/><sub><b>Compartir</b>: enlaces con contraseña, caducidad y límite de descargas; invitaciones.</sub></td>
<td><img src="docs/screenshots/13-public.png" alt="Enlace público" /><br/><sub><b>Enlace público</b> con visor integrado (y modo <code>embed</code>).</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/12-dark-en.png" alt="Modo oscuro en inglés" /><br/><sub>Modo oscuro e interfaz en <b>español / inglés</b>.</sub></td>
<td><img src="docs/screenshots/03-grid.png" alt="Cuadrícula" /><br/><sub>Vista de cuadrícula con miniaturas.</sub></td>
</tr>
</table>

## Qué hace

**Almacenamiento**
- Proveedores: **Google Drive** (sin proyecto de Google Cloud, o con tu propia app de Google), **S3** compatible (AWS, R2, B2, MinIO, Wasabi…), **WebDAV** (Nextcloud, ownCloud, NAS…) y **disco local**.
- **Hasta 4 cuentas de Google** por usuario: los 15 GB gratuitos de cada una se suman en un solo **almacenamiento compartido** (4 × 15 GB = 60 GB) y Confluo reparte los archivos entre ellas.
- **Pasar desde Google Drive**: explora tu Drive (también «Compartido conmigo»), elige archivos o carpetas completas y tráelos a Confluo, copiándolos o moviéndolos (los originales van a la papelera de Google). Los documentos de Google se convierten a Word, Excel o PowerPoint.
- Cuota combinada, uso por cuenta y desglose por tipo de archivo.
- Enrutamiento de subidas: *más espacio libre*, *equilibrado* (mismo % de uso), *rotación*, *prioridad* y *llenar en orden*.
- **Reglas por tipo** (p. ej. vídeos → S3, fotos → Drive) y **reserva de seguridad** (% que nunca se llena).
- **Mover un archivo entre cuentas** en streaming, y **vaciar una cuenta** completa hacia las demás antes de desconectarla.
- **Importar** archivos que se añadieron directamente en el proveedor (carpeta `Confluo` / prefijo `confluo`).
- Cuentas en **solo lectura** (siguen sirviendo archivos pero no reciben subidas nuevas).

**Archivos**
- Subidas en streaming (nada se escribe en el disco del servidor salvo en volúmenes locales), 3 en paralelo, con progreso, velocidad, cancelación y reintento. Subida de **carpetas completas** conservando la estructura.
- Carpetas virtuales anidadas con color y emoji, mover arrastrando, destacados, recientes, papelera con restauración en cascada.
- **Orden alfabético** por defecto (A→Z / Z→A, recordado entre visitas) con separadores por letra, la Ñ aparte, tildes bien ordenadas e **índice A–Z** para saltar a una letra.
- En el extremo derecho de cada archivo, una **etiqueta con la cuenta donde se guardó y la hora** ("Hoy 14:47"); cada cuenta tiene su color y al pasar el ratón se ve la fecha completa.
- Búsqueda por nombre, descripción y **etiquetas**, con filtros de tipo, cuenta, tamaño y fecha.
- Vista previa de imágenes, vídeo (con *Range*), audio, PDF, texto y código; navegación con flechas.
- Descarga de varias selecciones o carpetas como **ZIP** generado al vuelo.
- **Detección de duplicados** por SHA-256 calculado durante la subida.

**Compartir**
- Enlaces públicos de archivos **y carpetas** con **contraseña**, **fecha de caducidad**, **límite de descargas**, modo *solo ver*, contador de visitas y código `iframe`.
- Invitaciones a otros usuarios como **lector** o **editor** (los editores pueden subir y renombrar dentro de la carpeta; los archivos ocupan el espacio del propietario).

**Para desarrolladores**
- API REST `/api/v1` con claves (`cfl_…`) con **permisos** (`files:read`, `files:write`, `storage:read`), caducidad opcional, último uso y revocación. Ejemplos en cURL, JavaScript y Python dentro de la app.

**Sin inicio de sesión en tu equipo**
- En el modo escritorio Confluo se abre directamente desde el menú de aplicaciones, **sin usuario ni contraseña**. Solo tú, con tu usuario de este equipo, puedes entrar: ni otras personas del mismo equipo ni otros dispositivos de la red.
- **Google Drive es solo una conexión** para guardar y pasar archivos, no una forma de entrar: Google pide permiso únicamente al conectarlo en *Almacenamiento*.

**Cuentas y administración** (solo si abres Confluo a otros equipos de tu red)
- Registro con email/contraseña o con Google; la primera cuenta es administradora y el administrador aprueba las nuevas.
- Gestión de **sesiones activas**, cambio de contraseña (cierra las demás sesiones), gestión de **usuarios y roles**, credenciales de Google desde la interfaz y **copia de seguridad** de la base de datos.
- Registro de actividad legible con filtros.

**Interfaz**
- Diseño minimalista: superficies neutras, un solo color de acento y botones principales en negro (en blanco con el modo oscuro).
- Efectos en los botones: al pasar el ratón suben un poco y ganan sombra, un brillo recorre los principales y al pulsarlos se hunden con una onda que sale del punto del clic. Si el sistema tiene activado «reducir movimiento», se desactivan.
- Modo claro y oscuro (sigue al del sistema), español e inglés, y diseño adaptado al móvil.

## Diferencias con 9Drive

| | 9Drive | Confluo |
|---|---|---|
| Arquitectura | Backend + frontend separados, MySQL, Prisma | **Un solo proceso** Node 22, **SQLite integrado** (`node:sqlite`), sin base de datos externa |
| Proveedores | Google Drive, S3 | Google Drive, S3, **WebDAV**, **disco local** |
| Enrutamiento | 3 modos | 5 modos + **reglas por tipo** + **reserva %** |
| Mover entre cuentas / vaciar cuenta | — | ✓ |
| Destacados | (deshabilitado) | ✓ |
| Etiquetas, descripción, duplicados | — | ✓ |
| Enlaces con contraseña / caducidad / límite | — | ✓ |
| Compartir carpetas por enlace público | — | ✓ (navegable + ZIP) |
| Subir carpetas completas | — | ✓ |
| Autenticación | JWT + refresh en el cliente | Cookie de sesión `httpOnly` + cabecera anti-CSRF |
| Idiomas | inglés | **español e inglés** |
| Dependencias del servidor | 14 | 5 (`express`, `busboy`, `archiver`, SDK S3) |

## Puesta en marcha

### Linux: paquetes listos para instalar (Fedora, Ubuntu, Debian y Arch)

Descarga el paquete de tu distribución en la página de la última versión: **[Confluo en GitHub Releases](https://github.com/Yesid-cib/confluo/releases/latest)**. Cada paquete trae su propio **Node.js 22** y **rclone 1.76** (para Google Drive sin Google Cloud): no hay que instalar nada más y no falta ninguna función. Es el mismo Confluo en todas las distribuciones.

| Distribución | Archivo | Instalar |
|---|---|---|
| **Fedora** | `confluo-1.3.0-1.x86_64.rpm` | `sudo dnf install ./confluo-1.3.0-1.x86_64.rpm` |
| **Ubuntu** y **Debian** (también Linux Mint, Pop!_OS…) | `confluo_1.3.0-1_amd64.deb` | `sudo apt install ./confluo_1.3.0-1_amd64.deb` |
| **Arch Linux** (también Manjaro, EndeavourOS…) | `confluo-1.3.0-1-x86_64.pkg.tar.zst` | `sudo pacman -U confluo-1.3.0-1-x86_64.pkg.tar.zst` |
| Cualquier otra con systemd | `confluo-1.3.0-linux-x64.tar.gz` | `tar -xzf confluo-1.3.0-linux-x64.tar.gz && sudo ./confluo-1.3.0/install.sh` |

Después, ábrelo desde el menú de aplicaciones («Confluo») o escribe `confluo`. Se abre directamente, sin crear cuentas ni iniciar sesión. Para usar tus cuentas de Google, ve a **Almacenamiento → Google Drive**.

- **Comprobar la descarga**: descarga también `SHA256SUMS` en la misma carpeta y ejecuta `sha256sum -c SHA256SUMS --ignore-missing` (debe decir `OK`). Los paquetes no llevan firma OpenPGP, así que en Fedora `dnf` avisa con «skipped OpenPGP checks»: es lo esperado en un paquete descargado.
- **Probado** instalándolo en sistemas limpios de Fedora 43 y 45, Ubuntu 22.04, 24.04 y 26.04, Debian 12 y 13 y Arch Linux: instalación, servicio del sistema, abrir sin usuario ni contraseña (y que otro usuario del mismo equipo no pueda), subida y descarga cifradas, conectar Google Drive con el rclone incluido, reinstalación y desinstalación. En Arch también puedes construirlo tú: descarga `PKGBUILD` y `confluo.install` en una carpeta y ejecuta `makepkg -si`.
- **Modo escritorio** (por usuario): `confluo` arranca Confluo en segundo plano y lo abre en el navegador en http://localhost:8484, **sin usuario ni contraseña**. Solo se puede entrar desde tu equipo y con tu usuario: el lanzador le pasa al navegador una clave de un solo uso que solo tu usuario puede leer. Datos en `~/.local/share/confluo`, ajustes en `~/.config/confluo/confluo.env`. Otras órdenes: `confluo stop | restart | status | logs | serve | set-role | version`, y todas explicadas en `man confluo`.
- **Modo servidor** (para toda la red): `sudo systemctl enable --now confluo` → http://IP-del-equipo:8080. Como otros equipos pueden llegar a él, pide **cuentas con contraseña**. Corre como el usuario de sistema `confluo`, con systemd endurecido (solo puede escribir en `/var/lib/confluo`). Ajustes en `/etc/confluo/confluo.env`. Abre el puerto en el cortafuegos: en Fedora `sudo firewall-cmd --permanent --add-service=confluo && sudo firewall-cmd --reload`; en Ubuntu `sudo ufw allow Confluo`. Para dar el rol de administrador: `sudo confluo set-role correo@ejemplo.com admin --system`. Si creas la primera cuenta desde otro equipo, te pedirá el código de configuración: `sudo journalctl -u confluo | grep setup` (o `sudo cat /var/lib/confluo/.setup-code`).
- **Copia de seguridad**: guarda la carpeta de datos completa, sobre todo `.encryption_key`. Sin esa clave no se pueden leer los archivos cifrados.
- **Actualizar**: instala el paquete de la versión nueva igual que el primero. Se conservan los datos y los ajustes, y si el servicio estaba en marcha se reinicia con la versión nueva.
- **Desinstalar**: `sudo dnf remove confluo`, `sudo apt remove confluo`, `sudo pacman -R confluo` o `sudo ./confluo-1.3.0/uninstall.sh`. Tus datos se conservan siempre.

Construir los paquetes uno mismo. Hace falta Node.js 22.5+, npm y curl; `rpm-build` para el `.rpm` y `dpkg` para el `.deb`. Si tienes Go (1.21 o más reciente), rclone se compila desde su código, siempre con Go 1.26.0, que se descarga solo si hace falta, y cada módulo se verifica con sum.golang.org; sin Go, se descarga el binario oficial de rclone.org y se comprueba su SHA-256.

```bash
npm install
packaging/build.sh                    # en dist/: .tar.gz, .rpm, .deb, PKGBUILD y SHA256SUMS
packaging/build.sh arm64              # para Raspberry Pi y otros equipos ARM de 64 bits
packaging/arch/build-in-container.sh  # el paquete de Arch, con podman o docker (en Arch basta makepkg)
packaging/test/run.sh                 # los instala y prueba en Fedora, Ubuntu, Debian y Arch (contenedores)
```

La construcción es reproducible: el mismo código da exactamente los mismos archivos, byte a byte. En cada versión, GitHub Actions lo reconstruye todo desde cero en sus equipos y comprueba que el `.tar.gz` coincide con la suma del `PKGBUILD` del repositorio.

**Publicar una versión.** Sube la versión nueva a `main` (con su entrada en el `%changelog` de `packaging/fedora/confluo.spec`) y crea una versión en GitHub: *Releases → Draft a new release*, etiqueta `vX.Y.Z` sobre `main`, y *Publish release*. El workflow [`release.yml`](.github/workflows/release.yml) construye los paquetes, los prueba en las 8 distribuciones, pasa lintian, los adjunta a la versión con `SHA256SUMS` y una atestación de procedencia de GitHub, y completa las notas: lo que escribas al publicar se conserva arriba. Tarda unos 10 minutos. Cada cambio en `packaging/` que llega a `main` hace la misma prueba sin publicar nada.

### Docker

```bash
cp .env.example .env          # opcional: ajusta PUBLIC_URL y los secretos
docker compose up -d --build
```

Abre http://localhost:8080 y crea la primera cuenta (será administradora). Como Docker no deja ver que la conexión viene del propio equipo, te pedirá el **código de configuración**: búscalo con `docker compose logs confluo | grep setup`. Los datos viven en el volumen `confluo-data`.

### Node.js (22.5 o superior)

```bash
npm install
npm run build
npm start                     # http://localhost:8080
```

Desarrollo con recarga en caliente (API en :8080, Vite en :5173 con proxy a la API):

```bash
npm run dev
```

### Linux, macOS y Windows

Confluo funciona igual en los tres sistemas: solo necesita **Node.js 22.5 o superior** (o Docker). Se usa desde el navegador. En Linux es más cómodo usar los paquetes de arriba, que ya lo traen todo.

| Sistema | Instalar Node.js 22 | Notas |
|---|---|---|
| **Fedora** (41 o superior) | `sudo dnf install nodejs` | Con Docker o Podman: `podman compose up -d --build`. Si montas carpetas propias, añade `:Z` (SELinux). Para abrirlo a otros equipos: `sudo firewall-cmd --add-port=8080/tcp --permanent && sudo firewall-cmd --reload`. |
| **Ubuntu / Debian** | `curl -fsSL https://deb.nodesource.com/setup_22.x \| sudo -E bash - && sudo apt install -y nodejs` | — |
| **macOS** | `brew install node@22` (o el instalador de nodejs.org) | Docker Desktop también sirve. |
| **Windows 10/11** | `winget install OpenJS.NodeJS.LTS` (o el instalador de nodejs.org) | Usa PowerShell. Para copiar el ejemplo: `copy .env.example .env`. Guarda `DATA_DIR` dentro de tu carpeta de usuario: Windows protege esos archivos con sus propios permisos (ACL). |

Después, en cualquiera de ellos:

```bash
npm install
npm run build
npm start          # abre http://localhost:8080
```

Las pruebas automáticas (`.github/workflows/ci.yml`) se ejecutan en Linux, macOS y Windows en cada cambio que se sube a GitHub.

### Primeros pasos
1. Con los paquetes de Linux, ábrelo desde el menú de aplicaciones o con `confluo`: entra directamente, sin cuentas. Con Docker, con `npm start` o con el modo servidor, crea la primera cuenta, que será la del administrador. Desde el propio equipo (`localhost`) basta con registrarse. Desde otro equipo de la red, Confluo pide el **código de configuración** que muestra el servidor al arrancar (`[setup] … XXXX-XXXX-XXXX-XXXX`, también en `DATA_DIR/.setup-code`). Así nadie de la red puede adelantarse y quedarse con tu servidor.
2. **Almacenamiento** → añade un *Disco local*, un bucket *S3*, un servidor *WebDAV* o conecta *Google Drive*.
3. Elige cómo repartir las subidas en **¿Dónde se guarda cada archivo?**
4. Sube archivos (botón, arrastrar o carpeta completa) y compártelos con clic derecho → **Compartir**.

### Google Drive sin Google Cloud (recomendado si el equipo es el servidor)

No hace falta crear nada en Google Cloud. Confluo usa **[rclone](https://rclone.org)**, un programa libre que ya tiene su propio acceso aprobado por Google. Los paquetes de Linux ya lo traen (rclone 1.76.1). Si usas Confluo con Node.js (en Linux, macOS o Windows), instala rclone 1.60 o superior en ese equipo: `sudo dnf install rclone`, `sudo apt install rclone` (el de Ubuntu 22.04 es demasiado antiguo: usa el instalador de https://rclone.org/install/), `sudo pacman -S rclone`, `brew install rclone` o `winget install Rclone.Rclone`.

1. Abre Confluo **en el mismo equipo** donde corre (con los paquetes de Linux: `confluo` o el menú de aplicaciones).
2. Ve a **Almacenamiento** y pulsa el botón **Google Drive**. Se abre la página de Google: elige tu cuenta y da permiso para que Confluo use tu Drive. Es solo una conexión de almacenamiento: no inicias sesión en Confluo con Google.
3. Conecta así hasta 4 cuentas (se cambia con `MAX_GOOGLE_ACCOUNTS`): sus GB se suman.
4. Usa **Pasar desde Google Drive** para traer los archivos que ya tienes en esas cuentas.

En el modo servidor, para otros equipos de la red, también se puede entrar con **Continuar con Google**: crea tu usuario y conecta ese Drive.

Cómo se protege:
- Google responde a `127.0.0.1` del propio equipo, así que **solo se puede conectar Google desde ese equipo**. Nadie en la red puede iniciar una conexión ni engañarte para que la apruebes.
- Confluo habla con Google a través de rclone, siempre por **HTTPS**.
- El token de Google se guarda **cifrado** en la base de datos de Confluo y solo llega a rclone por variables de entorno: nunca en la línea de órdenes ni en archivos de configuración.
- Todo lo que llega a Google va **cifrado** con nombres aleatorios (`…-confluo.bin`): Google no ve ni el contenido ni los nombres de tus archivos.
- Recomendado: activa el **cifrado de disco** (LUKS: la opción de cifrar el disco al instalar Fedora, Ubuntu, Debian o Arch) para proteger también la base de datos y `ENCRYPTION_KEY` si te roban el equipo.

Límite: rclone comparte su acceso de Google con todos sus usuarios, y Google limita cuántas peticiones acepta. Si mueves miles de archivos puede ir más lento. Para un uso intensivo, o para conectar Google desde otros equipos, usa una app de Google propia (abajo).

### Google Drive con una app de Google propia (opcional)
1. En Google Cloud Console crea un proyecto, habilita **Google Drive API** y configura la pantalla de consentimiento (ámbitos `drive`, `userinfo.email`, `userinfo.profile`).
2. Crea un cliente OAuth de tipo **Aplicación web** con la URI de redirección `PUBLIC_URL/api/oauth/google/callback`.
3. Pega Client ID y Secret en **Ajustes → Google OAuth** (o usa `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`). Las credenciales se guardan cifradas (AES-256-GCM). Con una app propia, «Continuar con Google» funciona desde cualquier equipo.

## Configuración

| Variable | Por defecto | Descripción |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:PORT` | URL pública; se usa en redirecciones OAuth y enlaces. Su nombre se admite siempre. |
| `ALLOWED_HOSTS` | — | Otros nombres con los que se llega a Confluo, separados por comas (`nas.lan,*.casa.lan`). Siempre se admiten `localhost`, las IP y el nombre del equipo; cualquier otro nombre recibe 421 (protección contra DNS rebinding). |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Dónde escucha el servidor. |
| `DATA_DIR` | `./data` | Base de datos SQLite, volúmenes locales y secretos generados. |
| `SESSION_SECRET`, `ENCRYPTION_KEY` | generados | ≥ 32 caracteres. Si faltan se generan una vez y se guardan en `DATA_DIR`. |
| `LOCAL_MODE` | `0` (`1` en el modo escritorio de los paquetes) | `1`: sin inicio de sesión, solo desde este equipo y solo para el usuario del sistema que ejecuta Confluo (en Linux se comprueba al abrirlo). Solo vale con un `HOST` de loopback (`127.0.0.1`, `::1`, `localhost`); con otro, se ignora con un aviso y Confluo pide cuentas. |
| `REGISTRATION` | `approval` | `approval`: el administrador aprueba cada cuenta nueva · `open` · `closed`. La primera cuenta siempre puede crearse (desde otro equipo, con el código de configuración). |
| `ENCRYPT_FILES` | `true` | Cifra el contenido (AES-256-GCM) antes de enviarlo a cualquier proveedor. |
| `SESSION_DAYS` / `SESSION_MAX_DAYS` | `30` / `90` | Caducidad por inactividad y caducidad absoluta de las sesiones. |
| `MAX_UPLOAD_BYTES` | 10 GB | Tamaño máximo por archivo. |
| `LOCAL_ROOTS` | — | Directorios (separados por comas) que un admin puede usar como volúmenes locales. |
| `MAX_GOOGLE_ACCOUNTS` | `4` | Cuántas cuentas de Google puede enlazar cada usuario. |
| `RCLONE_BIN` | el incluido | Otro rclone que usar. Por defecto, el que traen los paquetes de Linux junto a su Node.js; sin paquete, `rclone` del `PATH`. |
| `RCLONE_MAX_TRANSFERS` / `RCLONE_MAX_OPS` | `6` / `4` | Procesos de rclone a la vez: descargas y subidas (cada sentido tiene las suyas) y otras operaciones. Cada persona usa como mucho la mitad y los visitantes de enlaces públicos un tercio entre todos. El resto espera en una cola limitada (200 peticiones, 90 s). |
| `GOOGLE_CLIENT_ID` / `_SECRET` / `_REDIRECT_URI` | — | App de Google propia (opcional); alternativa a configurarla desde la interfaz. |
| `SECURE_COOKIES` | auto | Cookies `Secure`; se activa solo si `PUBLIC_URL` empieza por `https://`. |
| `TRUST_PROXY` | `loopback` | Proxy inverso del que se acepta la IP real del cliente: su IP o red (`10.0.0.5`, `172.16.0.0/12`), o un número de saltos. El proxy debe enviar `X-Forwarded-For`. Nunca `true`: cualquiera podría falsear su IP. Un valor incorrecto detiene el arranque con un mensaje claro. |

Cambiar el rol de un usuario desde la terminal: `npm run user:role -w server -- correo@ejemplo.com admin`.

## Seguridad

- **Sin inicio de sesión, pero solo para ti:** en el modo escritorio no hay contraseñas. El lanzador entrega al navegador una clave de un solo uso (32 bytes aleatorios) que solo tu usuario puede leer (`.local-key`, permisos 600); se gasta al usarla y cambia en cada arranque, y los intentos fallidos se limitan por usuario del sistema. Confluo solo la acepta si la conexión viene del propio equipo, sin proxies, con un nombre de equipo válido y, en Linux, de tu mismo usuario del sistema: otro usuario del equipo no puede entrar aunque vea la dirección. Si Confluo se abre a la red (`HOST=0.0.0.0`), vuelve a pedir cuentas.
- **Cifrado de contenido:** cada archivo se cifra en el servidor con su propia clave (AES-256-GCM, en bloques de 64 KiB autenticados) antes de llegar a Google Drive, S3, WebDAV o al disco. Los proveedores solo ven datos ilegibles con **nombres aleatorios**, y cualquier manipulación se detecta. **Guarda `ENCRYPTION_KEY` fuera del servidor: sin ella no se pueden recuperar los archivos.**
- **Verificación en dos pasos** (TOTP: Google Authenticator, Authy…) con 10 códigos de recuperación de un solo uso.
- **Aprobación de cuentas nuevas** por el administrador; las cuentas se pueden desactivar al instante.
- **Código de configuración:** en un servidor recién instalado, la cuenta de administrador solo se puede crear desde el propio equipo o con el código que muestra el servidor al arrancar.
- **Solo responde a sus propios nombres** (localhost, IP, nombre del equipo, `PUBLIC_URL`, `ALLOWED_HOSTS`): una web maliciosa no puede apuntar su dominio a tu equipo y usar Confluo desde tu navegador (DNS rebinding).
- **«Confirma que eres tú»:** crear API keys, activar la verificación en dos pasos, enlazar otra cuenta de Google, poner contraseña a una cuenta de Google y las acciones de administración piden la contraseña (o un código) si la sesión tiene más de 15 minutos. Una sesión olvidada abierta no se puede convertir en acceso permanente.
- Contraseñas robustas obligatorias con hash scrypt según OWASP, límites contra fuerza bruta (también contra botnets y cambios de IPv6), sesiones con caducidad absoluta, protección SSRF y contra DNS rebinding hacia los proveedores, CSP estricta.
- Google sin Google Cloud: conexión **solo desde el propio equipo** y por HTTPS, token de Google cifrado y fuera de la línea de órdenes, y un número máximo de procesos de rclone a la vez, repartidos de forma justa entre personas.
- Informe completo en [`SECURITY-REPORT.md`](SECURITY-REPORT.md). Las 108 pruebas (`npm test`) incluyen 67 ataques automatizados, 5 pruebas de seguridad de la conexión con Google y 11 del modo sin inicio de sesión.

## API

```bash
curl -X POST "$URL/api/v1/files" -H "Authorization: Bearer cfl_…" \
  -F "folderId=" -F "file=@foto.jpg" -F "file=@informe.pdf"
```

| Método | Ruta | Permiso |
|---|---|---|
| `GET` | `/api/v1/files?folderId=&q=` | `files:read` |
| `GET` | `/api/v1/files/:id` · `/api/v1/files/:id/content` | `files:read` |
| `POST` | `/api/v1/files` (multipart, varios archivos) | `files:write` |
| `DELETE` | `/api/v1/files/:id?permanent=1` | `files:write` |
| `POST` | `/api/v1/folders` `{name, parentId}` | `files:write` |
| `GET` | `/api/v1/storage` | `storage:read` |

La app web usa la API interna `/api/*` (sesión por cookie). Subida directa en streaming: `POST /api/uploads?folderId=` con el archivo como cuerpo, `X-File-Name` y `Content-Length`.

## Estructura

```
server/src
  drivers/      local.ts · s3.ts · webdav.ts · gdrive.ts (OAuth) · rdrive.ts (rclone)   ← interfaz StorageDriver común
  services/     routing.ts (elección de cuenta) · files.ts (subida/descarga/Range/traslado) · access.ts (permisos)
  routes/       auth · google-local (Google sin Google Cloud) · drive (pasar desde Google Drive) · accounts · files · uploads · sharing · misc · v1
  db.ts         SQLite + migraciones
web/src
  components/   FileBrowser · Layout · Preview · dialogs · DetailsPanel · UploadPanel
  pages/        Files · Shared · Storage · Duplicates · Activity · Api · Settings · Public · Auth
```

Añadir un proveedor nuevo consiste en implementar `StorageDriver` (`upload`, `download` con rango, `remove`, `quota`, `list`, `test`) y registrarlo en `drivers/index.ts`.

## Pruebas

```bash
npm test               # 108 pruebas: 18 de la API, 67 ataques de seguridad, 12 de Google Drive (con un rclone simulado) y 11 del modo sin inicio de sesión
npm run typecheck
packaging/test/run.sh  # instala los paquetes de dist/ en contenedores limpios de 8 distribuciones y los prueba
```

## Licencia

Apache-2.0. Inspirado en 9Drive de zenhosta (también Apache-2.0).
