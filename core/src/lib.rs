pub mod api;
pub mod db;

use api::AppState;
use axum::{
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use std::sync::{Arc, RwLock};

// Frontend embebido en el binario (el .exe es autónomo)…
const INDEX_HTML: &str = include_str!("../../index.html");
const STYLES_CSS: &str = include_str!("../../styles.css");
const APP_JS: &str = include_str!("../../app.js");

// …con fallback a disco: si existen los archivos junto al ejecutable o en el
// repo, se sirven tal cual (desarrollo sin recompilar).
fn read_disk(name: &str) -> Option<String> {
    let mut cands: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(d) = exe.parent() {
            cands.push(d.join(name));
        }
    }
    cands.push(
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join(name),
    );
    for c in cands {
        if let Ok(s) = std::fs::read_to_string(&c) {
            return Some(s);
        }
    }
    None
}

fn respond(name: &str, embedded: &str, ctype: &str) -> Response {
    let body = read_disk(name).unwrap_or_else(|| embedded.to_string());
    ([(header::CONTENT_TYPE, ctype)], body).into_response()
}

async fn index() -> Response {
    respond("index.html", INDEX_HTML, "text/html; charset=utf-8")
}
async fn styles() -> Response {
    respond("styles.css", STYLES_CSS, "text/css; charset=utf-8")
}
async fn appjs() -> Response {
    respond("app.js", APP_JS, "application/javascript; charset=utf-8")
}
async fn not_found() -> Response {
    (StatusCode::NOT_FOUND, "no encontrado").into_response()
}

fn read_conf(key: &str) -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let path = exe.parent()?.join("multipoint.conf");
    let txt = std::fs::read_to_string(path).ok()?;
    for l in txt.lines() {
        let l = l.trim();
        if l.starts_with('#') || l.is_empty() {
            continue;
        }
        if let Some((k, v)) = l.split_once('=') {
            if k.trim() == key {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

/// URL de la BD vigente: variable de entorno, multipoint.conf o local por defecto.
pub fn db_url() -> String {
    std::env::var("MP_DB")
        .ok()
        .or_else(|| read_conf("MP_DB"))
        .unwrap_or_else(|| "mysql://multipoint:multipoint@127.0.0.1:3306/multipointfull".to_string())
}

/// Escribe MP_DB en multipoint.conf sin tocar las demás líneas.
fn save_conf_db(url: &str) -> Result<(), String> {
    let path = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .ok_or("sin directorio del ejecutable")?
        .join("multipoint.conf");
    let mut lines: Vec<String> = std::fs::read_to_string(&path)
        .map(|t| t.lines().map(|l| l.to_string()).collect())
        .unwrap_or_default();
    let mut found = false;
    for l in &mut lines {
        if l.split_once('=').map(|(k, _)| k.trim() == "MP_DB").unwrap_or(false) {
            *l = format!("MP_DB={url}");
            found = true;
        }
    }
    if !found {
        lines.push(format!("MP_DB={url}"));
    }
    std::fs::write(&path, lines.join("\n") + "\n").map_err(|e| e.to_string())
}

/// Arranca el servidor HTTP/API (lo usan el .exe de servidor y la app de
/// escritorio). Queda sirviendo en segundo plano y devuelve el puerto real:
/// si el puerto configurado está ocupado prueba los 10 siguientes.
pub async fn start_server(open_browser: bool) -> u16 {
    let db_url = db_url();
    let port: u16 = std::env::var("MP_PORT")
        .ok()
        .or_else(|| read_conf("MP_PORT"))
        .and_then(|s| s.parse().ok())
        .unwrap_or(8080);

    let pool = db::connect(&db_url).await;
    match &pool {
        Some(p) => match db::init(p).await {
            Ok(()) => println!("[db] base de datos lista"),
            Err(e) => eprintln!("[db] aviso: {e}"),
        },
        None => {
            eprintln!("[db] sin base de datos: la API quedará deshabilitada (modo local/localStorage)");
        }
    }

    // Respaldo automático: vuelca todas las tablas a respaldos/ junto al .exe
    // (al arrancar y cada 24 h, conservando los últimos 7 archivos). Lee el pool
    // vigente en cada vuelta: puede cambiar desde Configuración avanzada.
    let st = AppState { pool: Arc::new(RwLock::new(pool)) };
    {
        let st = st.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            loop {
                let cur = st.pool.read().ok().and_then(|g| g.clone());
                if let Some(p) = cur {
                    if let Err(e) = backup_now(&p).await {
                        eprintln!("[backup] {e}");
                    }
                }
                tokio::time::sleep(std::time::Duration::from_secs(24 * 3600)).await;
            }
        });
    }
    let app = api::router(st)
        .route("/", get(index))
        .route("/index.html", get(index))
        .route("/styles.css", get(styles))
        .route("/app.js", get(appjs))
        .fallback(not_found);

    let addr_base = "0.0.0.0";
    // fallback: si el puerto ya responde (ocupado) o no se puede abrir, se prueban los siguientes
    let listener = {
        let mut found = None;
        for p in port..port + 10 {
            if std::net::TcpStream::connect_timeout(
                &format!("127.0.0.1:{p}").parse().unwrap(),
                std::time::Duration::from_millis(150),
            )
            .is_ok()
            {
                eprintln!("[mp] puerto {p} ya está en uso");
                continue;
            }
            match tokio::net::TcpListener::bind(format!("{addr_base}:{p}")).await {
                Ok(l) => { found = Some((p, l)); break; }
                Err(e) => eprintln!("[mp] puerto {p} ocupado ({e})"),
            }
        }
        found.unwrap_or_else(|| panic!("no se encontró puerto libre a partir de {port}"))
    };
    let (port, listener) = listener;
    println!("[mp] MultiPointFull v{} en http://localhost:{port}", env!("CARGO_PKG_VERSION"));

    if open_browser {
        #[cfg(windows)]
        if std::env::var("MP_NO_BROWSER").is_err() {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("cmd")
                .args(["/c", "start", "", &format!("http://localhost:{port}")])
                .creation_flags(0x0800_0000) // CREATE_NO_WINDOW: sin consola al abrir el navegador
                .spawn();
        }
        #[cfg(not(windows))]
        let _ = open_browser;
    }

    tokio::spawn(async move {
        axum::serve(listener, app).await.expect("servidor falló");
    });
    port
}

/// Vuelca todas las tablas a `respaldos/respaldo-<epoch>.json` y rota (máx. 7).
async fn backup_now(pool: &sqlx::MySqlPool) -> Result<(), String> {
    use serde_json::Value;
    let tables = [
        "users", "sessions", "departments", "products", "inventory_movements",
        "registers", "tickets", "ticket_lines", "customers", "customer_payments",
        "suppliers", "purchases", "purchase_lines", "invoices", "config",
    ];
    let mut dump = serde_json::Map::new();
    for t in tables {
        let rows = sqlx::query(&format!("SELECT * FROM {t}"))
            .fetch_all(pool)
            .await
            .map_err(|e| format!("{t}: {e}"))?;
        dump.insert(
            t.to_string(),
            Value::Array(rows.iter().map(api::row_to_json).collect()),
        );
    }
    let dir = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .ok_or("sin directorio del ejecutable")?
        .join("respaldos");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ms = db::now_ms();
    let path = dir.join(format!("respaldo-{ms}.json"));
    std::fs::write(&path, serde_json::to_string_pretty(&Value::Object(dump)).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;

    // rotación: conservar los 7 respaldos más recientes
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.file_name().map(|n| n.to_string_lossy().starts_with("respaldo-")).unwrap_or(false))
        .collect();
    files.sort();
    while files.len() > 7 {
        let old = files.remove(0);
        let _ = std::fs::remove_file(old);
    }
    println!("[backup] respaldo guardado en {}", path.display());
    Ok(())
}
