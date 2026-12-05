mod api;
mod db;

use api::AppState;
use axum::{
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};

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

#[tokio::main]
async fn main() {
    // Base de datos configurable: variable de entorno, multipoint.conf o local por defecto
    let db_url = std::env::var("MP_DB")
        .ok()
        .or_else(|| read_conf("MP_DB"))
        .unwrap_or_else(|| {
            "mysql://multipoint:multipoint@127.0.0.1:3306/multipointfull".to_string()
        });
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

    let st = AppState { pool };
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

    #[cfg(windows)]
    if std::env::var("MP_NO_BROWSER").is_err() {
        let _ = std::process::Command::new("cmd")
            .args(["/c", "start", "", &format!("http://localhost:{port}")])
            .spawn();
    }

    axum::serve(listener, app).await.expect("servidor falló");
}
