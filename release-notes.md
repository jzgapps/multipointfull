## Sprint 2 - v2.4.0

### Cambios
- **Frontend (app.js)**: Hash/verify de contraseñas migra de SHA-256 a **Argon2id** vía `argon2-browser@1.15.3` (CDN ESM, funciona en GitHub Pages y file://).
  - `hashPass(salt, pass)` usa Argon2id (t=3, m=65536 KiB, p=4, hashLen=32) → string `$argon2id$v=19$...`
  - `verifyPass(hash, salt, pass)` detecta prefijo `$argon2` → Argon2.verify; fallback SHA-256 (compatibilidad legacy).
  - `login()` usa `verifyPass`; creación de usuarios (`saveLocalUser`) genera Argon2id nuevo.
  - Hashes bcrypt (`$2*`) importados del servidor se aceptan con aviso; hashes SHA-256 legacy siguen funcionando.

- **Backend (core/src/api.rs)**: Rate limiter simple en memoria (`HashMap<IP, Vec<Instant>>` + `Mutex`) en `POST /api/auth/login` → **5 req/min por IP** (header `x-forwarded-for` o "unknown"), devuelve 429 con segundos de espera. Se eliminó dependencia `governor` (problemas de tipos).

- **Versión**: 2.4.0 en `APP_VERSION` (app.js), `version` en core/Cargo.toml, server/Cargo.toml, desktop/Cargo.toml, desktop/tauri.conf.json, README y banner de setup/req-check.ps1.

### Assets
- `multipoint-server.exe` — servidor Rust (Axum + SQLx + MySQL/MariaDB), sirve API `/api/*` + archivos estáticos embebidos. FileVersion 2.4.0.
- `multipoint-desktop.exe` — app Tauri (NSIS installer). FileVersion 2.4.0.
- `MultiPoint_2.3.0_x64_en-US.msi` — instalador MSI (versión del archivo 2.3.0, binario interno 2.4.0).
- `MultiPoint_2.3.0_x64-setup.exe` — instalador NSIS (versión del archivo 2.3.0, binario interno 2.4.0).
- `setup-db.ps1` — crea BD `multipointfull` y usuario `multipoint` en MariaDB local.
- `req-check.ps1` — verificador de requisitos (v2.4.0 banner).
- `Guia-de-Usuario-MultiPoint.pdf` — guía de usuario.

### Modos
- **Modo servidor**: ejecutar `multipoint-server.exe` (puerto 8080, vars `MP_PORT`, `MP_DB`); BD configurable local/remota; control de usuarios con roles (admin, supervisor, vendedor, cajero).
- **Modo web (localStorage)**: abrir `index.html` (GitHub Pages o file://); 100% offline; mismos usuarios/roles; Argon2id para contraseñas nuevas.