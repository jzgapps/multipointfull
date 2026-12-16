# MEMORY.md — MultiPointFull

## Qué es
Reescritura completa en **Rust** del POS "Abarrotes Punto de Venta" v2.12 (Delphi + Firebird, `C:\Program Files (x86)\AbarrotesPDV`), con:
- **Versión web** (SPA vanilla, almacenamiento `localStorage`) publicada en GitHub Pages desde la raíz del repo `jzgapps/multipointfull`.
- **Versión servidor** (`server/` → `Abarrotes.exe`/`multipoint.exe`): Axum + SQLx + MySQL/MariaDB configurable (local o remota), control de usuarios con sesiones.
- Módulos: Venta (tickets abiertos, descuentos, historial/devolución de tickets), Productos/Departamentos, Inventario (movimientos + reporte valorizado), Clientes (NIT, abonos/crédito), Compras/Proveedores, Caja (apertura/corte), Reportes, Facturación (SIMULADOR de factura electrónica DIAN con CUFE, sin timbrado), Usuarios (roles), Configuración (datos fiscales, respaldo export/import + automático diario en servidor), Báscula serie (solo servidor, con diagnóstico de puertos) e impresión ESC/POS (navegador + endpoint servidor).

## Estructura
```
/ index.html, styles.css, app.js   ← GitHub Pages (modo localStorage)
/ AGENTS.md, MEMORY.md, ANALISIS.md, README.md
/ server/  Cargo.toml, src/{main.rs,db.rs,api.rs,static_files.rs?}, schema.sql
/ scripts/ setup-db.ps1 (BD multipointfull + usuario multipoint)
```

## Decisiones / trampas
- Facturación: **simulador de factura electrónica colombiana** (XML DIAN de muestra con CUFE, marcado "NO FISCAL"); no se replica timbrado real (el original usaba Eleventa/SAT).
- Báscula serie solo en modo servidor (la web no tiene acceso a COM); impresión térmica vía `window.print()` en ambos modos + `/api/print` (ESC/POS por serie) en servidor.
- Reportes calculados en el cliente a partir de tickets (no agregados SQL): límite para catálogos muy grandes (`shortcut:` en código).
- Frontend embebido en el .exe con `include_str!` + fallback a disco (permite editar HTML sin recompilar en dev).
- sqlx 0.8 con `default-features=false` (runtime-tokio, tls-none, mysql); queries en runtime (sin macros) para no requerir DATABASE_URL en build.
- La app original está protegida/parcheada (solo 2 imports PE, resources no file-backed): el inventario de funciones salió de strings (.pas/DFM), ejecución real y esquema FDB, no de descompilación.

## Historial de cambios
- 2026-12-04: Análisis inverso de Abarrotes.exe (ejecución, asistente, capturas, PE imports REA `ev_40a779c8...`, strings, FDB). Alcance definido con el usuario (núcleo POS completo, simulador de factura, impresora+báscula solo escritorio, usuario `multipoint`, repo público + Pages).
- 2026-12-04: Proyecto creado: AGENTS.md, MEMORY.md, ANALISIS.md.
- 2026-12-04: Servidor Rust completo (`server/src/{main,db,api}.rs`, 16 tablas en `schema.sql`). Compila (`cargo build --release`, exe 3.5 MB).
- 2026-12-04: `scripts/setup-db.ps1` ejecutado: BD `multipointfull` + usuario `multipoint` (contraseña generada, guardada en `server/multipoint.conf`). ⚠ Usar cliente **MariaDB** (`C:\Program Files\MariaDB 13.0\bin\mariadb.exe`): el cliente mysql 8.4 falla con `auth_gssapi_client`.
- 2026-12-04: Frontend SPA (`index.html`, `styles.css`, `app.js`) con 10 vistas.
- 2026-12-04: **Pruebas end-to-end servidor (puerto 8081)**: health/login/CRUD ✓, venta cierra ticket y descuenta stock (48→46) ✓, compra incrementa stock (→56) ✓, movimientos ✓, reportes ✓, config ✓. UI en navegador: login, venta con apertura de caja y cobro (ticket #2), las 10 vistas sin errores ✓.
- 2026-12-04: **Pruebas modo web (localStorage)** via http.server sin API: login admin/admin, venta guarda ticket #1, stock 36→35, movimiento registrado ✓.
- 2026-12-04: Puerto con fallback (8080→8089): si algo ya responde en el puerto, el servidor salta al siguiente (probado: 8080 ocupado por python → arrancó en 8081) ✓.
- 2026-12-04: **Repo público `jzgapps/multipointfull`** creado y empujado (rama `main`, 15 archivos, commit `4ce1b0d`).
- 2026-12-04: **GitHub Pages activo**: https://jzgapps.github.io/multipointfull/ → probado en navegador: modo web/localStorage, login admin/admin, vista Venta ✓.
- 2026-12-04: **Release v1.0.0** publicado: https://github.com/jzgapps/multipointfull/releases/tag/v1.0.0 con `MultiPointFull-v1.0.0-win-x86_64.exe` (3.5 MB) + `scripts/setup-db.ps1`.
- 2026-12-05: **Localización a Colombia (v1.1.0)**: NIT en vez de RFC (customers/config/tickets), IVA 19% (antes 16), `es-CO`/COP, factura electrónica **DIAN simulada con CUFE** (antes CFDI/SAT/UUID), tipos de operación y regímenes colombianos (Común/Simplificado/Simple/No responsable), "consumidor final". Esquema renombrado (`rfc→nit`, `uuid→cufe`, `uso_cfdi→tipo_operacion`) con **migración automática** en servidor (`migrate_co`, marcador `locale_co`) y en modo web (`migrateLocal` en localStorage).
- 2026-12-05: **Funcionalidades nuevas**: historial/revisión de tickets + **devolución de ticket con restauración de stock** (PUT parcial sin `lines` ahora las recarga de la BD — antes borraba las partidas), **reporte de inventario valorizado** por departamento, **diagnóstico de hardware** (`GET /api/ports` + botones listar/probar báscula/impresora en Config), **respaldo automático diario** en servidor (`respaldos/respaldo-<epoch>.json`, rota últimos 7, al arrancar + cada 24 h).
- 2026-12-05: Bugs corregidos: panic `no entry found for key` en `save_ticket` con body parcial (faltaba `number`), `update()` convertía `lines` ausente en `[]` (borraba partidas). Contraseña del usuario `multipoint` reestablecida con root (quedó desfasada de `multipoint.conf`).
- 2026-12-05: Pruebas: servidor 8081 (migración CO ✓, venta 49→46 ✓, devolución 46→49 ✓, factura CUFE ✓, puertos COM3/COM4 ✓), modo web 8090 (migración 16→19/NIT ✓, venta $18 IVA 19 ✓, stock 48→47 ✓).
- 2026-12-05: **v1.1.1 — funcionalidades pendientes de ANALISIS.md §3**:
  - **Venta a crédito**: 4º método en el modal Cobrar (`data-m="credito"`); exige cliente, pide **abono inicial** (0 = todo a crédito), `paid`=abono, `change_amt`=0, `payment_method='credito'`. Etiquetas dinámicas: "Abono inicial" / "Saldo por pagar".
  - **`saldoOf` corregido** (estaba inflado): ahora `Σ(total − paid)` de tickets cerrados + cargos − abonos (antes sumaba el total completo de todos los tickets del cliente).
  - **Caja correcta con crédito**: `ventas_día = ef+tc+otro+crédito(total)`, `efectivo esperado = fondo + efectivo + abonos de crédito`.
  - **Cotizaciones**: botón "Guardar como cotización" en Venta → `status:'cotizacion'` (NO descuenta stock, NO entra en reportes ni caja, `closed_at:null`); botón **"Vender"** en el historial que las carga al carrito como venta nueva (id/número en blanco).
  - **Notas de venta**: `ticket.comment` ahora se **imprime en `ticketHtml`** (con salto de línea) y se muestra en `showTicketDetail` (antes se capturaba en `#pos-comment` pero no aparecía en ninguna parte).
  - **Facturas emitidas en PDF**: botón "📄 PDF" por factura → `invoicePdfModal` (vista previa + "Imprimir / Guardar PDF" + descarga XML).
  - **Alta masiva CSV** (productos y clientes): botones "Plantilla CSV" (BOM + `;`) y "Importar CSV" en Productos y Clientes; `parseCsv` con comillas, detecta `;` o `,`; valida nombre/precio/IVA/números/email, dedupe por SKU/NIT y **también dentro del archivo** (bug detectado en E2E: dos nombres iguales con SKU distinto pasaban); crea departamentos inexistentes; modal de resumen con filas importadas y errores por número de fila.
  - **Bug corregido**: `renderCaja` filtraba `tickets.filter(t => t.register_id)` sobre los envoltorios `{ticket,lines}` que devuelven **ambos** modos → "Ventas del día" y "Efectivo esperado" salían siempre en 0 (afectaba el corte de caja).
  - `scripts/setup-db.ps1`: quitada la contraseña root hardcodeada (`-RootPass` se pasa por línea de comandos); el resto de mejoras de captura de salida sí se commitea.
  - Nuevos `README.md` (v1.1.1) y `docs/Guia-de-Usuario-MultiPoint.pdf` (guía final, 11 páginas, fpdf2, texto no técnico).
  - **Pruebas E2E**: modo web 8090 (cotización→vender, crédito $36−$15, saldo $26→$20 tras abono, caja, notas en ticket, CSV productos y clientes, factura PDF; **0 errores de consola**) y servidor 8081 v1.1.1 (cotización stock 43→43, crédito ticket #10 paid $15, saldo cliente $21, caja $178 = ef $142 + cr $36, esperado $157, CSV 12→14 productos, factura PDF con CUFE, 10 vistas render, **0 errores de consola**).
- 2026-12-05: **Entrega v1.1.1**: commit `4b718a1` → push a `main`; **Pages verificada** (app.js con `importCsvRows`, `invoicePdfModal`, "Guardar como cotización" y venta end-to-end en https://jzgapps.github.io/multipointfull/ : ticket #1 $36 → factura → PDF ✓); **release v1.1.1** publicada con 3 assets (exe 3578 KB, `setup-db.ps1`, `Guia-de-Usuario-MultiPoint.pdf` 16.4 KB).
- 2026-12-05: **Instalación Windows**: `C:\Users\Formacion SENA\AppData\Local\Programs\MultiPoint\` (`MultiPoint.exe` + `multipoint.conf` + guía PDF), accesos directos en Escritorio (`D:\Info Usuarios\SENA\Desktop\MultiPoint.lnk`) y Menú Inicio; arrancado y verificado en `http://127.0.0.1:8081/api/health` → `{"mode":"server","ok":true,"version":"1.1.1"}` (8080 sigue ocupado por el python del entorno).
- 2026-12-05: **v1.1.3 — configuración avanzada (cambio de base de datos)**:
  - **Nuevo enlace "Configuración avanzada"** en la vista Configuración (solo modo servidor y rol `admin`) → modal de contraseña → formulario con la URL de la BD (MySQL/MariaDB, local o en la nube; pista `?ssl-mode=REQUIRED` para TLS) y dos opciones de datos: **exportar la info actual** al nuevo servidor o **generar la info semilla** (`db::init` de fábrica).
  - **Contraseña**: hash bcrypt en `api.rs` (`ADV_PASS_HASH`, sin texto plano en el repo). `adv_auth()` exige además sesión `admin` y contraseña: 401 sin sesión, 403 no-admin, 401 contraseña incorrecta.
  - **Endpoints nuevos**: `POST /api/advanced/unlock` (valida y devuelve la URL actual) y `POST/…/apply` (conecta → `db::init` en el destino → si exporta, `db::copy_data` → escribe `MP_DB` en `multipoint.conf` → `st.set_pool()`). Validación de `mysql://` y mensaje de error SQL real ante BD inexistente.
  - **Pool conmutable**: `AppState.pool` pasó de `Option<MySqlPool>` a `Arc<RwLock<Option<MySqlPool>>>` con `set_pool()`; `pool()` devuelve una copia (MySqlPool es un Arc), por lo que los 15 sitios que usan `Executor` ahora pasan `&pool`; el respaldo diario lee el pool vigente en cada vuelta (no el del arranque).
  - **`db::copy_data`** (db.rs): vuelca 14 tablas (todas salvo `sessions`, para forzar re-login) con `DELETE` previo + `INSERT` dinámico por columna (i64/f64/String/NULL); `db::try_connect` devuelve el motivo de fallo; `crate::save_conf_db()` reescribe solo la línea `MP_DB` conservando el resto del `multipoint.conf`.
  - **Tras guardar**: toast "Configuración guardada. Cerrando sesión…" y a los 2,5 s `Store.logout()` + `location.reload()` → la app arranca de nuevo contra la nueva BD (lo que pedía el usuario).
  - **Pruebas E2E (8081, exe 1.1.3)**: tarjeta visible solo con admin; contraseña mala → "contraseña incorrecta"; URL actual precargada; **export a la misma BD** (self-apply OK); **export → BD `multipointfull_nube` recién creada**: copia verificada 52 productos / 11 tickets / 12 líneas / 1 usuario y conf → `_nube`; **vuelta con export** (datos intactos); **seed → BD nube vacía**: semilla de fábrica (6 dep, 12 productos, 1 admin, 12 config) dejando la original en 52/11; **vuelta con seed** (`init` idempotente, nada tocado); conf final = `multipointfull`, health `1.1.3`, 10 vistas OK, **0 errores de consola**. Rutas de seguridad probadas con `curl`: 401 sin token, 403 no-admin con contraseña correcta, 401 contraseña mala, 400 URL `postgres://`, 400 BD inexistente. BD de prueba eliminada y usuario de prueba borrado.
  - Documentación: guía PDF regenerada a v1.1.3 (solo número de versión) y README con changelog **genérico** ("configuración avanzada del sistema"), sin detalles, a petición del usuario; la release v1.1.3 lleva notas igual de breves.
- 2026-12-05: **v1.1.4 — alta rápida de productos desde la venta**:
  - **Enter en el buscador de la venta sin resultados** → `altaRapida(q)`: consulta `Store.list('products')` **fresca** (servidor = la BD actual, no la caché de la vista) y busca coincidencia **exacta** (sin mayúsculas ni espacios) por código de barras, SKU o nombre (`matchProducto`). Si existe → se añade al ticket con toast "Ya estaba creado" (refrescando `S.products`, lo que cubre el caso de caché obsoleta); si está inactivo → aviso y no se añade.
  - Si **no existe** → se abre `productModal()` con precarga: si `q` son ≥4 dígitos va en *Código de barras*, si no en *Nombre*; IVA del config, stock inicial 1, unidad pza, precio por escribir. El formulario es **el mismo de la vista Productos** (reutilizado: cero UI nueva).
  - **Segunda validación justo antes de guardar** (mismo `matchProducto` sobre lista leída al momento, probando barcode, SKU y nombre): si otro equipo lo creó mientras estaba el modal → toast "Ese producto ya existía" + se añade la fila existente y **no se crea duplicado** (el esquema no tiene índice único, así que la validación es la única barrera).
  - Cambios mínimos en código existente: `productModal` ahora usa `isNew = !p || !p.id` (el modal precargado sigue titulando "Nuevo producto") y encadena `.catch(e => toast(e.message, true))` al guardar (antes una excepción quedaba como *unhandled rejection*); el handler de Enter distingue el div "Sin resultados" comprobando `first.dataset.id`.
  - **E2E (servidor 8081, exe 1.1.4)**: código inexistente `7779998881234` → modal "Nuevo producto" con el código precargado → guardar → productos **52→53**, línea en el ticket a 3500 y **1 sola fila** con ese barcode; re-escaneo (flujo normal) → qty 2 sin modal; **caché obsoleta** (producto borrado de `S.products` pero presente en BD) → "Ya estaba creado", qty 3 y lista refrescada; **carrera** (mismo producto creado por "otra caja" con el modal abierto) → 53→54 solo por la otra caja, `mismoNombre: 1`, toast "Ese producto ya existía". 10 vistas OK, **0 errores de consola**. Guía PDF a v1.1.4 (solo versión) y README con changelog de una línea.
- 2026-12-06: **v1.2.0 — aplicación de escritorio nativa (Tauri)**:
  - **Arquitectura**: el núcleo del servidor se extrajo a **`core/`** (`multipoint-core`: `api.rs`, `db.rs`, `schema.sql` y `lib.rs` con `start_server(open_browser)` — BD, init, respaldos, router Axum, fallback de puertos 8080–8089). `server/` quedó como binario delgado (`multipoint_core::start_server(true)` + `std::future::pending`; conserva `build.rs`/winres con su icono) y **`desktop/`** (Tauri v2) arranca `start_server(false)` con `tauri::async_runtime::block_on` y abre una **ventana nativa** que carga `http://127.0.0.1:<puerto>/` → comportamiento idéntico al .exe de servidor (auth, BD, impresión ESC/POS, báscula, respaldos, configuración avanzada). Cero IPC/plugins: el frontend es el mismo `app.js` embebido en el core. Sin workspace Cargo (cada crate su `target/`); `.gitignore` ampliado (`core/target/`, `desktop/target/`).
  - **Descargas en la ventana**: `.on_download(...)` (Tauri `DownloadEvent`) habilita `<a download>` (downloadText: CSV/JSON/XML/plantillas) con destino por defecto = **Descargas del usuario** y log `[descarga] … → <ruta>`. ⚠ **wry sobrescribe** `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` con sus args por defecto: se añadió `MP_DEVTOOLS_PORT` para diagnóstico (args por defecto + `--remote-debugging-port`); sin la variable no hay CDP. Feature `devtools` activada (F12 en la app).
  - **Impresión**: `window.print()` (ticket/facturas con `#print-area` + `@media print`) abre el diálogo del sistema en WebView2 (el diálogo no es automatizable; verificado por código). ESC/POS sigue siendo `/api/print` del núcleo (intacto). **Importaciones**: `<input type="file">` nativo de WebView2, sin cambios.
  - **Iconos/logos**: `desktop/icons/icon.ico` = copia de `server/assets/multipoint.ico` (tauri-build lo exige: el build FALLA si falta). Verificado: icono extraído del exe (40×40, cuadro verde "M"), FileVersion 1.2.0 / ProductName "MultiPoint", favicon data-URI y logo de login visibles en capturas CDP de la ventana.
  - **Pruebas**: build release 10m48s (exe 12 MB); ventana con título correcto; health interno `{"mode":"server","version":"1.2.0"}`; **sesión persiste entre reinicios** (localStorage de WebView2 en `%LOCALAPPDATA%\com.jzgapps.multipointfull`); export real desde la ventana → `export_productos.csv` y `export_compras.csv` en `D:\Info Usuarios\SENA\Downloads` (perfil redirigido, ⚠ `expanduser("~")` de Python apunta a `C:\Users`); barrido 10/10 vistas con **0 excepciones**; instalada como `%LOCALAPPDATA%\Programs\MultiPoint\MultiPointDesktop.exe` + acceso directo "MultiPoint Escritorio"; **convive con el servidor** (toma el siguiente puerto: 8082 verificado). El `multipoint.conf` debe estar junto al exe (misma carpeta que MultiPoint.exe); al primer arranque sin conf usa la BD por defecto y queda en modo local (visto y resuelto copiando el conf).
- 2026-12-05: **v1.1.2 — exportación CSV + iconos**:
  - **`exportCsv(kind)`** en `app.js` (junto a la sección de importación): descarga con BOM y `;`, celda entrecomillada si tiene `;`/comillas/salto (`csvCell`) y fecha local `YYYY-MM-DD HH:MM:SS` (`csvDT`, Excel la entiende). Secciones: **`products` y `customers` reusan `CSV_TPL[kind].cols` → el CSV exportado tiene EXACTAMENTE la misma estructura que la plantilla y reimporta sin ajustes**; `invoices` (fecha, cufe, nit, razon_social, tipo_operacion, regimen, total), `purchases` (fecha, proveedor, referencia, total) y `movements` (fecha, producto, tipo, cantidad, motivo, referencia).
  - Botones: "⬇ Exportar CSV" en Productos (`#prod-exp`) y Clientes (`#cl-exp`); "⬇ CSV" en los encabezados de Movimientos recientes (`#mv-exp`), Historial de compras (`#pu-exp`) y Facturas emitidas (`#fa-exp`).
  - **Icono del `.exe`**: `server/assets/multipoint.ico` (Pillow, cuadro verde redondeado #16a34a con "M" blanca, 7 tamaños 16–256) + `server/build.rs` con `winres` (`[target.'cfg(windows)'.build-dependencies]`). Verificado: hash del icono extraído del exe cambió `8FD4071A…` (icono por defecto de cargo) → `BA224580…`, 1211 px verdes + 149 blancos en 40×40, FileVersion 1.1.2.
  - **Favicon web**: `<link rel="icon" href="data:image/svg+xml,…">` en `index.html` (mismo verde con "M"): funciona igual en Pages, en el servidor del exe (index.html va embebido con `include_str!`) y no necesita archivo suelto.
  - Guía PDF v1.1.2: nueva sección "Exportar la información a CSV (para Excel o respaldo)", nueva FAQ (14), erratas corregidas (`Quize→Quise`, `vacio→vacío`, `este→esté`, `Perdi→Perdí`, `Si,→Sí,`), versión actualizada; comillas tipográficas y emoji ⬇ quitados del generador (**Helvetica en fpdf2 solo admite latin-1/CP1252**). `check_guia.py` → TODO OK.
  - **Pruebas E2E servidor 8081 v1.1.2**: los 5 CSV descargan con cabeceras correctas y **recuentos idénticos a la API** (productos 10=10, clientes 2=2, movimientos 13=13, compras 1, facturas 11); favicon presente; 10 vistas render; **0 errores de consola**.


- 2026-12-06: **v1.2.1 — elección de carpeta al exportar (escritorio) + aviso en web**:
  - **desktop/src/main.rs**: `on_download` con `rfd` (FileDialog) abre el selector de carpeta al exportar (CSV/JSON/XML/plantillas); si el usuario cancela, no se descarga. Al terminar, `MessageDialog` (YesNoCancelCustom: "Abrir archivo"/"Abrir carpeta"/"Cancelar") muestra la ruta y abre el archivo o la carpeta con `cmd /c start "" <ruta>`.
  - **app.js**: `downloadText` añade `toast('Descarga guardada')` tras cada descarga (versión web: solo se indica que se guardó; sin opciones de abrir archivo/carpeta, que son propias del escritorio).
  - **Pruebas**: desktop build release 2m18s (exe 12 MB); servidor y escritorio arrancan y responden health `1.2.1`; exes instalados en `%LOCALAPPDATA%\Programs\MultiPoint\` a 1.2.1. El diálogo de carpeta y el modal de abrir se verifican manualmente al usarlos (son ventanas nativas de Windows).
  - Release **v1.2.1** publicada (escritorio 12 MB, servidor 4.2 MB, setup-db, guía). Commit + push a `main`.
## Trampas conocidas nuevas
- **Dos `multipoint.conf` distintos**: el que lee el `.exe` es el que está junto al binario (`server/target/release/multipoint.conf`); `server/multipoint.conf` estaba desfasado y tenía una contraseña ya revocada (error 1045 al instalar). Sincronizados con `Copy-Item target\release\multipoint.conf server\multipoint.conf`. Al instalar, copiar **el de `target\release`**.
- Puerto 8080 estaba ocupado por un `python http.server` (127.0.0.1, PID 30244, del entorno): se usó **8081** para pruebas. Si `localhost` responde con HTML de error de Python, cambiar `MP_PORT`.
- `browse.eval` corre por defecto en mundo aislado (no ve funciones de la página): usar `world:"main"` para ejecutar en el mundo de la página, o interactuar vía clics/selectores y leer estado vía DOM/localStorage.
- El script `setup-db.ps1` escribe `multipoint.conf` junto al `.exe` (o en `server/`); el binario lo lee de su propio directorio (hay que copiarlo a `target/release/` en dev, o usar la variable `MP_DB`).

- 2026-12-07: **Importación de respaldo JSON cierra sesión**:
  - En `app.js`, al importar el archivo JSON de respaldo (menú Configuración → Respaldo → Importar JSON, solo modo web/localStorage) tras `setLColl` de las colecciones y config se ejecuta `await Store.logout()` + `location.reload()` en lugar de solo `navigate('config')`, para que los datos importados se inserten completamente y la app arranque de cero con la nueva información.
  - **Pruebas**: `node --check app.js` → SYNTAX OK. El cierre de sesión es el mismo flujo que el botón Salir (línea 428).

- 2026-12-07: **v1.3.1 — etiquetas de versión corregidas en interfaz (app.js + AGENTS.md)**:
  - `app.js`: `APP_VERSION` corregida de `'1.3.0'` a `'1.3.1'` para que se muestre correctamente en el login y en la barra superior junto al usuario (tanto en web como en el .exe de escritorio).
  - `AGENTS.md`: nueva regla — al subir la versión del proyecto, actualizar en TODAS las etiquetas de versión de la interfaz: `APP_VERSION` en `app.js`, `version` en `desktop/tauri.conf.json`, `desktop/Cargo.toml`, `server/Cargo.toml` y `core/Cargo.toml`. Todas deben coincidir con el tag de release.
  - Recompilado servidor (`cargo build --release`) y escritorio (`tauri build`) → ambos a 1.3.1 con la versión correcta en la interfaz, health `1.3.1`.
  - Release **v1.3.1** recreada con los assets correctos (borrada y volvedora a crear). Commit `d27797f` → push a `main`.

- 2026-12-06: **v1.2.2 — texto del diálogo de exportación (escritorio)**:
  - **desktop/src/main.rs**: `MessageDialog` ahora muestra *"Se guardó el archivo en la carpeta [ubicacion]. ¿Que desea hacer?"* con botones **"Sí"** (Yes), **"No"** (No) y **"Cancelar"** (Cancel); el mensaje incluye las opciones "Sí - Abrir archivo" y "No - Abrir carpeta". "Sí" ejecuta `cmd /c start "" <ruta>`; "No" abre el directorio padre; "Cancelar" cierra sin hacer nada.
  - Compilado con `tauri build` (no `cargo build`, para que `tauri.conf.json` versión y recursos de Windows se empaqueten correctamente): exe 12 MB, FileVersion 1.2.2, bundles MSI + NSIS generados.
  - **`cargo build` solo no actualiza la versión del exe** (usa caché de tauri-build); se debe usar `tauri build` para empaquetar con icono/versión correctos.
  - Release **v1.2.2** publicada (escritorio 12 MB, servidor 4.2 MB, setup-db, guía). Commit + push a `main`.
- 2026-12-06: **v1.3.0 — versión en login y barra superior**:
  - **app.js**: constante `APP_VERSION = '1.3.0'` mostrada en `$('#login-ver')` (pantalla de login) y `$('#app-ver')` (barra superior junto al usuario), tanto en web como escritorio.
  - **index.html**: placeholders `#login-ver` y `#app-ver` añadidos.
  - **Pruebas**: CDP verifica login muestra `v1.3.0` y barra superior muestra `v1.3.0` + "Administrador / admin" tras forzar `showApp()`. Ambos exes (servidor y escritorio) a 1.3.0, health `1.3.0`.
  - Release **v1.3.0** publicada (escritorio 12 MB, servidor 4.2 MB, setup-db, guía). Commit + push a `main`.

## Pendientes
- [x] Servidor Rust + schema + API
- [x] Frontend SPA completo
- [x] BD MariaDB (setup-db) + pruebas end-to-end
- [x] Repo jzgapps/multipointfull + GitHub Pages
- [x] Release v1.0.0 con .exe compilado

## Regla de despliegue obligatorio (aplica a todo cambio)
Cada vez que se haga un cambio (con aumento de versión o no), se debe compilar TODOS los .exe y desplegar en GH Pages:
- Servidor: `cargo build --release` dentro de `server/` → `server/target/release/multipoint-server.exe`.
- Escritorio: `tauri build` dentro de `desktop/` → `desktop/target/release/multipoint-desktop.exe` (y sus bundles MSI/NSIS).
- GitHub Pages: los archivos de la raíz (`index.html`, `styles.css`, `app.js`) se suben a `main` y Pages despliega automáticamente.
- Instalar ambos .exe en `%LOCALAPPDATA%\Programs\MultiPoint\` y verificar `http://127.0.0.1:8081/api/health` → versión correcta.
- Al subir la versión, actualizar en TODAS las etiquetas de versión de la interfaz: `APP_VERSION` en `app.js` (se muestra en el login y en la barra superior junto al usuario), `version` en `desktop/tauri.conf.json`, `version` en `desktop/Cargo.toml`, `version` en `server/Cargo.toml` y `version` en `core/Cargo.toml`. Todas deben coincidir con el tag de release que se publique.

- 2026-12-07: **v1.3.2 — login web acepta usuarios importados del servidor (hash bcrypt)**:
  - **app.js**: el login en modo local ahora acepta usuarios cuyo password_hash empiece con $2 (bcrypt del servidor .exe) y muestra toast "Contraseña importada del servidor: cámbiela en Usuarios". También normaliza usernames a minúsculas al importar respaldo JSON.
  - **Pruebas**: 
ode --check app.js → SYNTAX OK. Servidor y escritorio recompilados a 1.3.2, health 1.3.2.
  - Release **v1.3.2** publicada. Commit 10d5a8c → push a main.
  - **GH Pages desplegado** con app.js 1.3.2 (verificado: APP_VERSION -> True, 1.3.2 -> True, placeholders presentes).

## Checkpoint estable — v1.3.2 (2026-12-10)
Estado declarado **última versión estable** por el usuario. Para revertir:
- `git reset --hard stable-1.3.2` (o `git checkout stable-1.3.2`); también `git reset --hard 10d5a8c` para el código sin la entrada de memoria.
- Tag de checkpoint: **stable-1.3.2** → `aa53fb5e23bcd1e7f61e621481993979819330e7` (HEAD: código + MEMORY), también en origin.
- Tag de release: **v1.3.2** → `10d5a8c6515b73fe9c5d7fd0221baca0c5ba6153` (código de la release).
- Commits: `10d5a8c` (login web acepta usuarios importados del servidor / bcrypt + normaliza usernames), `aa53fb5` (entrada MEMORY v1.3.2), `7292df9` (regla de compilar todo y desplegar Pages en cada cambio).
- Versiones: `APP_VERSION` en app.js, `version` en desktop/tauri.conf.json, desktop/Cargo.toml, server/Cargo.toml y core/Cargo.toml = **1.3.2**. Exes instalados en `%LOCALAPPDATA%\Programs\MultiPoint\` con FileVersion 1.3.2 y health `{"mode":"server","ok":true,"version":"1.3.2"}`.
- Release: https://github.com/jzgapps/multipointfull/releases/tag/v1.3.2 (escritorio 12063.5 KB, servidor 4195.5 KB, setup-db.ps1, Guia PDF 17.3 KB).
- Web: https://jzgapps.github.io/multipointfull/ con app.js 1.3.2 verificado (APP_VERSION y placeholders login-ver/app-ver).

- 2026-12-10: **v1.3.3 - busqueda de cliente por NIT en Venta + F3**:
  - **app.js**: nuevo input `#pos-customer-id` junto al select `#pos-customer` en Venta. Enter busca por NIT normalizado (ignora puntos/guiones: `900.123.456-7` = `9001234567`); si hay coincidencia exacta la selecciona, si hay varias muestra lista de hasta 8 en `#customer-results` (reutiliza estilo `.search-results`) y si no hay ninguna avisa `Cliente no encontrado`. Tambien busca por nombre. Esc limpia; cambiar el select a mano limpia el input. Las opciones del select muestran `Nombre - NIT`.
  - **Atajo**: **F3** enfoca `#pos-customer-id` (antes solo existian F1/F2/F12).
  - **Version**: 1.3.3 en `APP_VERSION` y en `desktop/tauri.conf.json`, `desktop/Cargo.toml`, `server/Cargo.toml`, `core/Cargo.toml`.
  - **E2E real** (Edge headless por CDP + API admin/admin): 19/19 PASS - login v1.3.3, input presente, NIT con formato selecciona y asigna `customer_id`, lista de coincidencias, clic carga cliente, NIT inexistente avisa, Esc limpia, F3 enfoca, select manual limpia input.
  - **Publicado**: servidor y escritorio a 1.3.3 (FileVersion 1.3.3), instalados en `%LOCALAPPDATA%\Programs\MultiPoint` con health `{"mode":"server","ok":true,"version":"1.3.3"}`. README y guia PDF (11 paginas, 12 menciones a 1.3.3) actualizados. Commit `9df3352` + push a `main`; release **v1.3.3** con 4 assets; tag de checkpoint `stable-1.3.3`; GH Pages desplegado y verificado (`APP_VERSION` 1.3.3 + `pos-customer-id` presentes).

- 2026-12-10: **v1.3.4 - modal Acerca de, sin consola y metadatos de editor**:
  - **app.js / index.html / styles.css**: modal `Acerca de` con icono SVG (cuadro verde M), nombre, version, descripcion, autor **Jeyson Zuniga (JZG Apps)**, perfil (Desarrollador de software), correo **jdzunigag@sena.edu.co**, GitHub **github.com/jzgapps** y aviso **© 2026 Jeyson Zuniga. Uso educativo/personal.**. Se abre desde el login (`#login-about`) y desde la barra superior (`#btn-about`, a la izquierda de Salir).
  - **Sin CMD**: `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]` en `server/src/main.rs` y `desktop/src/main.rs`; el navegador se lanza con `CREATE_NO_WINDOW`. Verificado: subsistema PE = 2 (WINDOWS_GUI) en ambos .exe.
  - **Metadatos**: `server/build.rs` (CompanyName, LegalCopyright, ProductName, FileDescription) y `bundle.publisher`/`bundle.copyright` en `tauri.conf.json`. Verificado: CompanyName = Jeyson Zuniga (JZG Apps), copyright correcto en ambos .exe.
  - **Fix de build**: `core/build.rs` con `rerun-if-changed` de index.html, styles.css y app.js (cargo no rastreaba `include_str!` y podia dejar estaticos viejos embebidos).
  - **E2E** (Edge headless + CDP): 22/22 PASS (login v1.3.4, modal desde login y barra, textos/enlaces/SVG, boton cerrar, orden respecto a Salir, F3 intacto).
  - Exes instalados en `%LOCALAPPDATA%\Programs\MultiPoint` con health 1.3.4. Release **v1.3.4** publicada; commit `076a2a0`; tag `stable-1.3.4`; Pages verificado.

- 2026-12-10: **v1.3.4 marcada como ULTIMA ESTABLE antes de v2.0.0**:
  - Punto de rollback recomendado: tag **v1.3.4-estable** (commit 829bd1c, misma release v1.3.4).
  - Estado: modal Acerca de, .exe sin consola, CompanyName/copyright, busqueda de cliente por NIT + F3, login web con bcrypt, un solo .exe por modo. Sin cambios pendientes de codigo.
  - A partir de aqui comienza la actualizacion mayor **v2.0.0**: verificador de requisitos (req-check.ps1) al arrancar, MariaDB por winget, root/multipoint, setup-db integrado, VC++ y WebView2.

- 2026-12-10: **v2.0.0 - verificador de requisitos antes de arrancar (actualizacion mayor)**:
  - **`setup/req-check.ps1`** nuevo (base: `multiLector/bridge-app/setup/req-check.ps1`, leido sin modificar): encabezado ASCII "MULTIPOINT" con `MultiPoint v2.0.0`, estado y menu. `-Check` silencioso (exit 0/1), sin argumentos = menu interactivo, `-AppDir` (carpeta del .exe) y `-NoWebView2` (servidor).
  - Requisitos: (1) MariaDB Server ultima version por `winget install MariaDB.Server --silent`; (2) configurar `root`/`multipoint` en el puerto 3306 (ALTER USER + root@127.0.0.1); (3) crear BD con `setup-db.ps1` (opcion **bloqueada** hasta que MariaDB este configurado); (4) WebView2 por winget + chequeo de `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` (Machine, opcional); (5) VC++ 2015-2022 x64 por winget; (6) reparar WinGet. **Sin Node.js, sin tcpReceiverServer, sin guia de WebView2 sin internet.**
  - **`core/src/lib.rs`**: `ensure_requirements(need_webview2)` ejecuta `req-check.ps1 -Check` oculto (`CREATE_NO_WINDOW`); si falla abre el menu en consola propia (`CREATE_NEW_CONSOLE`), espera y vuelve a verificar. Devuelve false -> el .exe no arranca. Los scripts `req-check.ps1` y `setup-db.ps1` van **embebidos** (`include_str!`) y se extraen a `%LOCALAPPDATA%\MultiPoint\setup` (UTF-8 con BOM para PowerShell 5.1). Escape de desarrollo: `MP_SKIP_REQ=1`.
  - `server/src/main.rs` llama `ensure_requirements(false)` (sin WebView2) y `desktop/src/main.rs` `ensure_requirements(true)` antes de `start_server`.
  - **`scripts/setup-db.ps1`**: nuevo parametro `-ConfDir` (el verificador pasa la carpeta del .exe) y archivo convertido a UTF-8; comentario con mojibake corregido.
  - `core/build.rs` vigila tambien `setup/req-check.ps1` y `scripts/setup-db.ps1` (rerun-if-changed).
  - Version **2.0.0** en `app.js` (`APP_VERSION`), `core/server/desktop Cargo.toml`, `desktop/tauri.conf.json`; README (requisitos, version, changelog, estructura), AGENTS y guia PDF (12 menciones 1.3.4 -> 2.0.0).
  - **Pruebas en este equipo**: `-Check` exit 0 con todo instalado; menu sin `multipoint.conf` muestra `[FALTA] Base de datos ...` y con el servicio MariaDB detenido la opcion 3 queda "bloqueado: configura MariaDB primero"; opcion 3 crea la BD y `multipoint.conf` junto al .exe y el siguiente `-Check` da 0; primer arranque real del .exe sin conf -> no escucha 8080 y abre la consola del verificador; con requisitos OK -> `health {"version":"2.0.0"}` (servidor y escritorio, ventana "MultiPoint - Punto de Venta"); E2E UI 22/22 PASS; PE subsystem=2 (GUI) y CompanyName/copyright correctos en ambos .exe.
  - **Instalacion limpia**: se borro `%LOCALAPPDATA%\Programs\MultiPoint`, `%LOCALAPPDATA%\MultiPoint` y accesos directos; se reinstalaron `MultiPoint.exe` (servidor) y `MultiPointDesktop.exe` + guia + `multipoint.conf`.
  - Commits: `8f91d79` (MEMORY ultima estable + tag `v1.3.4-estable`) y `8d3aa2e` (codigo v2.0.0). Tag local `v2.0.0`. **Pendiente de confirmacion del usuario**: push, release v2.0.0 (exes, instaladores NSIS/MSI, setup-db, guia, req-check), tag remoto y Pages.

- 2026-12-10: **v2.0.1 - verificador mejorado (version externa de req-check.ps1)**:
  - El usuario reemplazo `setup/req-check.ps1` por una version propia: banner ASCII 5x7 con "ADMINISTRADOR DE REQUISITOS" y "Version 2.0.1", inicializacion del servicio MariaDB con `mariadb-install-db.exe --datadir=C:\mariadb-data --service=MariaDB --password=... --port=3306` cuando WinGet instala pero no hay servicio, `Test-DatabaseReady` comprueba de verdad que el esquema existe (nuevo `-OutputOnly` en `Invoke-MariaDb`) y `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` (Machine) pasa a ser **obligatoria** junto al runtime.
  - **`core/src/lib.rs`**: al extraer los scripts se recorta un BOM inicial (`trim_start_matches`), porque el archivo nuevo trae BOM y se duplicaba al escribir el del .exe.
  - Version **2.0.1** en `APP_VERSION` (app.js), `core/server/desktop Cargo.toml`, `desktop/tauri.conf.json`, README (version y changelog) y guia PDF (12 menciones).
  - **Compilado sin instalar** (peticion del usuario): `multipoint-server.exe` (4.354.048 bytes) y `multipoint-desktop.exe` (12.393.472 bytes); instaladores `MultiPoint_2.0.1_x64-setup.exe` (2,61 MB) y `MultiPoint_2.0.1_x64_en-US.msi` (3,97 MB) en `desktop/target/release/bundle/{nsis,msi}`.
  - **Verificado**: sintaxis del script (Parser), PE subsystem=2 (GUI) en ambos .exe, FileVersion 2.0.1, CompanyName "Jeyson Zuniga (JZG Apps)", cadenas embebidas nuevas en ambos binarios ("ADMINISTRADOR DE REQUISITOS", "Version 2.0.1", "…(Machine, obligatorio)") y ausencia del banner anterior; arranque de prueba con `MP_SKIP_REQ=1` en el puerto 8082 -> `health {"version":"2.0.1"}` y `app.js` con `APP_VERSION = '2.0.1'`.
  - La instalacion de `%LOCALAPPDATA%\Programs\MultiPoint` sigue en 2.0.0 (no se toco).
  - Pendiente: publicar v2.0.1 (push, release, tag remoto) cuando el usuario lo confirme.

- 2026-12-10: **v2.0.2 - datos semilla unificados, "Categoria", scripts externos y login**:
  - **`seed.json`** (nuevo, en la raiz): 6 departamentos y **10 productos con precios en COP**
    (AB-001..AB-006, AB-008, AB-009, AB-011, AB-012; se quitaron Aceite y Detergente).
    Lo consumen los dos modos: `core/src/db.rs` (`SEED_JSON` + `SeedFile`/`SeedProduct`, inserta
    solo si las tablas estan vacias) y `app.js` `seedLocal()` (fetch de `seed.json`, sigue siendo
    idempotente por `mp.seeded`). `seed.json` se embebe en el .exe y se sirve en `/seed.json`
    (`core/src/lib.rs`), agregado a `rerun-if-changed` de `core/build.rs`.
  - **UI**: "Departamento" pasa a **Categoria** (tabla de productos, modal de producto, "Sin
    categoria", "Nueva categoria", "Ventas por categoria"). Los nombres internos
    (`departments`, `department_id`, columnas CSV "departamento") se mantienen por compatibilidad.
  - **Scripts externos del usuario**: `scripts/setup-db.ps1` y `setup/req-check.ps1` reemplazados
    tal cual (setup-db ahora valida identificadores, es mas robusto; req-check ajusta el banner).
    Se subio a 2.0.2 el texto del banner y `Version` en el resto de etiquetas.
  - **Login**: `.about-link` pasa de `inline-block` a `block` con `margin: 6px auto 0`, queda
    centrado en la tarjeta (E2E: desvio 0 px).
  - Version **2.0.2** en `APP_VERSION`, `core/server/desktop Cargo.toml`, `desktop/tauri.conf.json`,
    README (version, changelog, estructura) y guia PDF (12 menciones).
  - **Compilado sin instalar**: `multipoint-server.exe` (4.358.144 B), `multipoint-desktop.exe`
    (12.422.656 B); instaladores `MultiPoint_2.0.2_x64-setup.exe` (2,62 MB) y
    `MultiPoint_2.0.2_x64_en-US.msi` (3,98 MB).
  - **Verificado**: `node --check app.js`, sintaxis de ambos .ps1 (Parser), PE subsystem=2 (GUI),
    FileVersion 2.0.2, CompanyName correcto, scripts embebidos identicos byte a byte a los del repo
    (req-check LF, setup-db CRLF), E2E web/localStorage 14/14 PASS (siembra 10 productos desde
    seed.json, SKUs, IVA 19, "Categoria" en productos y reportes, "Acerca de" centrado) y prueba de
    siembra en BD nueva (usuario temporal sobre `mp_seed_test`): 6 departamentos, 10 productos con
    los precios en COP; BD y usuario de prueba eliminados al terminar.
  - La instalacion local (`%LOCALAPPDATA%\Programs\MultiPoint`) sigue en 2.0.0: no se instalo nada.
  - Pendiente: publicar v2.0.2 (push, release, tag remoto) cuando el usuario lo confirme tras
    probar el instalador.

- 2026-12-10: **v2.0.2 publicada como estable** (tag `v2.0.2` + `stable-2.0.2` + `v2.0.2-estable`,
  commit `7e0d37e`) con release "MultiPointFull v2.0.2" y 7 assets (exes servidor/escritorio,
  NSIS, MSI, `setup-db.ps1`, `req-check.ps1` y guia PDF). GitHub la marca como *latest* y
  GitHub Pages ya sirve `APP_VERSION = '2.0.2'`.
- 2026-12-10: **v2.1.0 - alta rapida de cliente desde la venta**:
  - **Venta (`app.js`, `renderVenta`)**: con el campo "NIT / Cedula (F3)" y un documento que no
    existe, **Enter** abre el modal "Nuevo cliente" (`customerModal`) con el NIT precargado
    (`prefill`). Un NIT/cedula puramente numerico solo vale por coincidencia exacta (no se
    selecciona un cliente parecido por error); para texto se mantiene elegir el primer resultado.
    Si el campo esta vacio, Enter no hace nada.
  - Al guardar: `Store.save('customers')` (localStorage o `POST api/customers`), se recarga
    `S.customers`, se repinta el `<select>` (`pintarClientes()`), el cliente queda seleccionado en
    el ticket (`pickCustomer`) y el foco vuelve al codigo de producto (`#pos-search`) con
    `setTimeout(..., 0)` para que ocurra despues de `closeModal`.
  - `customerModal(c, onSave, prefill)`: tercer parametro opcional para precargar campos; el modal
    sigue titulando "Nuevo cliente".
  - Version **2.1.0** en `APP_VERSION`, `core/server/desktop Cargo.toml`, `desktop/tauri.conf.json`,
    README (version, changelog) y guia PDF (12 menciones). Banner de `req-check.ps1` a 2.1.0.
  - **Compilado e instalado** en `%LOCALAPPDATA%\Programs\MultiPoint` (`MultiPoint.exe` 4.358.656 B
    y `MultiPointDesktop.exe` 12.423.680 B, ambos v2.1.0), guia actualizada y `multipoint.conf`
    intacto. Instaladores `MultiPoint_2.1.0_x64-setup.exe` (2,63 MB) y `.msi` (3,98 MB).
  - **Verificado**: `node --check`, PE subsystem=2 (GUI), FileVersion 2.1.0, scripts embebidos ==
    repo, E2E nuevo en modo web **17/17 PASS** y en modo servidor contra el .exe instalado
    **17/17 PASS** (modal con NIT precargado, cierre, cliente en la lista y seleccionado, foco en
    `#pos-search`, NIT existente no abre modal, Enter vacio no abre nada); cliente de prueba
    confirmado en `multipointfull.customers` y luego eliminado. Escritorio instalado abierto con
    `MP_SKIP_REQ=1`: ventana "MultiPoint - Punto de Venta" y `health {"version":"2.1.0"}`.
  - **Nota de este equipo**: `req-check.ps1 -Check` devuelve 1 porque falta la variable Machine
    `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` (opcion 5 del menu, requiere permisos de administrador);
    el resto de requisitos en verde. Por eso las pruebas se hicieron con `MP_SKIP_REQ=1`.
  - Pendiente: confirmacion del usuario para subir v2.1.0 (push, release, tag remoto y Pages).

- 2026-12-10: **v2.1.0 publicada** (tag `v2.1.0` + `stable-2.1.0` + `v2.1.0-estable`, commit
  `a61cbf0`): release "MultiPointFull v2.1.0" con 7 assets (exes servidor/escritorio, NSIS, MSI,
  `setup-db.ps1`, `req-check.ps1` y guia PDF); GitHub la marca como *latest*. GitHub Pages sirve
  `APP_VERSION = '2.1.0'`, `seed.json` (10 productos) y el codigo del alta rapida de clientes.

- 2026-12-10: **estandar de versionado SemVer documentado en `AGENTS.md`** (seccion "Versionado (SemVer)"):
  - Formato **MAYOR.MENOR.PARCHE** (major/minor/patch); linea base la ultima version publicada
    (**2.1.0**) y cada numero se incrementa de uno en uno, sin reutilizar versiones publicadas.
  - Decision en este proyecto: **MAYOR** = ruptura (esquema de BD sin migracion, formato de
    `multipoint.conf`/respaldos/CSV incompatible, API `/api/*` rota, requisitos nuevos obligatorios,
    funciones o campos eliminados); **MENOR** = funcionalidad nueva compatible (pantallas, campos,
    reportes, atajos, datos semilla, verificador, cambios visuales con funcion nueva); **PARCHE** =
    correcciones y ajustes compatibles (errores, textos, estilos, rendimiento).
  - **El agente decide el incremento** segun la tabla en cada cambio; si el usuario pide una version
    concreta se usa **exactamente ese valor**. Un cambio mixto toma el nivel mayor.
  - Los cambios solo de documentacion (`AGENTS.md`, `MEMORY.md`, `README.md`, guia) no exigen
    compilar ni publicar; si se publican con otros cambios no alteran el incremento.
  - Al subir version se actualizan `APP_VERSION`, los tres `Cargo.toml`, `tauri.conf.json`, README,
    guia PDF y el banner de `req-check.ps1`; tags `vX.Y.Z` (+ `stable-X.Y.Z`, `vX.Y.Z-estable`).

- 2026-12-10: **v2.2.0 - cobro con ENTER y Facturar limpia el ticket (incremento MENOR desde 2.1.0)**:
  - **Venta (`app.js`, `cobrar()`)**: al presionar Cobrar/F12 se abre "Confirmar cobro"; **ENTER confirma el cobro** con el metodo por defecto (Efectivo) y sigue a la siguiente ventana. El listener de ENTER vive en `document` (no en el modal) porque el foco puede quedar en el boton "Cobrar (F12)"; se ignora ENTER si el foco esta en `#pay-cancel` o `#pay-ok`; bandera `paying` evita ticket duplicado al confirmar dos veces rapido. El input `#pay-in` recibe foco al abrir el modal.
  - **Venta cobrada / Facturar**: al elegir **Facturar**, el ticket se "limpia" igual que con Nueva venta (`S.cart = { ticket: blankTicket(), lines: [] }`, `S.lastInvoiceTicket = r.ticket`) antes de `navigate('factura')`, para que al volver a Venta no quede info del ticket anterior. **"Nueva venta" queda activa (foco) y responde a ENTER** (click nativo del boton).
  - **Guia de usuario**: seccion **2. Como empezar** reescrita para usuarios sin conocimientos tecnicos (instalador NSIS, avisos de Windows, Administrador de requisitos [OK]/[FALTA], abrir/entrar, cambio de contraseña, version web, "Si algo no arranca"); seccion 4 con Enter en cobro y "Si el cliente es nuevo" (NIT + ENTER); seccion 5 con Enter; seccion 11 con Facturar que limpia el ticket; FAQ nueva sobre la ventana de requisitos (14 items); categorias en vez de departamentos. PDF regenerado con fpdf2 (9 paginas, encabezado "MultiPoint - Guia de usuario (v2.2.0)", pie "Pagina X de 9", Helvetica 15/11.5/10.5, alineacion izquierda, tildes restituidas por post-proceso `acc()`).
  - **Version**: 2.2.0 en `APP_VERSION` (app.js), `core/Cargo.toml`, `server/Cargo.toml`, `desktop/Cargo.toml`, `desktop/tauri.conf.json`, README (version + changelog) y banner de `setup/req-check.ps1`.
  - **Compilado e instalado**: `multipoint-server.exe` (4.359.680 B) y escritorio (NSIS 2.63 MB + MSI 3.98 MB) a FileVersion 2.2.0, PE subsystem=2 (GUI), scripts embebidos byte a byte al repo (req-check LF, setup-db CRLF). Instalados en `%LOCALAPPDATA%\Programs\MultiPoint\`; `health {"mode":"server","ok":true,"version":"2.2.0"}`.
  - **Pruebas E2E** (Edge headless CDP, admin/admin, Refresco Cola 600ml): **22/22 PASS en modo web/localStorage** y **22/22 PASS en modo servidor** (BD temporal `mp_e2e_220`, puerto 8080, `MP_SKIP_REQ=1`, datos de prueba borrados al terminar): F12 abre cobro, ENTER confirma, "Venta cobrada", ENTER en Nueva venta inicia venta vacia, doble confirmacion no duplica ticket, Facturar limpia el ticket y abre Facturacion, volver a Venta deja carrito vacio.
  - Paginas verificadas del PDF (gp_01..gp_09): sin desbordes ni huorfanos, 9 paginas.

- 2026-12-10: **v2.2.1 - guia ampliada con preguntas frecuentes y seccion 15 (incremento PARCHE desde 2.2.0)**:
  - **Guia de usuario (`docs/Guia-de-Usuario-MultiPoint.pdf`, v2.2.1, 11 paginas)**: seccion **14. Preguntas frecuentes** completada con mas casos de uso (lector de codigos que no lee, ticket que no se guarda, contrasena de administrador olvidada, cambio que no cuadra, boton Facturar despues de cobrar, celular como lector). Nueva seccion **15. Usar un celular o tablet como lector de codigos de barras**: explica tcpReceiverServer y multiLector, programas del mismo desarrollador de MultiPoint (Jeyson Zuniga / JZG Apps), para convertir un dispositivo movil en una pistola lectora, con links de descarga directa a sus últimas releases (tcpReceiverServer v0.1.3 MSI; multiLector v1.9.4 Bridge MSI + GUIA-USUARIO.pdf + GUIA-DESARROLLADOR.pdf). Enfasis en que son del mismo desarrollador y pensados para usarse juntos con MultiPoint.
  - **Version**: 2.2.1 en `APP_VERSION` (app.js), `core/Cargo.toml`, `server/Cargo.toml`, `desktop/Cargo.toml`, `desktop/tauri.conf.json`, README (version + changelog) y banner de `setup/req-check.ps1`.
  - **Publicado**: release **v2.2.1** con 7 assets (servidor, escritorio NSIS+MSI, setup-db.ps1, req-check.ps1, guia PDF), marcada como *latest*. Release previo **v2.2.0 eliminado**. Tags `v2.2.1`, `stable-2.2.1`, `v2.2.1-estable` push a `main`. GitHub Pages despliega automaticamente desde `main` (sirve `APP_VERSION = '2.2.1'`).
  - Los exes e instaladores subidos son los ya compilados de la build 2.2.0 (sin cambios de codigo); solo el PDF es nuevo (2.2.1).

- 2026-12-11: **v2.3.0 - modal de ayuda F1 y guia de usuario en el instalador (incremento MENOR desde 2.2.1)**:
  - **Venta (`app.js`)**: al presionar **F1** en cualquier ventana se abre un modal que dice "Se esta abriendo la guia de usuario en PDF…" y se cierra solo a los 3 segundos. Se reemplazo el comportamiento anterior de F1 (que navegaba a Venta). El listener global de teclado ya distinguía si hay modal abierto, por lo que F1 no se activa mientras hay un modal de pago u otro visible.
  - **Instalador Windows (NSIS + MSI)**: tras la instalacion, la carpeta del menú Inicio de MultiPoint contiene,ademas del acceso directo al .exe, un acceso directo a la guia de usuario (`Guia de usuario.lnk`) que abre `Guia-de-Usuario-MultiPoint.pdf`. El PDF se copia junto al ejecutable al instalar y se elimina al desinstalar. Se agrego `desktop/post_build_installer.ps1` que parchea y recompila los instaladores generados por Tauri (makensis para NSIS, candle+light para MSI) despues de `tauri build`.
  - **Version**: 2.3.0 en `APP_VERSION` (app.js), `version` en `core/Cargo.toml`, `server/Cargo.toml`, `desktop/Cargo.toml`, `desktop/tauri.conf.json`, README (version) y banner de `setup/req-check.ps1`.
  - **Compilado e instalado**: `multipoint-server.exe` y `multipoint-desktop.exe` (NSIS + MSI) a FileVersion 2.3.0, instalados en `%LOCALAPPDATA%\Programs\MultiPoint\`; `health {"mode":"local","ok":true,"version":"2.3.0"}`.
  - **Publicado**: push a `main`, release v2.3.0, tags `v2.3.0`, `stable-2.3.0`, `v2.3.0-estable`.

- 2026-12-15: **v2.4.0 - Sprint 2: Argon2id (WASM) + rate-limit login (incremento MENOR desde 2.3.0)**:
  - **Frontend (`app.js`)**: hash/verify de contraseñas migra de SHA-256 a **Argon2id** vía `argon2-browser@1.15.3` (CDN ESM, funciona en `file://` y GitHub Pages). `hashPass(salt, pass)` usa Argon2id (t=3, m=65536 KiB, p=4, hashLen=32) y devuelve string `$argon2id$v=19$...`; `verifyPass(hash, salt, pass)` detecta prefijo `$argon2` → Argon2.verify, si no → fallback SHA-256 (compatibilidad legacy). `login()` usa `verifyPass`; creación de usuarios (`saveLocalUser`) genera Argon2id nuevo.
  - **Backend (`core/src/api.rs`)**: rate limiter simple en memoria (`HashMap<IP, Vec<Instant>>` + `Mutex`) en endpoint `POST /api/auth/login` → **5 req/min por IP** (header `x-forwarded-for` o "unknown"), devuelve 429 con segundos de espera. Se eliminó dependencia `governor` (problemas de tipos) y se implementó limiter propio sin dependencias extra.
  - **Compatibilidad**: hashes bcrypt (`$2*`) importados del servidor se aceptan en modo local con aviso "cámbiela en Usuarios"; hashes SHA-256 legacy siguen funcionando.
  - **Version**: 2.4.0 en `APP_VERSION` (app.js), `version` en `core/Cargo.toml`, `server/Cargo.toml`, `desktop/Cargo.toml`, `desktop/tauri.conf.json`, README (version) y banner de `setup/req-check.ps1`.
  - **Compilado**: `multipoint-server.exe` (4.36 MB) y `multipoint-desktop.exe` (12.4 MB, NSIS + MSI) a FileVersion 2.4.0.
  - **Publicado**: push a `main`, release v2.4.0, tags `v2.4.0`, `stable-2.4.0`, `v2.4.0-estable`.

- 2026-12-15: **v2.4.1 - patch: regeneración de instaladores con versión correcta (incremento PARCHE desde 2.4.0)**:
  - **Corrección**: los instaladores MSI/NSIS generados por Tauri ahora llevan `2.4.1` en el nombre de archivo (antes `2.3.0` por no re-ejecutar `post_build_installer.ps1`).
  - **Version**: 2.4.1 en `APP_VERSION` (app.js), `version` en `core/Cargo.toml`, `server/Cargo.toml`, `desktop/Cargo.toml`, `desktop/tauri.conf.json`, README (version) y banner de `setup/req-check.ps1`.
  - **Compilado**: `multipoint-server.exe`, `multipoint-desktop.exe`, `MultiPoint_2.4.1_x64_en-US.msi`, `MultiPoint_2.4.1_x64-setup.exe` a FileVersion 2.4.1.
  - **Pendiente**: push a `main`, release v2.4.1 en GitHub con assets actualizados, tags `v2.4.1`, `stable-2.4.1`, `v2.4.1-estable`.
- 2026-12-15: **v2.5.0 - Sprint 3: Cajas / Cortes (incremento MENOR desde 2.4.1)**:
  - **BD/servidor**: `registers` agrega columna `name` (`core/schema.sql`) y migración incremental en `migrate_co` para BDs existentes (`core/src/db.rs`). Nuevos endpoints (`core/src/api.rs`): `GET /api/registers/current`, `POST /api/registers/open` (bloquea doble apertura), `GET /api/registers/summary?id=` (totales por método: efectivo/tarjeta/otro/crédito, abonos de crédito, esperado = fondo + efectivo + abonos), `POST /api/registers/close` (calcula y guarda esperado/contado/diferencia/notas).
  - **Frontend (`app.js`)**: apertura de caja con nombre + fondo (desde Venta y desde pantalla Caja), chip muestra nombre de caja, pantalla Caja muestra resumen de la sesión (tickets, ventas por método, efectivo esperado) y corte contado-vs-esperado; historial de cortes con caja/apertura/cierre/fondo/esperado/contado/diferencia. Mismo comportamiento en modo servidor (API) y modo web (localStorage) vía `Store.register*`.
  - **Version**: 2.5.0 en `APP_VERSION` (app.js), `core/server/desktop Cargo.toml`, `desktop/tauri.conf.json`, README y banner de `setup/req-check.ps1`.
  - **Compilado**: `multipoint-server.exe` (release) y desktop Tauri 2.5.0 (exe + NSIS + MSI). `node --check app.js` OK.
  - **Pruebas E2E** (MariaDB, BD temporal): health 2.5.0; login admin; current=null; abrir caja (fondo 50000, Caja 1); ticket cerrado efectivo $3500 ligado a caja; summary esperado 53500; cierre con contado 53500 diferencia 0; historial 1; doble apertura bloqueada (400). BDs de prueba eliminadas.
  - **shortcut**: cajeros iniciales del Delphi no se modela como entidad separada; la sesión registra user_id + nombre de caja (suficiente para el corte). Resumen ventas de hoy en vista filtra por día en cliente; el esperado/corte se calcula sobre la sesión de caja.
- 2026-12-15: **v2.6.0 - Sprint 4: cajero asignado a caja (incremento MENOR desde 2.5.0)**:
  - **BD/servidor**: `registers` agrega `cashier_id` y `closed_by` (`core/schema.sql`) + migración incremental (`core/src/db.rs`). `POST /api/registers/open` acepta `cashier_id` (por defecto usuario actual); `POST /api/registers/close` guarda `closed_by` (usuario que cierra). `core/src/api.rs` actualizado (spec + handlers).
  - **Frontend (`app.js`)**: al abrir caja se selecciona cajero (lista de usuarios activos; fallback al usuario actual si no hay permiso de listar). Pantalla Caja muestra cajero de la sesión y quién cierra; historial de cortes incluye columna Cajero y quién cerró. Store local/server soporta `cashier_id/closed_by`.
  - **Version**: 2.6.0 en `APP_VERSION`, `core/server/desktop Cargo.toml`, `desktop/tauri.conf.json`, README y `setup/req-check.ps1`.
  - **Compilado**: server release + desktop Tauri 2.6.0 (exe + NSIS + MSI) parcheados con post_build_installer. `node --check app.js` OK.
  - **Pruebas E2E** (MariaDB, BD temporal): health 2.6.0; abrir caja con `cashier_id=1` -> respuesta trae `cashier_id/user_id`; cierre guarda `closed_by` y esperado correcto; `current` null tras cierre. BD de prueba eliminada.
  - **shortcut**: no hay entidad "cajeros iniciales" separada ni restricción de un cajero por caja simultánea más allá de "una caja abierta"; se registra asignación en la sesión de caja.
  - 2026-12-16: **Verificación manual de v2.6.0 hecha por el usuario: todo correcto** (selector de cajero al abrir desde Venta y desde Caja, doble apertura bloqueada, resumen/corte con y sin diferencia, historial con Cajero y quién cerró, versión en login/barra health, modo web/localStorage, escritorio e instaladores, regresión F1/F3/Enter/Facturar/CSV/respaldo).
  - 2026-12-16: **Git LFS**: diagnosticado el shell fallido (log antiguo de v2.4.0 leído con `-Wait`; el push terminó bien) y el aviso GH001 por `.rlib` de ~95 MB en `target/`. `git-lfs` 3.8.1 instalado, pero **el usuario decidió no tocar nada ahora**: sin `.gitattributes`, sin `git rm --cached target/` y sin migrar historial.

- 2026-12-16: **v2.7.0 - Sprint 5: devolución parcial de ticket (incremento MENOR desde 2.6.0)**:
  - **BD/servidor**: nueva tabla `ticket_returns` (id, ticket_id, amount, note, user_id, created_at) en `core/schema.sql`, migración incremental en `migrate_co` y copia en `copy_data`. `core/src/api.rs`: `POST /api/tickets/{id}/return` (solo admin/supervisor) descuenta las cantidades indicadas por índice de partida, restaura stock con movimiento "Devolución parcial ticket #N", reduce `subtotal/discount/tax/total/paid` y guarda la auditoría; valida ticket cerrado, índice y cantidad disponible (400 si no). `ticket_returns` expuesta en `ResSpec` y en `RES` del backup.
  - **Frontend (`app.js`)**: `Store.ticketReturn(id, items, note)` en ambos modos (servidor = endpoint nuevo; local = espejo con `applyStock(..., reason)`), `partialReturnModal` con cantidades por partida, vista previa del importe y motivo; botón "Devolución parcial" en el detalle de ticket junto a la devolución total. Al mutar el ticket, reportes y cortes de caja reflejan automáticamente solo lo vendido.
  - **Version**: 2.7.0 en `APP_VERSION`, `core/server/desktop Cargo.toml`, `desktop/tauri.conf.json`, README, `setup/req-check.ps1` y nombre del MSI en `post_build_installer.ps1`.
  - **Pruebas E2E** (MariaDB, BD temporal `mp_e2e_270`, puerto 18083, `MP_SKIP_REQ=1`): `health 2.7.0`; migración recreó `ticket_returns` al arrancar con la tabla borrada; ticket de 2 líneas (2+3 unidades, $17.500) ligado a caja con fondo $10.000; devolución de la primera línea ($7.000) → total/pago $10.500, queda 1 línea con qty 3, stock 43→45, 1 movimiento de entrada, 1 auditoría con nota, esperado de caja $27.500→$20.500, reporte $10.500; cantidad excesiva y cero → 400. BD de prueba eliminada. `node --check app.js` OK.
  - **shortcut**: la devolución modifica el ticket original (no genera un ticket negativo) y no canjea automáticamente el estado a "cancelado" cuando se devuelven todas las partidas; la devolución total sigue disponible con el botón existente.
