# Informe de seguridad — Confluo

**Fecha:** 6–12 de diciembre de 2026 (cinco rondas, los paquetes de Linux y el modo sin inicio de sesión) · **Alcance:** servidor (`server/`), interfaz web (`web/`), dependencias y paquetes de Linux (`packaging/`).
**Método:** revisión manual del código y pruebas de ataque automatizadas.

Cada vulnerabilidad se reprodujo **antes** de corregirla con un test que intenta el ataque (`server/test/security.test.ts`). El test solo pasa si el ataque queda bloqueado.

| | Antes de los parches | Después |
|---|---|---|
| Ronda 1 (`security.test.ts`) | **1 / 19** superadas | **19 / 19** |
| Ronda 2 (`security2.test.ts`) | **2 / 11** superadas | **11 / 11** |
| Ronda 3 (`security3.test.ts`, capas nuevas) | — | **10 / 10** |
| Ronda 4 (`google-local.test.ts`, Google sin Google Cloud) | — | **12 / 12** |
| Ronda 5 (`security5.test.ts`, versión 1.2.1) | 4 ataques repetidos contra la 1.2.0 publicada: **los 4 funcionaban** | **27 / 27**; los 4 ataques, bloqueados |
| Modo sin inicio de sesión (`local.test.ts`, versión 1.3.0) | — | **11 / 11** |
| Pruebas funcionales (`api.test.ts`) | 18 / 18 | 18 / 18 (sin regresiones) |
| `npm audit` | 3 avisos (moderados) | **0 vulnerabilidades** |
| Errores en consola del navegador (con la nueva CSP) | — | 0 |
| Paquetes de Linux (`packaging/test/run.sh`, 8 distribuciones y el portable) | — | **0 fallos** en 9 instalaciones limpias · lintian: 0 errores, 0 avisos |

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
- **Quien controle el equipo controla la cuenta.** Si el equipo es el servidor, activa el **cifrado de disco** (LUKS, en cualquier distribución) y una contraseña de sesión: así protegen la base de datos, los tokens y `ENCRYPTION_KEY` aunque roben el equipo.

## Ronda 5: atacar como lo haría alguien de fuera (versión 1.2.1)

Esta ronda repasó el código que quedaba por auditar (enlaces, archivos, subidas, administración, API pública, importación y la interfaz web) y se hizo tres preguntas: qué puede hacer **una web maliciosa** que visita alguien de la casa, qué puede hacer **otro equipo de la red**, y qué puede hacer quien **consigue una sesión abierta** por un rato. Cada parche tiene una prueba que intenta el ataque (`server/test/security5.test.ts`, S01–S27).

### Antes y después, medido

Los mismos ataques, lanzados contra la versión 1.2.0 publicada y contra la 1.2.1, cada una en un servidor recién instalado:

| Ataque | 1.2.0 | 1.2.1 |
|---|---|---|
| Petición con el nombre de una web ajena (`Host: ataque.example`, DNS rebinding) | **200**, y además muestra la versión exacta | **421**: no responde a nombres desconocidos |
| Crear la primera cuenta desde otro equipo de la red, sin código | **201**: el intruso queda como **administrador** | **403** `SETUP_CODE_REQUIRED` |
| Registrarse a través de DNS rebinding | **202** | **421** |
| Respuesta XML hostil de un servidor WebDAV (0,72 MB) | Confluo bloqueado **11 s** (0,18 MB: 0,7 s; 0,36 MB: 2,6 s; crece al cuadrado) | **1 ms** (27 MB: 34 ms) |

### Vulnerabilidades encontradas y parchadas

| # | Severidad | Vulnerabilidad | Parche | Prueba |
|---|---|---|---|---|
| R5-01 | **Alta** | **DNS rebinding contra el propio servidor.** Confluo respondía a cualquier nombre de dominio. Una web maliciosa puede hacer que su dominio apunte a `127.0.0.1` o a la IP del servidor en tu red. Desde ese momento, el navegador de quien la visita trata a Confluo como parte de esa web y le deja leer las respuestas. Así podía usar la API desde dentro de tu casa: crear el administrador en un servidor recién instalado o **saltarse la regla de G-2** («Google solo desde el propio equipo»), porque esas peticiones llegan a `127.0.0.1` sin cabeceras de proxy. | Lista de nombres permitidos (`lib/hostguard.ts`): `localhost`, direcciones IP, el nombre del propio equipo (y `nombre.local`), el de `PUBLIC_URL` y los de la nueva variable `ALLOWED_HOSTS` (admite `*.dominio`). Cualquier otro nombre recibe **421** en todo, también en la interfaz. «Desde el propio equipo» exige ahora conexión local, HTTP/1.1, **un nombre local** y ninguna cabecera de proxy. `X-Forwarded-Host` solo se tiene en cuenta si viene de un proxy de confianza. | S04–S06 |
| R5-02 | **Alta** | **Secuestro del servidor recién instalado.** Mientras no existe ninguna cuenta, la primera que se crea es la del administrador. Cualquiera de la red (o una web, por rebinding) podía adelantarse al dueño. | **Código de configuración** de un solo uso: 16 caracteres (80 bits). Se muestra en el registro del servidor al arrancar y se guarda en `DATA_DIR/.setup-code` con permisos `600`. Desde el propio equipo no hace falta. También se pide al entrar con Google en un servidor vacío. Se borra al crear la primera cuenta y admite 5 intentos fallidos cada 15 min por dirección. | S01–S03 |
| R5-03 | Media‑alta | **Una sesión prestada o robada se podía convertir en acceso permanente.** Con un navegador ajeno abierto o una cookie robada se podía: crear una API key; activar la verificación en dos pasos con un móvil del atacante (el dueño se quedaba fuera); enlazar un Google del atacante para entrar cuando quisiera; o poner contraseña a una cuenta que solo usa Google. Con una cuenta de administrador, además: cambiar o borrar usuarios, tocar la configuración de Google o descargar la **copia de seguridad completa**. | **«Confirma que eres tú»:** esas acciones exigen haber entrado o haber confirmado la identidad en los **últimos 15 minutos**, con la contraseña, un código de verificación o de recuperación, o Google en el propio equipo. Si no, la interfaz pide la confirmación y repite la acción sola. Se admiten 5 intentos cada 10 min. La copia de seguridad se descarga con un enlace de un solo uso que caduca a los 2 minutos. | S07–S10 |
| R5-04 | Media | **Bloquear Confluo con un servidor WebDAV hostil.** Cualquier usuario puede añadir un WebDAV propio. El lector de XML usaba una expresión regular de coste cuadrático (ver la tabla de arriba) y no limitaba el tamaño de la respuesta, así que también se podía llenar la memoria. | Lector lineal, respuestas de 32 MB como máximo y listados de 100 000 elementos como máximo. | S18 |
| R5-05 | Media | **Agotar el equipo con procesos de rclone.** Cada operación con Google Drive lanzaba un proceso, sin límite. Muchas peticiones a la vez podían acabar con la memoria del servidor. | Plazas separadas para descargas, subidas y el resto de operaciones: 6, 6 y 4 (`RCLONE_MAX_TRANSFERS` y `RCLONE_MAX_OPS`). Así, copiar de una cuenta de Google a otra nunca se espera a sí misma. **Reparto justo:** una persona ocupa como mucho la mitad de las plazas y los visitantes de enlaces públicos, un tercio entre todos, de modo que nadie puede dejar al resto sin Google Drive. La cola admite 200 peticiones (cada persona, la mitad) y cada una espera 90 s como máximo; después responde 503 («inténtalo en un momento»). La salida de rclone está limitada a 64 MB. Explorar Drive admite 120 peticiones por minuto y usuario. | S17, S25, S27 |
| R5-06 | Media | **Límites de intentos esquivables.** Con IPv6, un atacante dispone de una red /64 entera (trillones de direcciones) y cada una empezaba de cero. Una botnet tampoco tenía tope por cuenta: solo había 5 fallos por cada pareja IP+correo. | IPv6 cuenta por su red /64, y las direcciones IPv4 mapeadas, como IPv4. Nuevo tope de **30 fallos por cuenta cada 15 min**, sumando todas las IP. | S11–S12 |
| R5-07 | Media‑baja | **Contraseñas débiles en los enlaces compartidos:** se aceptaban de 4 caracteres y el límite era por IP. | Mínimo 8 caracteres y 30 intentos por enlace cada 10 min, vengan de donde vengan. | S13 |
| R5-08 | Media‑baja | **Mostrar en el navegador tipos no previstos.** Una lista negra decidía qué no mostrar, así que un tipo raro (por ejemplo `text/xsl` o uno inventado) se servía en línea. | Lista blanca (`inlineSafe`): solo se muestran imágenes, vídeo y audio conocidos, PDF, JSON y texto plano, CSV o Markdown. El resto se descarga como archivo opaco. La vista previa de los enlaces «sin descarga» usa la misma lista. | S15–S16 |
| R5-09 | Baja‑media | **Hash de contraseñas por debajo de la recomendación de OWASP** (scrypt con p=1). | scrypt N=2^14, r=8, **p=5** (formato `scrypt2$`). Los hashes antiguos siguen valiendo y tardan lo mismo en comprobarse, para que el tiempo no delate cuáles son antiguos. Se actualizan solos al entrar. | S21 |
| R5-10 | Baja | **Recorrer el directorio de usuarios con invitaciones:** la respuesta indica si un correo tiene cuenta. | 30 invitaciones por persona cada 10 min. | S14 |
| R5-11 | Baja | **La carpeta interna «Confluo» de Google Drive**, donde están los archivos cifrados, se podía explorar, importar o mandar a la papelera desde «Pasar desde Google Drive». | Se rechaza cualquier ruta dentro de esa carpeta. | S19 |
| R5-12 | Baja | **SSRF con direcciones IPv6 que esconden una IPv4.** Las de la forma `::ffff:` ya se bloqueaban, pero no `::127.0.0.1`, 6to4 (`2002::/16`), Teredo (`2001::/32`), NAT64 local (`64:ff9b:1::/48`), `100::/64` ni las site-local (`fec0::/10`). | Añadidas a los rangos bloqueados. | S20 |
| R5-13 | Baja | **Comodines en la búsqueda de la API pública:** `%` y `_` actuaban como comodines de SQL, así que `%` lo devolvía todo y patrones largos resultaban costosos. No había inyección: las consultas ya usaban parámetros. | Se tratan como texto y la búsqueda se limita a 200 caracteres. | S23 |
| R5-14 | Baja | **La versión exacta se mostraba a cualquiera**, lo que ayuda a buscar fallos conocidos. | Solo se muestra con la sesión iniciada. | S22 |
| R5-15 | Baja | **Listados sin tope** en S3 y en Google Drive con app propia: un bucket enorme podía agotar la memoria. | 100 000 elementos como máximo por listado, igual que en WebDAV. | (revisión) |
| R5-16 | Baja | El vínculo con el navegador en el inicio de sesión con Google **se comparaba en tiempo no constante**. | `timingSafeEqual`. | G10 |
| R5-17 | Baja | Al pasar archivos desde Google Drive, **el tipo MIME del proveedor se aceptaba sin validar**. | Se limpia igual que en una subida (`cleanMime`). | (revisión) |
| R5-18 | Media | **`TRUST_PROXY` mal interpretado.** Al copiar `.env.example` a `.env`, como indica la guía de Docker, `TRUST_PROXY=` quedaba vacío y **Confluo no arrancaba**. Además, `TRUST_PROXY=1`, el ejemplo del propio archivo, no significaba «un proxy» sino la dirección `0.0.0.1`. Así no se confiaba en ningún proxy y todos los usuarios compartían la IP del proxy en los límites de intentos: con 20 fallos, un atacante bloqueaba el inicio de sesión de todos. | Lector propio de la variable: vacío significa un proxy en el mismo equipo, un número son saltos y las listas de IP o redes se validan. `true` se acepta, pero con un aviso. Un valor incorrecto detiene el arranque con un mensaje claro en lugar de ignorarse. | S24 |
| R5-19 | Media | **Procesos de rclone colgados para siempre** (ya ocurría en la 1.2.0). Con los archivos cifrados, que es lo normal, cerrar un vídeo o cancelar una descarga a medias dejaba el proceso de rclone parado pero vivo, porque solo se cerraba la parte que descifra. Lo mismo pasaba con un ZIP cancelado y con una copia, importación o traslado entre cuentas que fallaba. Cualquiera con un enlace público podía abrir y cerrar descargas hasta agotar la memoria del servidor. Con las plazas de R5-05, unos pocos vídeos cerrados habrían dejado Google Drive sin servicio. | El proveedor y el descifrado quedan unidos: cuando el lector se va, se cierra la descarga del proveedor (rclone, S3 o WebDAV). Un ZIP cancelado cierra el archivo que estaba leyendo. Una copia o importación que falla cierra su origen en vez de descargarlo entero para nada. Comprobado también al revés: sin el parche, la prueba falla. | S26, S27 |

Riesgos que quedan tras la ronda 5:
- **El tope por cuenta tiene un precio.** Quien conozca tu correo puede fallar a propósito y bloquear tu inicio de sesión **con contraseña** durante 15 minutos. Entrar con Google sigue funcionando y el bloqueo se levanta solo. Sin ese tope, una botnet podría probar contraseñas sin límite.
- **Plazas de Google Drive:** una persona usa como mucho la mitad (3 descargas a la vez con los valores por defecto) y los visitantes de enlaces públicos comparten un tercio (2). Si compartes vídeos de Google Drive con mucha gente a la vez, sube `RCLONE_MAX_TRANSFERS`. Varias cuentas o redes coordinadas sí pueden ocupar las plazas de descarga durante un tiempo; las subidas, el resto de proveedores y el resto de Confluo siguen funcionando.
- **Las contraseñas de enlaces creadas antes de la 1.2.1** conservan el hash antiguo, que sigue siendo scrypt, hasta que se cambien.
- **El registro revela si un correo ya tiene cuenta** (`EMAIL_TAKEN`). El riesgo es bajo, porque las cuentas nuevas necesitan aprobación (modo por defecto) y hay un máximo de 10 registros por hora.
- **Cuentas que solo usan Google con una app de Google propia:** para confirmar la identidad hay que cerrar sesión y volver a entrar con Google.
- **Proxy inverso en el mismo equipo** (nginx, Caddy…): debe enviar `X-Forwarded-For` (lo hacen por defecto, salvo nginx sin configurar). Sin esa cabecera, Confluo no distingue sus peticiones de las del propio equipo. Como red de seguridad, las peticiones HTTP/1.0, que es lo que nginx usa por defecto hacia el backend, nunca cuentan como locales.
- **Los nombres de la red local** que no sean una IP, el nombre del equipo ni `PUBLIC_URL` (por ejemplo `nas.lan`) hay que añadirlos a `ALLOWED_HOSTS`; si no, Confluo responde 421 y explica cómo hacerlo.

## Paquetes de Linux (desde la versión 1.2.1)

Los paquetes para Fedora, Ubuntu/Debian y Arch llevan dos programas de terceros además de Confluo. Así se comprueba de dónde viene cada pieza:

| Pieza | Origen | Comprobación |
|---|---|---|
| Node.js 22.23.5 | Binario oficial de nodejs.org | SHA-256 contra el `SHASUMS256.txt` de nodejs.org antes de empaquetarlo. Va sin modificar. |
| rclone 1.76.1 | Compilado desde su código con Go | Cada módulo se verifica con **sum.golang.org**, el registro público de sumas de Go. Binario estático (`CGO_ENABLED=0`, `-trimpath`) y siempre con Go 1.26.0: compilado dos veces desde cero, con la caché vacía, dio el mismo binario byte a byte. Sin Go, se usa el binario oficial de rclone.org, comprobado con su `SHA256SUMS`. |
| Confluo | Este repositorio | Construcción **reproducible**: dos construcciones seguidas dan el mismo SHA-256 en los seis archivos publicados, y el .rpm ya no guarda el nombre del equipo que lo construye. En cada versión, GitHub Actions lo reconstruye todo desde cero en sus equipos y comprueba que el .tar.gz coincide con la suma del PKGBUILD del repositorio. Cualquiera puede reconstruirlos y compararlos con `SHA256SUMS`. |

rclone va incluido porque algunas distribuciones traen uno demasiado antiguo (Ubuntu 22.04: 1.53). Así Google Drive funciona igual en todas y no depende de cada distribución. `RCLONE_BIN` permite usar otro.

Cómo queda instalado:
- El servicio corre como el usuario de sistema `confluo`, sin shell ni privilegios, dentro del aislamiento de systemd (`ProtectSystem=strict`, sin capacidades, `NoNewPrivileges`, filtro de llamadas al sistema…). Solo puede escribir en `/var/lib/confluo`.
- `/etc/confluo` (700) y `confluo.env` (600) solo los lee root, porque pueden contener secretos. La base de datos, las claves y el código de configuración se crean con permisos 600 (`UMask=0077`).
- El modo escritorio solo escucha en `127.0.0.1` y, desde la 1.3.0, se abre sin contraseña solo para tu usuario (ver la sección siguiente). Desinstalar nunca borra los datos.

**Pruebas de los paquetes** (`packaging/test/run.sh`). Cada paquete se instala en un contenedor limpio y sin red de Fedora 43 y 45, Ubuntu 22.04, 24.04 y 26.04, Debian 12 y 13 y Arch Linux, más el portable en Debian 12. En la 1.3.0 se hacen entre 75 y 76 comprobaciones en cada uno, con **0 fallos**:
- integridad de lo instalado (`rpm -V`, `dpkg --verify`, `pacman -Qkk`) y permisos;
- que el servicio no corra como root;
- que el modo escritorio se abra sin contraseña con la clave de un solo uso, y que otro usuario del equipo (root, en la prueba) no pueda usarla;
- que el archivo subido quede cifrado en el disco y se descargue intacto;
- «Continuar con Google» en el servicio y conectar Google Drive en el escritorio, con el rclone incluido;
- reinstalación y desinstalación, conservando los datos.

En Ubuntu 24.04 también se probó la instalación con `apt` y se pasó **lintian**, el revisor de paquetes de Debian: 0 errores y 0 avisos. Hay excepciones documentadas en el paquete: el programa va en `/opt`, Node.js y rclone van sin modificar y la configuración tiene permisos estrictos. `systemd-analyze verify` no da avisos.

Estas pruebas encontraron un fallo: `confluo version` no mostraba nada 1 de cada 200 veces. Una tubería con `head` cortaba a rclone y `pipefail` cerraba el lanzador en silencio. Se corrigió sin tuberías, y la prueba ahora lo repite 300 veces.

## Modo sin inicio de sesión (versión 1.3.0)

En el modo escritorio, Confluo ya no pide usuario ni contraseña, y Google no sirve para entrar: solo se **conecta** como almacenamiento. Para que no haga falta contraseña sin abrirle la puerta a nadie más, la entrada se apoya en el propio sistema operativo. El lanzador (`confluo` o el menú de aplicaciones) abre el navegador con una clave de un solo uso, y el servidor la cambia por una sesión normal (`POST /api/auth/local`).

| Quién intenta entrar | Qué lo impide | Prueba |
|---|---|---|
| Otro dispositivo de la red | El modo solo se activa si Confluo escucha en `127.0.0.1`, `::1` o `localhost`; con otro `HOST` se ignora con un aviso y vuelve a pedir cuentas. La clave solo se acepta por una conexión del propio equipo, con un nombre de loopback y sin cabeceras de proxy (`X-Forwarded-For`, `Forwarded`…). | L1, L5 |
| Otro usuario del mismo equipo | La clave está en `.local-key`, con permisos 600 dentro de una carpeta 700: solo tu usuario la puede leer. En Linux, además, el servidor busca en `/proc/net/tcp` de qué usuario es la conexión y rechaza la de cualquier otro, aunque haya visto la clave (por ejemplo, en la lista de procesos mientras se abre el navegador). | L2, L10 y en los paquetes: root no puede entrar con la clave de otro usuario |
| Una web maliciosa abierta en tu navegador | Lo mismo que antes: cabecera anti-CSRF `X-Confluo` obligatoria, lista de nombres propios (DNS rebinding) y CSP estricta. Ninguna web puede leer el archivo de la clave ni la dirección de otra pestaña. | L5 |
| Alguien con una clave vieja | 32 bytes aleatorios, comparados en tiempo constante. Se gasta al usarla y cambia en cada arranque. Los intentos fallidos se limitan a 20 cada 10 minutos por usuario del sistema, así que otro usuario del equipo no puede gastarlos para bloquearte. La web la borra de la barra de direcciones nada más cargar, y si queda en el historial del navegador ya no sirve. | L6, L11 |
| Cuentas antiguas en la misma base de datos | Solo vale la sesión del dueño: la cuenta de administrador más antigua (si no hay ninguna activa, la más antigua pasa a serlo). Las sesiones y las claves de API de las demás cuentas se ignoran. | L8, L9 |
| Entrar con contraseña o con Google | Desactivado: registrarse, iniciar sesión, la verificación en dos pasos y «Continuar con Google» responden 403 `LOCAL_MODE`. | L3, L4 |

Sin contraseña no hay nada que confirmar, así que el modo local no pide «Confirma que eres tú». Quien pudiera saltarse esa pregunta ya está dentro de tu usuario del equipo y podría abrir Confluo desde el menú. No cambia nada más: los archivos se cifran (AES-256-GCM) antes de salir hacia Google, Google solo se conecta desde el propio equipo y por HTTPS, y su token se guarda cifrado. El modo servidor para la red (`confluo.service` o `HOST=0.0.0.0`) sigue con cuentas, contraseñas, aprobación de cuentas nuevas y verificación en dos pasos.

Las pruebas de los paquetes lo comprueban en cada distribución: la clave tiene permisos 600 y es del usuario, `confluo open` la entrega, root no puede usarla y el usuario entra una sola vez con ella, sin contraseña.

## Controles verificados (ya eran correctos)

- **IDOR:** un usuario no puede leer, descargar, renombrar, borrar, comprimir, compartir ni sincronizar archivos o cuentas de otro (devuelve 404/403).
- **Inyección SQL:** todas las consultas usan parámetros y el orden se elige de una lista blanca. `' OR 1=1 --` y `name; DROP TABLE` no tienen efecto.
- **XSS por archivos:** HTML, SVG, XML y JS nunca se sirven en línea. Se envían como `attachment` + `octet-stream`, con CSP `sandbox`.
- **Path traversal:** los nombres `..`, `.` y `../../etc/passwd` se rechazan o se neutralizan. El driver local tiene su propia guarda de rutas.
- **Interfaz web:** sin `innerHTML`, `eval` ni enlaces con URL controlada por el usuario. React escapa todo el contenido.
- **Permisos de editor:** no puede mover archivos fuera del drive del propietario, ni borrar, marcar con estrella ni compartir lo que no es suyo.
- **Secretos:** las credenciales de las cuentas se guardan cifradas (AES-256-GCM). Las contraseñas usan scrypt (N=2^14, r=8, p=5 desde la 1.2.1). Las sesiones y API keys se guardan solo como hash SHA-256. Las cookies son `httpOnly` y `SameSite=Lax`.

## Riesgos residuales y recomendaciones

1. ~~No hay verificación de correo~~ → **mitigado (D03)**: las cuentas nuevas necesitan la aprobación del administrador.
2. ~~DNS rebinding~~ → **resuelto (D05).**
3. **"Solo ver" es de buena fe.** Lo que un navegador puede mostrar también se puede capturar. No es DRM.
4. ~~La llave de los enlaces viaja en la URL~~ → **resuelto (D06).** Contrapartida: un enlace con contraseña incrustado en otra web (iframe) pide la contraseña, pero el navegador puede bloquear la cookie de terceros.
5. **El servidor ve los archivos sin cifrar mientras los procesa.** No es cifrado de extremo a extremo: quien controle el servidor y su clave puede leerlos. Protege frente a los proveedores y frente al robo del disco o de copias de seguridad, sobre todo si `ENCRYPTION_KEY` se define como variable de entorno en lugar de quedarse en `DATA_DIR`.
6. **`TRUST_PROXY`:** si lo activas sin un proxy delante, un atacante puede falsear su IP con `X-Forwarded-For` y esquivar los límites de intentos. Si usas un proxy, actívalo y haz que envíe `X-Forwarded-For` (ver la ronda 5).
7. **Los administradores** pueden apuntar cuentas a la red interna (por ejemplo, un MinIO local) a propósito.
8. **Despliega siempre detrás de HTTPS** (`PUBLIC_URL=https://…`) para activar cookies `Secure` y HSTS.
9. **Primer arranque:** crea la cuenta de administrador nada más instalar. El código de configuración solo aparece en el registro del servidor y en `DATA_DIR/.setup-code`; no lo compartas.
10. **Los paquetes no llevan firma OpenPGP.** Su integridad se apoya en el HTTPS de GitHub y en `SHA256SUMS`, así que compruébalos con `sha256sum -c SHA256SUMS --ignore-missing`. Quien controlara la cuenta de GitHub podría cambiar a la vez los paquetes y las sumas. Como la construcción es reproducible, se puede verificar reconstruyéndolos desde el código. Desde la 1.3.0, el workflow que los publica añade a cada archivo una atestación de procedencia de GitHub: `gh attestation verify archivo --repo Yesid-cib/confluo` comprueba que salió de ese workflow y de qué commit, aunque no si ese commit es de fiar.
11. **Modo sin inicio de sesión:** quien use tu usuario del equipo (o root) puede abrir Confluo, igual que puede abrir tus demás archivos. Bloquea la sesión del equipo cuando no estés y activa el cifrado de disco. La comprobación del usuario de cada conexión solo existe en Linux: en macOS y Windows (con `LOCAL_MODE=1`) protegen la clave y sus permisos.

## Cómo repetir la prueba

```bash
npm test          # 108 pruebas: 18 funcionales, 67 de seguridad, 12 de Google Drive (5 de ellas de seguridad) y 11 del modo sin inicio de sesión
npm audit         # 0 vulnerabilidades
packaging/build.sh && packaging/arch/build-in-container.sh && packaging/test/run.sh   # paquetes de Linux
```
