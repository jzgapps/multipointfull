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

## Pendientes
- [x] Servidor Rust + schema + API
- [x] Frontend SPA completo
- [x] BD MariaDB (setup-db) + pruebas end-to-end
- [x] Repo jzgapps/multipointfull + GitHub Pages
- [x] Release v1.0.0 con .exe compilado

## Trampas conocidas nuevas
- Puerto 8080 estaba ocupado por un `python http.server` (127.0.0.1, PID 30244, del entorno): se usó **8081** para pruebas. Si `localhost` responde con HTML de error de Python, cambiar `MP_PORT`.
- `browse.eval` corre por defecto en mundo aislado (no ve funciones de la página): usar `world:"main"` para ejecutar en el mundo de la página, o interactuar vía clics/selectores y leer estado vía DOM/localStorage.
- El script `setup-db.ps1` escribe `multipoint.conf` junto al `.exe` (o en `server/`); el binario lo lee de su propio directorio (hay que copiarlo a `target/release/` en dev, o usar la variable `MP_DB`).
