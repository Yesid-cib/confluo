# Informe de seguridad — Confluo

**Fecha:** 6–7 de diciembre de 2026 (cuatro rondas) · **Alcance:** servidor (`server/`), interfaz web (`web/`) y dependencias.
**Método:** revisión manual del código y pruebas de ataque automatizadas.

Cada vulnerabilidad se reprodujo **antes** de corregirla con un test que intenta el ataque (`server/test/security.test.ts`). El test solo pasa si el ataque queda bloqueado.

| | Antes de los parches | Después |
|---|---|---|
| Ronda 1 (`security.test.ts`) | **1 / 19** superadas | **19 / 19** |
| Ronda 2 (`security2.test.ts`) | **2 / 11** superadas | **11 / 11** |
| Ronda 3 (`security3.test.ts`, capas nuevas) | — | **10 / 10** |
| Ronda 4 (`google-local.test.ts`, Google sin Google Cloud) | — | **12 / 12** |
| Pruebas funcionales (`api.test.ts`) | 18 / 18 | 18 / 18 (sin regresiones) |
| `npm audit` | 3 avisos (moderados) | **0 vulnerabilidades** |
| Errores en consola del navegador (con la nueva CSP) | — | 0 |

## Vulnerabilidades encontradas y parchadas

| # | Severidad | Vulnerabilidad | Parche |
|---|---|---|---|
| V01 | **Alta** | **SSRF.** Cualquier usuario podía conectar una cuenta WebDAV/S3 apuntando a `127.0.0.1`, a la red interna o al endpoint de metadatos de la nube (`169.254.169.254`). El servidor hacía esas peticiones por él. | Para usuarios no administradores, el host se resuelve por DNS y se rechazan las direcciones loopback, privadas, link-local, CGNAT y multicast (IPv4 e IPv6, incluidas las mapeadas): `lib/netguard.ts`. WebDAV ya no sigue redirecciones. También se rechazan las credenciales incrustadas en la URL. |
| V02 | **Alta** | **Llenado del disco del servidor.** Cualquier usuario podía crear "discos locales" con la cuota que quisiera y agotar el disco del servidor. | Los volúmenes locales pasan a ser solo para administradores, tanto en la API como en la interfaz (el botón se oculta). |
| V03 | **Alta** | **Saltarse el límite de descargas.** Un enlace con "máx. N descargas" seguía sirviendo el archivo si se pedía sin `?download=1`, y eso no contaba como descarga. | Al agotarse el límite, el enlace responde **410** para todo el contenido, también el que se ve en línea. |
| V04 | Media | **"Solo ver" sin efecto.** En enlaces con la descarga desactivada, cualquier archivo (zip, exe…) se podía obtener entero pidiéndolo "en línea". | Los enlaces sin descarga, o con límite de descargas, solo muestran en línea formatos con vista previa (imagen, vídeo, audio, PDF, texto). El resto da 403. |
| V05 | Media | **Cambiar la contraseña de un enlace no expulsaba a nadie.** La llave de desbloqueo seguía siendo válida 12 h después del cambio. | La llave incluye una huella de la contraseña actual. Al cambiarla, todas las llaves anteriores dejan de valer. |
| V06 | **Alta** | **Fuga de datos a invitados.** Quien recibía una carpeta compartida veía la etiqueta de la cuenta de almacenamiento del propietario (normalmente su **correo de Google**), el id interno de la cuenta y el hash SHA-256 de cada archivo. | `fileView` oculta esos campos a quien no es propietario. En la etiqueta "Cuenta y hora" el invitado ve el **nombre** del propietario y la hora. |
| V07 | Media | **Invitaciones a correos sin cuenta.** Se guardaban esperando a que alguien se registrara con ese correo. Como el servidor no verifica correos, cualquiera podía registrarse con esa dirección y recibir el contenido. | Solo se puede invitar a usuarios ya registrados (404 en otro caso). |
| V08 | Media | **Login CSRF en OAuth.** El `state` de Google no estaba ligado al navegador. Un atacante podía hacer que la víctima terminara con la sesión iniciada en la cuenta del atacante, y que lo que subiera fuera a parar a esa cuenta. | El `state` se guarda en una cookie `httpOnly` (`confluo_oauth`) y se compara en el callback. El flujo "conectar Drive" exige además el mismo usuario que lo inició. |
| V08b | **Alta** | **Toma de cuenta previa (pre-account takeover).** Al entrar con Google se vinculaba la cuenta local por correo sin comprobar `email_verified`. Si un atacante había registrado antes el correo de la víctima con contraseña, conservaba el acceso. | Se exige `email_verified`. *(El parche se reforzó en la ronda 2, ver R02.)* |
| V09 | Baja | **MIME arbitrario.** El `Content-Type` del cliente se guardaba tal cual. | Solo se acepta `tipo/subtipo` bien formado. Si no lo es, el tipo se deduce de la extensión. |
| V10 | Baja | **Error 500 con un nombre mal codificado** (`X-File-Name` con `%` inválido). | Ahora devuelve 400 con un mensaje claro. |
| V11 | Media | **Archivos truncados guardados.** Por la API pública, un archivo mayor que el límite se almacenaba cortado y quedaba indexado como si estuviera completo. | busboy recibe `límite + 1` bytes, así que el medidor de `storeFile` aborta la subida antes de indexar nada. También se limitan los campos del formulario. |
| V12 | Media | **CSRF en rutas sin sesión obligatoria.** Logout, login, registro y desbloqueo de enlaces no exigían la cabecera anti-CSRF. Una web externa podía, por ejemplo, cerrar tu sesión. | Un middleware global exige `x-confluo: 1` en toda escritura bajo `/api`. La excepción es `/api/v1`, que usa API keys y no cookies. |
| V13 | Baja | **Paginación desactivable.** `?limit=-1` devolvía todos los registros (riesgo de DoS). | `limit` se acota a 1–2000 en archivos y a 1–200 en actividad. |
| V14 | Media | **Faltaba la Content-Security-Policy** en la aplicación (sin defensa extra ante XSS). | CSP estricta (`script-src 'self'`, `object-src 'none'`, `frame-ancestors`…), más `Permissions-Policy`, `Cross-Origin-Opener-Policy` y HSTS con HTTPS. El script de tema que iba en línea se movió a `theme-init.js`. |
| V15 | Media | **Fuerza bruta.** El límite de login era por pareja IP+correo: probando correos distintos no había límite. El registro y el cambio de contraseña no tenían ninguno. El tiempo de respuesta revelaba si un correo existía. | Límites por IP (20 fallos / 10 min), por cuenta (5) y para el registro (10 / h). Ante un correo desconocido se verifica contra un hash señuelo, así que el tiempo es constante. Los mapas en memoria se limpian solos (`lib/limit.ts`). |
| V16 | Media | **Dependencia vulnerable:** `minimatch` 10.2.6, que llega vía `archiver` (GHSA-g3hv-75wg-m249 y GHSA-c859-jr93-m5j4). | `overrides` → `minimatch@^11.0.10`. Resultado: `npm audit` sin vulnerabilidades. |
| V17 | Baja | **Slowloris.** `requestTimeout = 0` permitía mantener conexiones abiertas sin enviar datos. | Se cierra la conexión tras 5 min de inactividad y las cabeceras deben llegar en 60 s. Las subidas grandes que sí transmiten datos no se cortan. |
| V18 | Baja | **Carpetas en papelera accesibles por enlace público** al navegar dentro de una carpeta compartida. | El recorrido del árbol público ignora las subcarpetas eliminadas. |
| V19 | Baja | **Nombres peligrosos al importar** desde el proveedor (rutas `../`, caracteres de control, caracteres Unicode que invierten el texto para disfrazar extensiones). | `safeName` se aplica también en la importación y elimina esos caracteres en todos los nombres. |
| V20 | Baja | **Mapa de tickets ZIP sin tope.** | Máximo 20 tickets pendientes por usuario. |

## Ronda 2: vulnerabilidades encontradas y parchadas

La segunda ronda se centró en lo que la primera no cubrió a fondo: el ciclo de vida de usuarios y cuentas, las cuotas, los permisos de archivos en el disco, la API pública y los casos de error. Los inicios de sesión con Google se probaron con un Google simulado dentro del test.

| # | Severidad | Vulnerabilidad | Parche |
|---|---|---|---|
| R01 | **Alta** | **Invitaciones huérfanas.** Las invitaciones van ligadas al correo. Si un admin borraba a un usuario, quien se registrara después con ese correo **heredaba al instante** todas las carpetas compartidas con él. | Al borrar un usuario se eliminan también las invitaciones dirigidas a su correo. |
| R02 | **Alta** | **El parche de la ronda 1 era incompleto.** Si un atacante preparaba una cuenta con el correo de la víctima, al entrar ella con Google la cuenta se fusionaba: se anulaba la contraseña, pero las **API keys y los almacenamientos que había conectado el atacante seguían activos**, y los archivos de la víctima podían acabar en un S3 del atacante. | Google ya no se fusiona con una cuenta que tiene contraseña, salvo que esa misma identidad de Google (`sub`) ya estuviera vinculada. En otro caso la respuesta es `account_exists` y la pantalla de login lo explica. |
| R03 | — | Control: un correo no verificado por Google no permite entrar. | Ya estaba bien (parche de la ronda 1). |
| R04 | Media | **Saltarse la cuota.** Al elegir a mano la cuenta de destino (`accountId`) no se comprobaba su espacio libre. Se podía superar la cuota de un disco local y llenar el disco del servidor. | Se comprueba el espacio libre en todos los casos, y el medidor de bytes corta la subida al superarlo (507). Tampoco se aceptan cuentas desconectadas. |
| R05 | Baja | Un **editor invitado** podía elegir, por la API multipart, en cuál de las cuentas del propietario se guardaba el archivo, saltándose sus reglas de reparto. | Solo el propietario puede elegir la cuenta; para los demás se aplica el reparto del propietario, igual que en la subida web. |
| R06 | Baja | **Errores 500 con tipos inesperados:** por ejemplo, `parentId` enviado como objeto o lista en carpetas, lotes o la API v1. | Nueva validación `optId()`. Además, el manejador de errores convierte cualquier valor imposible de pasar a SQL en un 400. |
| R07 | Media | **Permisos del sistema de archivos.** La base de datos, los volúmenes y los archivos subidos se creaban con permisos `644`/`755`: **cualquier usuario del sistema** podía leerlos (hashes, archivos privados). | `umask 077` en todo el proceso, `DATA_DIR` y `volumes` en `700`, archivos en `600`. |
| R08 | Media | **Restos de datos.** Al borrar un usuario, o una cuenta con `force=1`, sus archivos **seguían en el disco del servidor**. | Al borrar un usuario o un disco local se borran sus datos del servidor. Los datos en Google Drive, S3 o WebDAV se conservan, porque son de esa cuenta. |
| R09 | Baja | **La cabecera ETag era el SHA-256 del archivo:** revelaba el hash a invitados y a enlaces públicos, aunque la API ya lo ocultaba (V06). | ETag con HMAC usando el secreto del servidor: así no sirve para confirmar el contenido de un archivo. |
| R10 | Baja | **`/oauth/google/start` sin límite:** cada llamada creaba una fila en la base de datos. | Máximo 30 por IP cada 10 min. |
| R11 | Media | **Copia de seguridad en `/tmp` legible por todos**, y se quedaba ahí si la descarga se cortaba. | Se genera dentro de `DATA_DIR` con permisos `600` y se borra también si el cliente cancela. |
| R12 | Baja | **Descargas ZIP colgadas:** si fallaba el proveedor o el cliente cortaba, la petición quedaba esperando sin fin (fuga de memoria). | Se aborta el ZIP y se cierra la conexión. |

## Ronda 3: defensa en profundidad

La ronda 3 no solo corrige fallos: añade capas para que, **aunque algo falle** (te roban la contraseña, un proveedor queda comprometido, alguien copia el disco), los datos sigan protegidos. Cada capa tiene pruebas que intentan romperla.

| # | Capa nueva | Qué protege | Cómo se probó |
|---|---|---|---|
| D01 | **Cifrado de todos los archivos** antes de enviarlos al proveedor. AES-256-GCM en bloques de 64 KiB, con una clave distinta por archivo, guardada envuelta con la clave maestra. | Google, S3 o quien acceda al disco solo ven datos ilegibles. Cada bloque autentica su posición y si es el último, así que **manipular, reordenar o truncar** se detecta y no se entrega nada. | T01–T03: el texto original no aparece en el almacenamiento; las descargas y los rangos de vídeo son exactos; un byte alterado o un archivo cortado hacen abortar la descarga. |
| D02 | **Verificación en dos pasos (TOTP)** con código QR y 10 códigos de recuperación de un solo uso. También se exige al entrar con Google. | Si roban tu contraseña, no pueden entrar. | T06: la contraseña sola no da sesión, los códigos no se pueden reutilizar (anti-replay), la recuperación es de un solo uso y la fuerza bruta se corta a los 5 intentos. |
| D03 | **Aprobación de cuentas nuevas** por el administrador (modo por defecto). Las cuentas se pueden **desactivar** al instante. | Cierra el riesgo de que alguien se registre con un correo ajeno, ya que no hay verificación por email. Desactivar una cuenta cierra todas sus sesiones y anula sus API keys. | T04: una cuenta pendiente no tiene sesión, no puede entrar ni recibir invitaciones; al desactivarla, su sesión y su API key dejan de funcionar. |
| D04 | **Contraseñas robustas:** mínimo 10 caracteres, sin contraseñas comunes ni el propio nombre o correo. | Ataques de diccionario y de relleno de credenciales. | T05 |
| D05 | **Protección contra DNS rebinding:** la IP se comprueba en **cada conexión** de S3 y WebDAV, no solo al crear la cuenta. | Un dominio que primero apunta a una IP pública y luego cambia a una interna ya no consigue nada. | T08: la misma cuenta, sin protección, sí llega al servicio interno; con protección se bloquea (`EPRIVATE`). |
| D06 | **Llave de los enlaces con contraseña en cookie** `httpOnly`, limitada a la ruta de ese enlace. | Ya no aparece en URLs, historial, registros ni Referer, y los scripts de la página no pueden leerla. | T07 |
| D07 | **Sesiones con caducidad absoluta** (90 días aunque se usen a diario) y cookie `__Host-` cuando hay HTTPS. | Una sesión robada no dura para siempre; la cookie no se puede inyectar desde un subdominio. | T09 |
| D08 | **`Cross-Origin-Resource-Policy: same-origin`.** | Otros sitios no pueden cargar tus archivos ni las respuestas de la API (ni siquiera con ataques tipo Spectre). | T10 |

> ⚠️ **Importante:** con el cifrado activo, la clave `ENCRYPTION_KEY` (o el archivo `DATA_DIR/.encryption_key`) es imprescindible para leer los archivos. **Guarda una copia fuera del servidor.** Si se pierde, los archivos no se pueden recuperar. Los archivos subidos antes de esta versión siguen legibles; los nuevos se guardan cifrados.

## Ronda 4: Google Drive sin Google Cloud

La versión 1.2.0 conecta Google Drive a través de **rclone**, sin proyecto de Google Cloud, y permite **pasar archivos desde Google Drive**. Es una superficie nueva: un programa externo, tokens de Google y un inicio de sesión que no controla Confluo. Antes de publicarla se analizó cómo atacarla, y cada defensa tiene una prueba.

| # | Riesgo analizado | Defensa | Prueba |
|---|---|---|---|
| G-1 | **Robo del token de Google** desde la lista de procesos (`ps`) o desde archivos de configuración. | El token se guarda **cifrado** en la base de datos y llega a rclone **solo por variables de entorno**. rclone usa configuración **en memoria** (`--config ""`): nada se escribe en disco. A rclone solo se le pasan las variables imprescindibles, nunca `SESSION_SECRET` ni `ENCRYPTION_KEY`. | G06 revisa todos los argumentos con los que se lanzó rclone: el token no aparece. |
| G-2 | **Phishing de consentimiento:** alguien de la red inicia un «Entrar con Google» y engaña a la víctima para que apruebe el acceso. Así acabaría dentro de la cuenta de ella. | El inicio de sesión con Google sin Google Cloud **solo se acepta desde el propio equipo** (conexión de `127.0.0.1`/`::1` sin cabeceras de proxy). Google, además, solo responde a `127.0.0.1:53682` de ese equipo. | G10: la misma petición llegada a través de un proxy (`X-Forwarded-For`) se rechaza con `GOOGLE_LOCAL_ONLY`. |
| G-3 | **Secuestro del inicio de sesión:** otro navegador consulta el estado y se queda con la sesión que la víctima acaba de aprobar. | Cada inicio de sesión queda **ligado al navegador** que lo empezó con una cookie `httpOnly` + `SameSite=Strict` (se guarda solo su hash). Solo puede haber uno a la vez, caduca en 5 minutos y el token se entrega **una sola vez**. | G10: otro navegador recibe 404. |
| G-4 | **Confusión de cuentas:** una cuenta de Google enlazada a dos usuarios, o fusionarse con una cuenta con contraseña creada por otra persona. | Una identidad de Google (su `permissionId` estable, nunca el nombre ni la etiqueta) pertenece a **un solo usuario**. Entrar con ella abre siempre ese usuario. Una cuenta con contraseña que nunca enlazó ese Google no se fusiona (`account_exists`). | G04, G05 |
| G-5 | **Rutas maliciosas** (`p:../../etc`) para leer fuera de Google Drive o de la cuenta. | Los identificadores se validan: prefijo `p:`/`s:`, sin `..`, sin `/` inicial y sin caracteres de control. rclone se lanza con una lista de argumentos, sin shell. | G09 |
| G-6 | **Leer el Drive de otro usuario** con su id de cuenta. | Explorar e importar exigen que la cuenta de Google sea del usuario (404 en caso contrario). | G11 |
| G-7 | **Agotar recursos** con importaciones enormes o inicios de sesión en bucle. | Máximo 5000 archivos y 20 niveles por importación, 500 elementos por selección, una importación por usuario, límite de intentos al iniciar sesión y caducidad de 5 minutos. | G03, G12 (límite de 4 cuentas, también con app propia) |
| G-8 | **Privacidad frente a Google:** antes, Google veía el **nombre** de cada archivo aunque el contenido fuera cifrado. | Con el cifrado activo, los proveedores reciben **nombres aleatorios** (`…-confluo.bin`) y el tipo genérico `application/octet-stream`. | G06: el nombre real no aparece en Google y el contenido no se puede leer. |
| G-9 | **Pérdida de datos al mover** desde Google Drive. | Los originales van a la **papelera** de Google, de donde se pueden recuperar durante 30 días. Solo se borran después de copiarse bien. Los documentos de Google nunca se mueven, porque convertirlos a Office no es exacto. Importar dos veces no duplica archivos. | G07, G08 |

Riesgos que quedan:
- **El acceso de rclone a Google es compartido** por todos los usuarios de rclone y Google lo limita. Con muchas operaciones puede ir lento. No es un riesgo de seguridad, pero para un uso intensivo conviene una app de Google propia.
- **Equipos con varios usuarios del sistema:** cualquiera que tenga sesión en el mismo equipo cuenta como «local» y puede iniciar un acceso con Google. Nunca abras un enlace `http://127.0.0.1:53682/…` que te haya enviado otra persona.
- **Quien controle el equipo controla la cuenta.** Si el equipo es el servidor, activa el **cifrado de disco** (LUKS en Fedora) y una contraseña de sesión: así protegen la base de datos, los tokens y `ENCRYPTION_KEY` aunque roben el equipo.

## Controles verificados (ya eran correctos)

- **IDOR:** un usuario no puede leer, descargar, renombrar, borrar, comprimir, compartir ni sincronizar archivos o cuentas de otro (devuelve 404/403).
- **Inyección SQL:** todas las consultas usan parámetros y el orden se elige de una lista blanca. `' OR 1=1 --` y `name; DROP TABLE` no tienen efecto.
- **XSS por archivos:** HTML, SVG, XML y JS nunca se sirven en línea. Se envían como `attachment` + `octet-stream`, con CSP `sandbox`.
- **Path traversal:** los nombres `..`, `.` y `../../etc/passwd` se rechazan o se neutralizan. El driver local tiene su propia guarda de rutas.
- **Interfaz web:** sin `innerHTML`, `eval` ni enlaces con URL controlada por el usuario. React escapa todo el contenido.
- **Permisos de editor:** no puede mover archivos fuera del drive del propietario, ni borrar, marcar con estrella ni compartir lo que no es suyo.
- **Secretos:** las credenciales de las cuentas se guardan cifradas (AES-256-GCM). Las contraseñas usan scrypt. Las sesiones y API keys se guardan solo como hash SHA-256. Las cookies son `httpOnly` y `SameSite=Lax`.

## Riesgos residuales y recomendaciones

1. ~~No hay verificación de correo~~ → **mitigado (D03)**: las cuentas nuevas necesitan la aprobación del administrador.
2. ~~DNS rebinding~~ → **resuelto (D05).**
3. **"Solo ver" es de buena fe.** Lo que un navegador puede mostrar también se puede capturar. No es DRM.
4. ~~La llave de los enlaces viaja en la URL~~ → **resuelto (D06).** Contrapartida: un enlace con contraseña incrustado en otra web (iframe) pide la contraseña, pero el navegador puede bloquear la cookie de terceros.
5. **El servidor ve los archivos sin cifrar mientras los procesa.** No es cifrado de extremo a extremo: quien controle el servidor y su clave puede leerlos. Protege frente a los proveedores y frente al robo del disco o de copias de seguridad, sobre todo si `ENCRYPTION_KEY` se define como variable de entorno en lugar de quedarse en `DATA_DIR`.
6. **`TRUST_PROXY`:** si lo activas sin un proxy delante, un atacante puede falsear su IP con `X-Forwarded-For` y esquivar los límites de intentos.
7. **Los administradores** pueden apuntar cuentas a la red interna (por ejemplo, un MinIO local) a propósito.
8. **Despliega siempre detrás de HTTPS** (`PUBLIC_URL=https://…`) para activar cookies `Secure` y HSTS.

## Cómo repetir la prueba

```bash
npm test          # 70 pruebas: 18 funcionales, 40 de seguridad y 12 de Google Drive (5 de ellas de seguridad)
npm audit         # 0 vulnerabilidades
```
