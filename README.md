# MultiPointFull

Sistema de **Punto de Venta (PDV)** para abarrotes, tiendas y minimercados, reescrito desde cero en **Rust** con las mismas funciones que el original *Abarrotes Punto de Venta* (ver `ANALISIS.md`).

**Versión actual: 2.2.0**

| Cómo usarlo | Dónde | Almacenamiento |
|---|---|---|
| **Web (sin instalar)** | https://jzgapps.github.io/multipointfull/ | `localStorage` del navegador |
| **Windows (escritorio/servidor)** | `.exe` del [Release](https://github.com/jzgapps/multipointfull/releases) | **MySQL / MariaDB** (local o remota) |

El frontend detecta solo si hay servidor (`/api/health`): si responde, usa la API; si no, trabaja en el navegador. **Un mismo código, dos formas de usarlo.**

---

## Qué puede hacer

- **Venta**: búsqueda por código de barras / nombre, carritos abiertos en pestañas, descuentos, notas de venta, cobro con cambio e impresión de ticket. **Si el código escaneado no está en la base de datos, se ofrece crearlo al momento desde el ticket**.
- **Venta a crédito**: cobro con método *Crédito* (requiere cliente), **abono inicial** en el mismo momento de la venta y saldo por cliente; abonos posteriores y cargos extra desde el módulo de Clientes.
- **Cotizaciones**: guardar el carrito como cotización sin descontar inventario ni tocar la caja, y convertirla en venta con un clic desde el historial.
- **Productos / Departamentos**: catálogo con costo, precio, IVA, stock, unidad y stock mínimo. **Alta masiva por CSV** con plantilla descargable y validación fila por fila, y **exportación a CSV** con la misma estructura.
- **Clientes**: NIT, datos de contacto, límite de crédito, saldo, historial y **alta masiva / exportación por CSV**.
- **Inventario**: entradas, salidas y ajustes; alertas de stock mínimo; **movimientos exportables a CSV**.
- **Compras / Proveedores**: recepción con entrada automática a inventario e **historial exportable a CSV**.
- **Caja**: apertura con fondo inicial, ventas por método de pago (efectivo, tarjeta, otro y crédito) y corte con esperado vs. contado.
- **Reportes**: ventas por período y departamento, productos más vendidos, inventario valorizado y utilidades.
- **Facturación**: simulador de factura electrónica colombiana (XML DIAN con CUFE — *sin timbrado, sin valor fiscal*). **Las facturas emitidas se pueden ver en pantalla, imprimir o guardar como PDF**, descargar su XML y **exportar su listado a CSV**.
- **Usuarios**: roles `admin`, `supervisor`, `vendedor`, `cajero` con permisos por módulo.
- **Dispositivos** (solo modo servidor): báscula por puerto serie e impresión ESC/POS.
- **Configuración**: datos fiscales, encabezado/pie del ticket, exportar/importar respaldo JSON (y respaldo automático diario en el servidor).
- **Configuración avanzada** (solo servidor, con contraseña): cambiar la base de datos del sistema (local o en la nube).
- **Aplicación de escritorio** (Windows): ventana nativa con Tauri + WebView2 que lleva el sistema completo dentro (misma BD, impresión y báscula). Al exportar (CSV/JSON/XML) se elige la carpeta de destino y se pregunta si se abre el archivo o la carpeta. En la versión web el navegador gestiona la descarga y solo se informa que se guardó.

## Instalación en Windows

Al abrir cualquiera de los dos `.exe` (servidor o escritorio) se ejecuta primero el
verificador `setup\req-check.ps1`: comprueba MariaDB (root/multipoint en el puerto 3306),
la base de datos `multipointfull`, WebView2 y Visual C++ 2015-2022. Si falta algo abre un
menú que lo instala (WinGet) y configura; el programa solo arranca cuando todo está en verde.

```powershell
# 1) Crear la base de datos y el usuario (una sola vez; también desde el verificador)
pwsh scripts/setup-db.ps1          # crea BD multipointfull + usuario multipoint

# 2) Compilar (o descargar el .exe del Release)
cd server
cargo build --release

# 3) Ejecutar
.\target\release\multipoint-server.exe
# Se abre en http://localhost:8080  (MP_PORT cambia el puerto, MP_DB la URL de la BD)
```

El servidor crea las tablas automáticamente al arrancar y, si la BD está vacía, siembra datos de ejemplo (usuario `admin` / `admin`). Lee la configuración de `multipoint.conf` junto al `.exe`. Para saltar el verificador (desarrollo/pruebas) define `MP_SKIP_REQ=1`.


## Versión web (GitHub Pages)

Abre la URL de Pages, inicia sesión con `admin` / `admin` y trabaja en el navegador. Los datos viven en el navegador de esa computadora: usa la **Configuración → Respaldo** para exportarlos.

## Compilar el frontend

No hay paso de compilación: `index.html`, `styles.css` y `app.js` son los archivos finales. El servidor los embebe en el `.exe` con `include_str!` (con fallback a disco en desarrollo).

## API (resumen)

`/api/health`, `/api/auth/{login,logout,me}`, CRUD genérico `GET|POST /api/{recurso}` y `PUT|DELETE /api/{recurso}/{id}`
con recursos: `users, departments, products, inventory_movements, registers, tickets, customers, customer_payments, suppliers, purchases, invoices`.

Especiales: `POST /api/tickets {ticket,lines}` (cierra venta ⇒ descuenta stock), `POST /api/purchases {purchase,lines}` (⇒ incrementa stock), `GET /api/reports/sales`, `GET|PUT /api/config`, `GET /api/scale`, `POST /api/print`.

## Estructura

```
/ index.html, styles.css, app.js     ← GitHub Pages (modo localStorage)
/ seed.json                         ← datos semilla (servidor y web)
/ AGENTS.md, MEMORY.md, ANALISIS.md, README.md
/ docs/Guia-de-Usuario-MultiPoint.pdf
/ setup/req-check.ps1               ← verificador de requisitos (embebido en los .exe)
/ scripts/setup-db.ps1               ← BD + usuario MariaDB/MySQL
/ server/ Cargo.toml, schema.sql, src/{main,db,api}.rs
```

## Versiones

- **v1.0.0** — primera versión: POS completo + facturación simulada.
- **v1.1.0** — localización Colombia: NIT, IVA 19 %, `es-CO`/COP, factura DIAN simulada con CUFE, regímenes y tipos de operación colombianos.
- **v1.1.1** — venta a crédito con abono, cotizaciones, notas de venta en el ticket, facturas en PDF (ver/imprimir/guardar), alta masiva de productos y clientes por CSV.
- **v1.1.2** — **exportación a CSV** de productos, clientes, facturas, compras e inventario (productos/clientes con la misma estructura que las plantillas); **icono propio** para el `.exe` (icono verde con “M”) y favicon del sitio web.
- **v1.1.3** — configuración avanzada del sistema.
- **v1.1.4** — alta rápida de productos desde la venta.
- **v1.2.0** — aplicación de escritorio nativa para Windows (Tauri).
- **v1.2.1** — al exportar desde el escritorio se elige la carpeta y se pregunta si abrir archivo/carpeta; en web solo se indica que se guardó.
- **v1.2.2** — cuadro de diálogo al exportar con texto "Se guardó el archivo en la carpeta [ubicacion]. ¿Que desea hacer?" y botones "Abrir archivo", "Abrir carpeta", "Cancelar".
- **v1.3.0** — versión mostrada en la pantalla de login y en la barra superior (usuario), en web y escritorio.
- **v1.3.1** — importación de respaldo JSON cierra sesión y recarga para insertar los cambios completamente.
- **v1.3.2** — login en modo web acepta usuarios importados del servidor (hash bcrypt) y normaliza usernames al importar respaldo; corrige "no se puede entrar" tras importar de .exe a web.
- **v1.3.3** — en Venta se puede cargar el cliente escribiendo su NIT/cédula en el campo junto al select (Enter, ignora puntos y guiones, con lista de coincidencias) y con **F3** para enfocar el campo; las opciones del select muestran el NIT.
- **v1.3.4** - modal "Acerca de" (icono, autor Jeyson Zuñiga/JZG Apps, correo, GitHub, versión y aviso legal) accesible desde el login y desde la barra superior; los .exe ya no abren ventana de consola y llevan Editor (CompanyName) y copyright en sus propiedades.
- **v2.0.0** - verificador de requisitos antes de arrancar (servidor y escritorio): instala MariaDB Server por WinGet, configura root/multipoint en el puerto 3306, crea la BD con `setup-db.ps1` (bloqueado hasta configurar MariaDB), instala WebView2 y Visual C++ 2015-2022 x64. Sin Node.js ni tcpReceiverServer.
- **v2.0.1** - verificador mejorado: banner nuevo, inicializa el servicio MariaDB si hace falta (`mariadb-install-db.exe`), comprueba de verdad que la BD existe y exige la variable Machine `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` además del runtime.
- **v2.0.2** - datos semilla unificados en `seed.json` (10 productos con precios en COP y las mismas 6 categorías) para servidor y web; la interfaz dice **Categoría** en vez de "Departamento"; scripts `setup-db.ps1` y `req-check.ps1` actualizados; enlace "Acerca de" centrado en el login.
- **v2.1.0** - alta rápida de clientes desde la venta: con un NIT/cédula que no existe, **Enter** en el campo de cliente abre el modal "Nuevo cliente" con el documento precargado; al guardar, el cliente queda seleccionado en el ticket y el foco vuelve al código de producto.
- **v2.2.0** - cobro más rápido: **Enter** confirma el cobro con el método seleccionado (Efectivo por defecto) y, en la ventana "Venta cobrada", **Nueva venta** queda activa para empezar otro ticket con Enter; al elegir **Facturar** el ticket se limpia igual que con Nueva venta, así al volver a Venta no queda la venta anterior. Guía de usuario con la sección **Cómo empezar** reescrita paso a paso (instalador, Administrador de requisitos y primer ingreso).

## Licencia

Uso educativo/personal.
