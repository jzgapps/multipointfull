# AGENTS.md — MultiPointFull

## Reglas del proyecto
- **Leer `MEMORY.md` completo antes de actuar.** Actualizarlo con entrada fechada después de cada cambio.
- **Responder siempre en español.**
- El proyecto es un PDV (punto de venta) reescrito en Rust que reemplaza a "Abarrotes Punto de Venta" (Delphi/Firebird). Análisis del original en `ANALISIS.md`.

## Arquitectura (decidida)
- **Frontend SPA vanilla** (`index.html`, `styles.css`, `app.js`) en la raíz → se publica tal cual en GitHub Pages (modo 100% `localStorage`, sin backend).
- **Servidor Rust** (`server/`, Axum + SQLx + MySQL/MariaDB): sirve los mismos archivos estáticos embebidos + API REST `/api/*` → es el `.exe` del release (modo servidor con BD configurable local o remota).
- Detección de modo en el frontend: `fetch('/api/health')` → si responde JSON con `mode:"server"` se usa la API; si no, `localStorage`.
- Control de usuarios en ambos modos (roles: admin, supervisor, vendedor, cajero).

## Comandos
- Backend: `cargo build --release` y `cargo run` dentro de `server/` (puerto 8080 por defecto; variable `MP_PORT`, `MP_DB` como URL MySQL).
- BD: `scripts/setup-db.ps1` crea la BD `multipointfull` y el usuario `multipoint` en MariaDB local (`-RootPass`, `-ConfDir`).
- **Verificador de requisitos**: `setup/req-check.ps1` (`-Check` silencioso, sin argumentos = menú). Va embebido en los .exe y se ejecuta antes de arrancar; se extrae a `%LOCALAPPDATA%\MultiPoint\setup`. `MP_SKIP_REQ=1` lo omite (desarrollo/pruebas).
- El servidor crea las tablas solas al arrancar (`schema.sql` embebido, `CREATE TABLE IF NOT EXISTS`).

## Versionado (SemVer)

Formato **MAYOR.MENOR.PARCHE** (`2.4.1`); los aumentos son **major**, **minor** y **patch** (mayor, menor, parche). Se aplica a partir de la última versión publicada (**2.1.0**) y cada número se incrementa de uno en uno (sin ceros a la izquierda, sin reutilizar versiones ya publicadas).

| Incremento | Cuándo (en este proyecto) | Ejemplos |
|---|---|---|
| **MAYOR** (X.0.0) | Cambio incompatible: esquema de BD que rompe datos existentes sin migración, formato de `multipoint.conf` o de respaldos/CSV incompatible, API `/api/*` que rompe clientes, requisitos nuevos obligatorios, funciones o campos eliminados | quitar una columna de la BD, cambiar el JSON de `/api/tickets`, dejar de aceptar el CSV anterior |
| **MENOR** (x.Y.0) | Funcionalidad nueva compatible: pantallas, campos, reportes, atajos, datos semilla, mejoras del verificador, cambios visuales con función nueva | alta rápida de cliente (2.1.0), `seed.json`, modal "Acerca de" |
| **PARCHE** (x.y.Z) | Correcciones y ajustes compatibles: errores, textos, estilos, rendimiento, seguridad sin cambio de contrato | centrar un enlace, corregir un cálculo, arreglar un toast, actualizar la guía |

- **Quién decide**: el agente elige el incremento según la tabla en cada cambio y lo aplica sin que el usuario lo indique. Si el usuario pide una versión concreta, se usa **exactamente ese valor**.
- Un cambio que mezcla niveles toma el **mayor** de ellos.
- Los cambios solo de documentación (`AGENTS.md`, `MEMORY.md`, `README.md`, guía) no requieren compilar ni publicar; si se publican junto a otros cambios, no alteran el incremento decidido.
- Al subir versión se actualizan todas las etiquetas listadas en Convenciones y el tag del release es `vX.Y.Z` (más `stable-X.Y.Z` y `vX.Y.Z-estable` al publicar como estable).

## Convenciones
- Dinero: DECIMAL(12,2) en BD, `round2()` en JS. Fechas: epoch ms (BIGINT).
- Sin frameworks JS ni bundlers; sin dependencias innecesarias en Rust.
- `shortcut:` en comentarios para límites conocidos.
- **Al subir la versión del proyecto, actualizar en TODAS las etiquetas de versión de la interfaz**: la constante `APP_VERSION` en `app.js` (se muestra en el login y en la barra superior junto al usuario), `version` en `desktop/tauri.conf.json`, `version` en `desktop/Cargo.toml`, `version` en `server/Cargo.toml` y `version` en `core/Cargo.toml`. Todas deben coincidir con el tag de release que se publique.
- **Cada vez que se haga un cambio (con aumento de versión o no), se debe compilar TODOS los .exe y desplegar en GH Pages**:
  - Servidor: `cargo build --release` dentro de `server/` → `server/target/release/multipoint-server.exe`.
  - Escritorio: `tauri build` dentro de `desktop/` → `desktop/target/release/multipoint-desktop.exe` (y sus bundles MSI/NSIS).
  - GitHub Pages: los archivos de la raíz (`index.html`, `styles.css`, `app.js`) se suben a `main` y Pages despliega automáticamente.
  - Instalar ambos .exe en `%LOCALAPPDATA%\Programs\MultiPoint\` y verificar `http://127.0.0.1:8081/api/health` → versión correcta.
