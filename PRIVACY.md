# Privacy / Privacidad

**English:** This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. Dico PC Suite works on the local computer: it does not collect personal data, usage statistics or telemetry, and it has no accounts or servers of its own.

Network access only happens when the user asks for it:
- **Drivers → Search for updates:** the model of the graphics card / device is sent to NVIDIA (nvidia.com) and to the Microsoft Update Catalog (catalog.update.microsoft.com) to look up the latest driver, and the driver is downloaded from there if the user chooses to install it.
- **Programs → Update:** Windows' own `winget` tool is used, which talks to Microsoft's repositories.
- **Sensors → Install PawnIO:** the PawnIO driver installer is downloaded from its official GitHub release.
- Links to manufacturers' support pages open in the user's browser.

**Español:** Este programa no envía información a otros sistemas de la red salvo que el usuario, o quien lo instala o usa, lo pida expresamente. Dico PC Suite trabaja en la computadora local: no junta datos personales, estadísticas de uso ni telemetría, y no tiene cuentas ni servidores propios.

Solo usa la red cuando el usuario lo pide:
- **Drivers → Buscar actualizaciones:** manda el modelo de la placa de video o del dispositivo a NVIDIA (nvidia.com) y al Catálogo de Microsoft Update (catalog.update.microsoft.com) para buscar el driver más nuevo, y lo descarga de ahí si el usuario elige instalarlo.
- **Programas → Actualizar:** usa la herramienta `winget` de Windows, que consulta los repositorios de Microsoft.
- **Sensores → Instalar PawnIO:** descarga el instalador del driver PawnIO desde su publicación oficial en GitHub.
- Los enlaces a páginas de soporte de fabricantes se abren en el navegador del usuario.

Third-party components / Componentes de terceros: Electron (MIT), LibreHardwareMonitorLib (MPL-2.0), HidSharp (Apache-2.0). None of them sends data on its own in this program / Ninguno envía datos por su cuenta en este programa.
