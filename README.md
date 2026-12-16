# Dico PC Suite

**Free, open-source PC cleaning and maintenance suite for Windows 10/11** — junk files, privacy traces, leftover registry entries of uninstalled programs, uninstaller, disk tools, drivers, Windows repair, file unlocker, hardware monitor and backups. Everything is shown before it is deleted, and everything that is removed is backed up first (`.reg` files or moved folders).

**Suite gratuita y de código abierto para limpiar y mantener Windows 10/11.** Todo se muestra antes de borrarlo y todo lo que se borra queda respaldado.

- **Download / Descarga:** [Releases](../../releases/latest) — `DicoPCSuite-Setup-<version>.exe` (installer) or `DicoPCSuite-Portable-<version>.exe`.
- **License / Licencia:** [MIT](LICENSE) — © 2026 Fernando Montouliu.
- **Privacy / Privacidad:** [PRIVACY.md](PRIVACY.md) — this program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.
- **System changes / Cambios en el sistema:** the app requires administrator rights; every cleaning, registry or repair action is listed and must be confirmed by the user before it runs, and what is removed is backed up first (`.reg` export or moved folder). The installer includes an uninstaller (Settings → Apps).

## Unsigned binaries / Programa sin firma digital

Release binaries are **not code-signed**. They are built automatically by [GitHub Actions](.github/workflows/build.yml) from the public source code in this repository.

Because they are unsigned, Windows may show warnings:

- **SmartScreen** ("Windows protected your PC"): click **More info** → **Run anyway**.
- **Smart App Control**: if it is turned on, Windows blocks unsigned programs and Dico PC Suite will not run on that PC.
- **Antivirus**: some engines may flag it as a false positive. Please report it to your antivirus vendor as a false positive.

**Las versiones publicadas no tienen firma digital.** Se compilan automáticamente con GitHub Actions a partir del código público de este repositorio. Por eso Windows puede mostrar avisos:

- **SmartScreen** ("Windows protegió su PC"): tocar **Más información** → **Ejecutar de todas formas**.
- **Control inteligente de aplicaciones**: si está activado, Windows bloquea los programas sin firma y Dico PC Suite no se podrá abrir en esa PC.
- **Antivirus**: algunos pueden marcarlo como falso positivo. Conviene reportarlo como falso positivo al fabricante del antivirus.

---

## Limpiador Dico (descripción original)

Un limpiador propio para Windows 10/11 que junta en una sola app lo que usas de **Advanced SystemCare** y de **Revo Uninstaller**: barrer privacidad, limpiar el registro y los restos de programas desinstalados, y limpiar archivos basura, incluida la carpeta **%TEMP%**. La interfaz es oscura, con un cristal 3D que gira y reacciona: se acelera al analizar, absorbe las partículas al limpiar y cambia a verde al terminar.

## Cómo abrirlo

1. Instala **Node.js LTS** desde https://nodejs.org (solo una vez).
2. Descomprime el zip en una carpeta, por ejemplo `C:\Code\limpiador-dico`.
3. Haz doble clic en **`abrir-limpiador.cmd`**. Pide permisos de administrador, instala lo necesario la primera vez (tarda un par de minutos) y abre la app.

Para tener un `.exe` normal, haz doble clic en **`crear-instalador.cmd`**. En la carpeta `dist\` aparecen un instalador y una versión portable que ya se abren como administrador.

Desde una terminal también funciona: `npm install`, luego `npm start` (abre la terminal como administrador) o `npm run dist`.

## Qué hace

**Nada se borra sin verlo antes.** Cada categoría se despliega y muestra las carpetas exactas, cuántos archivos hay y cuánto pesan, y la lista de archivos con un botón *Mostrar* que los abre en el Explorador. Cada limpieza guarda un registro de texto con cada archivo borrado u omitido en `Documentos\LimpiadorDico\Registros`.

### Diagnóstico y optimización
Pulsa **Analizar** y en unos segundos revisa, sin cambiar nada:
- **Tu equipo:** procesador, cada módulo de RAM con la velocidad a la que va y la que admite (lee el modelo, por ejemplo `KF3200…` → 3200 MHz), las gráficas y cuál maneja la pantalla, el monitor y su resolución máxima, la salud de los discos y el espacio libre.
- **Estabilidad de los últimos 30 días:** pantallazos azules con su código explicado, apagados inesperados, errores de hardware (WHEA), errores de disco (separa los de un pendrive USB de los discos internos), programas y servicios que se cerraron solos, el índice de estabilidad de Windows y el resultado de la última prueba de memoria.
- **Software:** plan de energía, lo que más memoria y procesador usa, y cuánto lleva encendido.
- **Puntos de restauración:** cuántos hay, cuánto espacio tienen en C: y si Windows los está borrando por falta de espacio.

Después propone **optimizaciones con casilla** (cada una dice cuánto libera y cómo se deshace): quitar el archivo de hibernación, borrar `Windows.old` con el liberador de Windows, vaciar cachés de programación (npm, Gradle, pip, Yarn, pnpm), quitar Enlace Móvil, Widgets y la búsqueda web de Bing, desactivar el servicio de la gráfica Intel si no maneja ninguna pantalla, activar los volcados de pantallazos, programar la prueba de memoria para el próximo reinicio, activar la **programación de GPU acelerada por hardware** (en gráficas NVIDIA, AMD o Intel Arc; viene marcada en RTX 20 o más nuevas, RX 6000 o más nuevas y Arc) y **dar más espacio a los puntos de restauración** (sube el límite al 8 % de C:, sin borrar nada).

Si la pantalla está a menos resolución de la que admite el monitor, aparece un aviso con los pasos para corregirlo. Todo se aplica en oculto y queda en un registro `optimizar-<fecha>.txt`.

Lo que solo se cambia en la BIOS (subir la RAM a su velocidad, apagar la gráfica integrada) **no se toca**: aparece como recomendación con los pasos exactos.

### Reparar Windows
Las herramientas de reparación de Windows, una tras otra, sin abrir consolas y mostrando el avance en vivo:
- **Imagen de Windows (DISM):** `DISM /Online /Cleanup-Image /RestoreHealth`, repara la copia interna de Windows desde Windows Update. Viene marcada.
- **Archivos del sistema (SFC):** `sfc /scannow`. Siempre corre después de DISM. Lee `CBS.log` para decir si reparó algo o si quedaron archivos sin reparar. Viene marcada.
- **Revisar el disco C: (chkdsk /scan):** busca y corrige errores sin reiniciar; si hace falta más, lo avisa. Viene marcada.
- **Reiniciar Windows Update** (desmarcada): detiene sus servicios y **renombra** `SoftwareDistribution` y `catroot2` a `*.dico-<fecha>` (no las borra).
- **Reiniciar la red** (desmarcada): guarda antes la configuración (`netsh -c interface dump`) en `Respaldos\reparar-<fecha>\red-antes.txt`; después vacía el DNS y reinicia Winsock e IP. Se pierden las IP fijas (se recuperan con `netsh -f` y ese archivo).
- **Caché de iconos y miniaturas** (desmarcada): cierra el Explorador, **mueve** `iconcache_*.db` y `thumbcache_*.db` a `Respaldos\reparar-<fecha>\iconos` y lo vuelve a abrir.

Antes crea un punto de restauración (opcional). Todo queda en `Registros\reparar-<fecha>.txt` y, si algo pide reiniciar, aparece el botón **Reiniciar ahora** (avisa y espera 10 segundos). El trabajo lo hace `src\ps\repair-run.ps1`.

### Desbloquear archivos
Para cuando Windows dice que un archivo "está en uso" y no deja borrarlo, moverlo ni renombrarlo (lo que hacía el viejo Unlocker):
- Se elige un archivo o una carpeta (botones o arrastrando) y Dico muestra **qué programas lo tienen abierto**. Usa el Administrador de reinicio de Windows (`rstrtmgr.dll`), lo mismo que PowerToys File Locksmith. En carpetas revisa hasta 5000 archivos sin seguir enlaces. Lo hace `src\ps\unlock-scan.ps1` (solo lee).
- **Cerrar y liberar** pide confirmación y cierra los marcados: primero les pide cerrarse como la X de la ventana y, si no responden en ~4 s, los cierra a la fuerza. El Explorador se cierra y se vuelve a abrir solo.
- Servicios, procesos de Windows, el antivirus y el propio Dico **no se cierran**: salen desmarcados con el aviso de que se liberan reiniciando el PC.
- **Mandar a la Papelera** solo se activa cuando nada lo tiene abierto, y nunca borra definitivo (mismas protecciones que el Buscador). Lógica en `src\core\unlock.js`.

### Monitor en vivo
Medidores que se actualizan cada segundo: temperatura, velocidad y uso del procesador, temperatura de la gráfica y RAM en uso, más el detalle de cada núcleo, la placa base (temperaturas y RPM de cada ventilador), la tarjeta gráfica y los discos. **Solo lee**: nunca cambia los ventiladores (para eso, la curva Smart Fan de la BIOS). Usa LibreHardwareMonitorLib desde un pequeño programa auxiliar (`sensores\`, compilado en `src\bin\sensores`). La temperatura del procesador y los sensores de la placa necesitan el controlador gratuito **PawnIO**: la app ofrece instalarlo (descarga la versión oficial, comprueba su firma digital y abre su instalador); sin él se ve igual la gráfica, los discos, la RAM y la velocidad media.

### Archivos basura
- **Carpetas conocidas (como ASC):** `%TEMP%`, `C:\Windows\Temp`, papelera, descargas de Windows Update, Optimización de distribución, volcados de memoria, informes de errores (WER), logs de Windows de más de 7 días, fragmentos de Chkdsk, cachés de sombreadores (DirectX, NVIDIA, AMD), INetCache, miniaturas, y cachés de Discord, Teams, Spotify y Steam.
- **Búsqueda en todo el disco (como Revo):** recorre las unidades elegidas buscando `*.tmp`, `*.temp`, `*.old`, `*.gid`, `*.$$$`, `*.dmp`, `thumbs.db` y el resto de patrones de Revo.
- **Exclusiones editables** con las 30 reglas de Revo más algunas extra (`WinSxS`, `Windows\Installer`, `node_modules`, `.git`…).
- **Ignora los archivos modificados en las últimas 24 horas**, en todas las categorías, para no romper instalaciones en curso. Lo cambias arriba a la derecha o en Ajustes.
- Si un archivo aparece en dos categorías, se cuenta una sola vez.
- El Prefetch antiguo aparece desmarcado porque no acelera nada.

### Privacidad
- Chrome, Edge, Brave, Vivaldi y Opera (todos los perfiles): caché, historial y descargas, y cookies. Las pestañas de la última sesión aparecen desmarcadas.
- Firefox: caché, cookies e historial de formularios. El historial de Firefox no se toca porque vive en el mismo archivo que tus marcadores.
- Windows: documentos recientes, listas de accesos de la barra de tareas, historial de Ejecutar, rutas y búsquedas del Explorador, historial y **última carpeta** de los cuadros Abrir/Guardar, **última clave abierta en Regedit**, recientes de Paint y WordPad, portapapeles y caché DNS.
- **Documentos recientes de Office**: Word, Excel, PowerPoint y Access, incluida la cuenta de Microsoft 365.
- **Programas más usados del menú Inicio (UserAssist)**: aparece desmarcado.
- **Borrar espacio libre (como el Evidence Remover de Revo):** sobrescribe el espacio libre con `cipher /w` para que lo borrado no se pueda recuperar. Aparece desmarcado porque puede tardar más de una hora.
- **Nunca** borra contraseñas, marcadores ni datos de autocompletar.
- Si un navegador está abierto, la app lo avisa y ofrece cerrarlo antes de limpiar.

### Registro y restos de programas
Solo busca cosas que apuntan a programas o archivos que ya no existen:
- **Carpetas de programas desinstalados (como Revo):** carpetas en Program Files y Program Files (x86), en sus `Common Files` (siempre desmarcadas, y nunca plugins VST ni componentes compartidos), ProgramData y AppData que ningún programa instalado, servicio ni app de la Tienda usa, que no tienen nada abierto y que no se modificaron en los últimos 30 días. Las de AppData y ProgramData salen desmarcadas salvo que lleven más de 6 meses sin usarse. Las de Program Files que ya no tienen ningún `.exe`, `.dll` ni `.sys` adentro salen como **seguro**.
- **Restos en el registro:** claves de `HKCU\Software`, `HKLM\SOFTWARE` y `WOW6432Node` sin programa, carpeta ni ruta viva detrás.
  - Las rutas a carpetas genéricas (`C:\`, Windows, Program Files, Documentos, Escritorio…) no cuentan como "en uso".
  - Si la carpeta del mismo nombre también es un resto, ya no protege a la clave.
  - Las claves grandes se revisan enteras (hasta 5000 valores) en vez de saltarse.
  - Una clave cuyas rutas apuntan todas a archivos que ya no existen sale como **probable**.
- **Subclaves por producto:** si la clave de una marca sigue en uso, se revisa cada subclave (por ejemplo `Samsung\SmartSwitchPCApp` sin Smart Switch instalado). Las de drivers (`USB_DRIVER`…) se dejan si hay drivers de esa marca; los nombres genéricos (`Device Settings`, `Common`…) y las de marcas con un programa todavía instalado salen desmarcadas.
- **Fabricantes de drivers** (Samsung, Dolby, Asus…): se revisan solo si no queda ningún driver suyo instalado, y siempre desmarcados.
- Entradas de "Programas instalados" cuyo desinstalador ya no existe.
- Rutas de aplicación, elementos de inicio, DLL compartidas y entradas "Abrir con" rotas, y registros de compatibilidad de programas eliminados.

Cada hallazgo lleva una etiqueta: **seguro**, **probable** o **revisar** (este último viene desmarcado).

**Claves que nunca toca:** la lista negra de Revo (`Classes`, `CLSID`, `SYSTEM`, `Shell`, `MountPoints2`, activación de Windows, `Rpc`, `SideBySide`, `MuiCache`…) más lo arriesgado que borra ASC (certificados del sistema, teclado e IME, `Installer\UserData`, firewall). La lista se puede editar en Ajustes.

**Respaldo y deshacer:**
- Antes de limpiar se crea un **punto de restauración de Windows** (opcional; Windows solo permite uno cada 24 horas).
- Cada clave se exporta a `.reg` y cada carpeta se **mueve** (no se borra) a `Documentos\LimpiadorDico\Respaldos\registro-<fecha>`.
- Para deshacer, entra en **Respaldos** y pulsa *Restaurar*. Cuando compruebes que todo funciona, pulsa *Eliminar* para liberar el espacio de las carpetas guardadas.

## Herramientas traídas de DeepClean (v1.8.0)

DeepClean (la app aparte en PowerShell) quedó integrado aquí, con el mismo diseño:

- **Desinstalar programas:** abre el desinstalador del programa y, cuando termina, busca sus restos en el registro, en las carpetas, en los accesos directos, en el inicio automático, en los servicios y en las tareas programadas. Los nombres de los demás programas instalados nunca se tocan. Antes crea un punto de restauración (opcional). Las claves se exportan a `.reg` en `Respaldos\desinstalar-<fecha>` (se restauran desde **Respaldos**) y las carpetas y archivos van a la Papelera. La pestaña **Apps de Windows** desinstala apps de la Microsoft Store; las esenciales del sistema quedan ocultas.
- **Duplicados:** copias exactas por contenido (tamaño + SHA-256). Saltea carpetas del sistema y de programas o proyectos (`node_modules`, `.git`, carpetas con `package.json` o `.dll`). *Marcar copias* deja sin marcar la más reciente (o la más antigua) de cada grupo. Por defecto borra a la Papelera.
- **Buscador en discos, dentro de los archivos (v2.4.0):** con *Buscar también dentro de los archivos* y Enter, abre los archivos y busca las palabras en su texto: PDF, Word, Excel, PowerPoint, LibreOffice, `.rtf`, `.txt` y otros textos. No distingue mayúsculas ni acentos; varias palabras = tienen que estar todas; entre comillas = frase exacta. Se puede limitar a una carpeta; en discos enteros saltea Windows, programas, `AppData`, `node_modules` y `.git`. No lee PDF escaneados, archivos con contraseña ni los que están solo en la nube (para no descargarlos). En los `.xls` viejos no encuentra números. Solo lee, en esta PC. Lógica en `src\core\content.js`; los PDF se leen con pdf.js (Mozilla, licencia Apache 2.0).
- **Buscar imágenes:** miniaturas de las imágenes de un disco o carpeta (hasta 5000), ocultando iconos de hasta 256×256. Doble clic para abrir.
- **Copiar y respaldar:** copia con `robocopy` solo lo nuevo o modificado. *Espejo exacto* además borra en el destino lo que ya no está en el origen (nunca borra las copias de Windows que haya en el destino). *Analizar* muestra qué se copiará sin tocar nada. Cada copia deja un registro en `Registros\copia-<fecha>.txt`.
- **Puntos y copias:** las instantáneas de Windows (puntos de restauración y versiones anteriores) por disco, cuánto ocupan, dejar solo las más recientes y limitar su espacio; y las copias de "Copias de seguridad y restauración" e imágenes del sistema guardadas en los discos, para conservar solo las más recientes de cada equipo o hacer una copia ahora.

## Ajustes y reglas editables

En la pantalla **Ajustes** puedes cambiar las unidades donde buscar, los patrones de basura, las exclusiones y las horas que se ignoran. Los cambios se guardan en `Documentos\LimpiadorDico\ajustes.json`.

Las reglas de carpetas conocidas son archivos JSON legibles, a diferencia de la base cifrada de ASC. Están en `src\rules\`:
- `junk.json`: cada regla tiene rutas (admiten `%VARIABLES%` y `*` en carpetas), un patrón de archivo (`*.log;*.etl`), si es recursiva, una antigüedad mínima y si se marca por defecto.
- `privacy.json`: navegadores, plantillas de qué borrar en cada perfil y rastros de Windows y Office.
- `scan.json`: valores por defecto de Ajustes (patrones, exclusiones y claves intocables de Revo).

Ejemplo para añadir una carpeta propia en `junk.json`:
```json
{ "id": "mis-logs", "name": "Logs de mi programa", "desc": "Archivos .log viejos", "default": true, "minAgeDays": 7,
  "targets": [{ "path": "%LOCALAPPDATA%\\MiPrograma\\logs", "pattern": "*.log" }] }
```

## Estructura

```
src/main.js            ventana de Electron y canales con la interfaz
src/core/cleaner.js    basura y privacidad: escanear, mostrar, borrar y escribir el registro
src/core/engine.js     motor de reglas (variables, comodines, exclusiones, antigüedad)
src/core/registry.js   restos: escaneo, limpieza con respaldo, punto de restauración y deshacer
src/core/settings.js   ajustes del usuario
src/core/sensors.js    monitor en vivo: lanza el lector de sensores y reenvía las lecturas
src/core/optimize.js   diagnóstico: arma las recomendaciones y aplica las optimizaciones marcadas
src/ps/*.ps1           escaneo y limpieza del registro y búsqueda de carpetas huérfanas (PowerShell)
src/rules/*.json       reglas editables
src/renderer/          interfaz (HTML/CSS) y escena 3D con Three.js
```

## Notas

- Ejecútalo como administrador. Sin permisos, las zonas del sistema (`C:\Windows\Temp`, Windows Update, `HKLM`, Program Files) se omiten y la app lo avisa.
- Los archivos en uso no se pueden borrar: se cuentan como omitidos.
- La búsqueda en todo el disco tarda más que el resto. Puedes desactivarla en Ajustes.
- Para probar **Registro y restos** sin borrar nada: `probar-registro.cmd`. Deja `prueba-registro.txt` con lo encontrado y una sección `omitida` que explica por qué se saltó cada clave o carpeta.
- Se probó la interfaz con datos simulados y se revisó la sintaxis de los scripts. El análisis y la limpieza reales solo pueden probarse en Windows, así que la primera vez revisa lo que encuentra antes de limpiar, sobre todo en **Registro y restos**.
