use crate::db::now_ms;
use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Map, Value};
use sqlx::{Column, Executor, MySql, MySqlPool, Row};
use std::collections::HashMap;
use std::sync::{Arc, RwLock};

#[derive(Clone)]
pub struct AppState {
    // RwLock para poder cambiar la base de datos en caliente (Configuración avanzada)
    pub pool: Arc<RwLock<Option<MySqlPool>>>,
}

impl AppState {
    pub fn set_pool(&self, p: Option<MySqlPool>) {
        *self.pool.write().expect("pool lock") = p;
    }
}

// ---------------------------------------------------------------- errores
pub struct ApiError {
    status: StatusCode,
    msg: String,
}

impl ApiError {
    fn new(status: StatusCode, msg: impl Into<String>) -> Self {
        Self { status, msg: msg.into() }
    }
    fn unauth() -> Self { Self::new(StatusCode::UNAUTHORIZED, "no autenticado") }
    fn forbidden() -> Self { Self::new(StatusCode::FORBIDDEN, "sin permisos") }
    fn nf(msg: impl Into<String>) -> Self { Self::new(StatusCode::NOT_FOUND, msg) }
    fn bad(msg: impl Into<String>) -> Self { Self::new(StatusCode::BAD_REQUEST, msg) }
    fn nodb() -> Self { Self::new(StatusCode::SERVICE_UNAVAILABLE, "servidor sin base de datos") }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.msg }))).into_response()
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, format!("db: {e}"))
    }
}

// Devuelve una copia barata del pool vigente (MySqlPool es un Arc por dentro)
// y lo suelta al salir: el guard nunca cruza un await.
fn pool(st: &AppState) -> Result<MySqlPool, ApiError> {
    st.pool.read().ok().and_then(|g| g.clone()).ok_or_else(ApiError::nodb)
}

// ---------------------------------------------------------------- helpers
pub fn row_to_json(row: &sqlx::mysql::MySqlRow) -> Value {
    use sqlx::Row;
    let mut m = Map::new();
    for col in row.columns() {
        let name = col.name().to_string();
        let v = if let Ok(x) = row.try_get::<Option<i64>, _>(name.as_str()) {
            match x { Some(n) => json!(n), None => Value::Null }
        } else if let Ok(x) = row.try_get::<Option<f64>, _>(name.as_str()) {
            match x { Some(n) => json!(n), None => Value::Null }
        } else if let Ok(x) = row.try_get::<Option<String>, _>(name.as_str()) {
            match x { Some(s) => json!(s), None => Value::Null }
        } else {
            Value::Null
        };
        m.insert(name, v);
    }
    Value::Object(m)
}

fn role_ok(user: &Value, roles: &[&str]) -> bool {
    let r = user["role"].as_str().unwrap_or("");
    roles.contains(&r)
}

async fn auth(st: &AppState, h: &HeaderMap) -> Result<Value, ApiError> {
    let pool = pool(st)?;
    let tok = h
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer ").map(|x| x.to_string()))
        .ok_or_else(ApiError::unauth)?;
    let now = now_ms();
    let row = sqlx::query(
        "SELECT u.id, u.username, u.name, u.role FROM sessions s \
         JOIN users u ON u.id = s.user_id \
         WHERE s.token = ? AND s.expires_at > ? AND u.active = 1",
    )
    .bind(&tok)
    .bind(now)
    .fetch_optional(&pool)
    .await?
    .ok_or_else(ApiError::unauth)?;
    Ok(row_to_json(&row))
}

// ---------------------------------------------------------------- recursos
struct ResSpec {
    table: &'static str,
    cols: &'static [&'static str],
    date_col: Option<&'static str>,
    fk: Option<&'static str>,
}

const TICKET_COLS: &[&str] = &[
    "number", "status", "opened_at", "closed_at", "customer_id", "user_id", "register_id",
    "subtotal", "discount", "tax", "total", "paid", "change_amt", "payment_method", "comment",
];
const LINE_COLS: &[&str] = &[
    "ticket_id", "product_id", "name", "qty", "price", "tax_pct", "discount_pct", "line_total",
];
const RET_COLS: &[&str] = &["ticket_id", "amount", "note", "user_id", "created_at"];
const MOV_COLS: &[&str] = &["product_id", "type", "qty", "reason", "ref", "user_id", "created_at"];

fn spec(res: &str) -> Option<ResSpec> {
    Some(match res {
        "users" => ResSpec { table: "users", cols: &["username", "password_hash", "name", "role", "active", "created_at"], date_col: Some("created_at"), fk: None },
        "departments" => ResSpec { table: "departments", cols: &["name", "sort"], date_col: None, fk: None },
        "products" => ResSpec { table: "products", cols: &["sku", "name", "department_id", "barcode", "cost", "price", "tax_pct", "stock", "unit", "min_stock", "active"], date_col: None, fk: None },
        "inventory_movements" => ResSpec { table: "inventory_movements", cols: MOV_COLS, date_col: Some("created_at"), fk: Some("product_id") },
        "registers" => ResSpec { table: "registers", cols: &["name", "opened_at", "closed_at", "status", "opening_amount", "expected_cash", "counted_cash", "user_id", "cashier_id", "closed_by", "notes"], date_col: Some("opened_at"), fk: None },
        "tickets" => ResSpec { table: "tickets", cols: TICKET_COLS, date_col: Some("opened_at"), fk: None },
        "ticket_lines" => ResSpec { table: "ticket_lines", cols: LINE_COLS, date_col: None, fk: Some("ticket_id") },
        "ticket_returns" => ResSpec { table: "ticket_returns", cols: RET_COLS, date_col: Some("created_at"), fk: Some("ticket_id") },
        "customers" => ResSpec { table: "customers", cols: &["name", "nit", "phone", "email", "address", "credit_limit", "created_at"], date_col: Some("created_at"), fk: None },
        "customer_payments" => ResSpec { table: "customer_payments", cols: &["customer_id", "amount", "kind", "note", "ticket_id", "created_at", "user_id"], date_col: Some("created_at"), fk: Some("customer_id") },
        "suppliers" => ResSpec { table: "suppliers", cols: &["name", "contact", "phone", "email", "address"], date_col: None, fk: None },
        "purchases" => ResSpec { table: "purchases", cols: &["supplier_id", "invoice_ref", "user_id", "total", "created_at"], date_col: Some("created_at"), fk: None },
        "purchase_lines" => ResSpec { table: "purchase_lines", cols: &["purchase_id", "product_id", "name", "qty", "cost"], date_col: None, fk: Some("purchase_id") },
        "invoices" => ResSpec { table: "invoices", cols: &["ticket_id", "cufe", "nit_cliente", "razon_social", "tipo_operacion", "regimen", "total", "xml", "created_at"], date_col: Some("created_at"), fk: None },
        _ => return None,
    })
}

enum W { I(i64), S(String) }

async fn insert_obj<'e, E>(ex: E, table: &str, cols: &[&str], obj: &Map<String, Value>) -> Result<i64, ApiError>
where
    E: Executor<'e, Database = MySql>,
{
    let mut used: Vec<&str> = Vec::new();
    let mut vals: Vec<Value> = Vec::new();
    for c in cols {
        if let Some(v) = obj.get(*c) {
            used.push(*c);
            vals.push(v.clone());
        }
    }
    if used.is_empty() {
        return Err(ApiError::bad("sin datos para guardar"));
    }
    let sql = format!(
        "INSERT INTO {table} ({}) VALUES ({})",
        used.join(","),
        vec!["?"; used.len()].join(",")
    );
    let mut q = sqlx::query(&sql);
    for v in vals.iter() {
        q = match v {
            Value::String(s) => q.bind(s.clone()),
            Value::Bool(b) => q.bind(if *b { 1i32 } else { 0i32 }),
            Value::Number(n) => {
                if let Some(i) = n.as_i64() { q.bind(i) }
                else if let Some(f) = n.as_f64() { q.bind(f) }
                else { q.bind(0i64) }
            }
            _ => q.bind(Option::<i64>::None),
        };
    }
    let r = q.execute(ex).await?;
    Ok(r.last_insert_id() as i64)
}

async fn update_obj<'e, E>(ex: E, table: &str, cols: &[&str], id: i64, obj: &Map<String, Value>) -> Result<(), ApiError>
where
    E: Executor<'e, Database = MySql>,
{
    let mut sets: Vec<&str> = Vec::new();
    let mut vals: Vec<Value> = Vec::new();
    for c in cols {
        if let Some(v) = obj.get(*c) {
            sets.push(c);
            vals.push(v.clone());
        }
    }
    if sets.is_empty() {
        return Ok(());
    }
    let sql = format!(
        "UPDATE {table} SET {} WHERE id = ?",
        sets.iter().map(|c| format!("{c}=?")).collect::<Vec<_>>().join(", ")
    );
    let mut q = sqlx::query(&sql);
    for v in vals.iter() {
        q = match v {
            Value::String(s) => q.bind(s.clone()),
            Value::Bool(b) => q.bind(if *b { 1i32 } else { 0i32 }),
            Value::Number(n) => {
                if let Some(i) = n.as_i64() { q.bind(i) }
                else if let Some(f) = n.as_f64() { q.bind(f) }
                else { q.bind(0i64) }
            }
            _ => q.bind(Option::<i64>::None),
        };
    }
    q.bind(id).execute(ex).await?;
    Ok(())
}

/// Hash de contraseña para el recurso `users` (o limpieza si viene vacía).
fn user_password_hash(obj: &Map<String, Value>) -> Result<Option<String>, ApiError> {
    match obj.get("password").and_then(|v| v.as_str()) {
        Some(p) if !p.is_empty() => {
            bcrypt::hash(p, bcrypt::DEFAULT_COST).map(Some).map_err(|e| {
                ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, format!("hash: {e}"))
            })
        }
        _ => Ok(None),
    }
}

// ---------------------------------------------------------------- rate limiter simple (login: 5 req/min por IP)
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Clone, Default)]
struct RateLimiter {
    inner: Arc<Mutex<HashMap<String, Vec<Instant>>>>,
}

impl RateLimiter {
    fn new() -> Self {
        Self::default()
    }

    fn check_key(&self, key: &str) -> Result<(), Duration> {
        let mut map = self.inner.lock().unwrap();
        let now = Instant::now();
        let window = Duration::from_secs(60);
        let limit = 5;

        let entries = map.entry(key.to_string()).or_default();
        // Limpiar entradas antiguas
        entries.retain(|&t| now.duration_since(t) < window);

        if entries.len() >= limit {
            // Calcular cuánto esperar hasta que la entrada más antigua expire
            let oldest = entries.first().copied().unwrap_or(now);
            let wait = window.saturating_sub(now.duration_since(oldest));
            return Err(wait);
        }

        entries.push(now);
        Ok(())
    }
}

lazy_static::lazy_static! {
    static ref LOGIN_LIMITER: RateLimiter = RateLimiter::new();
}

async fn login_rate_limited(State(st): State<AppState>, headers: HeaderMap, Json(body): Json<Value>) -> Result<Json<Value>, ApiError> {
    // Extraer IP del header x-forwarded-for o usar fallback
    let ip = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "unknown".to_string());

    if let Err(wait) = LOGIN_LIMITER.check_key(&ip) {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            format!("demasiados intentos; reintente en {:.0}s", wait.as_secs_f64())
        ));
    }
    login(State(st), Json(body)).await
}

// ---------------------------------------------------------------- rutas
pub fn router(st: AppState) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/auth/login", post(login_rate_limited))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/me", get(me))
        .route("/api/config", get(get_config).put(put_config))
        .route("/api/tickets/{id}/return", post(ticket_return))
        .route("/api/reports/sales", get(report_sales))
        .route("/api/registers/current", get(register_current))
        .route("/api/registers/open", post(register_open))
        .route("/api/registers/close", post(register_close))
        .route("/api/registers/summary", get(register_summary))
        .route("/api/scale", get(scale_read))
        .route("/api/ports", get(list_ports))
        .route("/api/print", post(print_escpos))
        .route("/api/advanced/unlock", post(adv_unlock))
        .route("/api/advanced/apply", post(adv_apply))
        .route("/api/{res}", get(list).post(create))
        .route("/api/{res}/{id}", get(detail).put(update).delete(remove))
        .with_state(st)
}

async fn health(State(st): State<AppState>) -> Json<Value> {
    let up = st.pool.read().map(|g| g.is_some()).unwrap_or(false);
    Json(json!({
        "ok": true,
        "mode": if up { "server" } else { "local" },
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

async fn login(State(st): State<AppState>, Json(body): Json<Value>) -> Result<Json<Value>, ApiError> {
    let pool = pool(&st)?;
    let username = body.get("username").and_then(|v| v.as_str()).unwrap_or("").trim().to_lowercase();
    let password = body.get("password").and_then(|v| v.as_str()).unwrap_or("");
    let row = sqlx::query("SELECT * FROM users WHERE username = ? AND active = 1")
        .bind(&username)
        .fetch_optional(&pool)
        .await?
        .ok_or_else(|| ApiError::bad("usuario o contraseña incorrectos"))?;
    let u = row_to_json(&row);
    let hash = u["password_hash"].as_str().unwrap_or("");
    if !bcrypt::verify(password, hash).unwrap_or(false) {
        return Err(ApiError::bad("usuario o contraseña incorrectos"));
    }
    use rand::Rng;
    let token: String = {
        let mut rng = rand::thread_rng();
        (0..48).map(|_| format!("{:02x}", rng.gen::<u8>())).collect()
    };
    let now = now_ms();
    let _ = sqlx::query("DELETE FROM sessions WHERE expires_at < ?").bind(now).execute(&pool).await;
    sqlx::query("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?,?,?,?)")
        .bind(&token)
        .bind(u["id"].as_i64().unwrap_or(0))
        .bind(now)
        .bind(now + 7 * 24 * 3600 * 1000)
        .execute(&pool)
        .await?;
    let mut out = u.clone();
    if let Some(m) = out.as_object_mut() {
        m.remove("password_hash");
    }
    Ok(Json(json!({ "token": token, "user": out })))
}

async fn logout(State(st): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let pool = pool(&st)?;
    if let Some(tok) = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
    {
        let _ = sqlx::query("DELETE FROM sessions WHERE token = ?").bind(tok).execute(&pool).await;
    }
    Ok(Json(json!({ "ok": true })))
}

async fn me(State(st): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let u = auth(&st, &headers).await?;
    Ok(Json(u))
}

async fn list(
    State(st): State<AppState>,
    Path(res): Path<String>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let user = auth(&st, &headers).await?;
    if res == "users" && !role_ok(&user, &["admin"]) {
        return Err(ApiError::forbidden());
    }
    let pool = pool(&st)?;
    let sp = spec(&res).ok_or_else(|| ApiError::nf("recurso desconocido"))?;
    let mut wheres: Vec<String> = Vec::new();
    let mut binds: Vec<W> = Vec::new();
    if let (Some(dc), Some(f), Some(t)) = (
        sp.date_col,
        q.get("from").and_then(|v| v.parse::<i64>().ok()),
        q.get("to").and_then(|v| v.parse::<i64>().ok()),
    ) {
        wheres.push(format!("{dc} >= ? AND {dc} <= ?"));
        binds.push(W::I(f));
        binds.push(W::I(t));
    }
    if let Some(fk) = sp.fk {
        if let Some(v) = q.get(fk).and_then(|v| v.parse::<i64>().ok()) {
            wheres.push(format!("{fk} = ?"));
            binds.push(W::I(v));
        }
    }
    let mut sql = format!("SELECT * FROM {}", sp.table);
    if !wheres.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(&wheres.join(" AND "));
    }
    sql.push_str(" ORDER BY id");
    let mut qq = sqlx::query(&sql);
    for b in binds {
        qq = match b { W::I(v) => qq.bind(v), W::S(v) => qq.bind(v) };
    }
    let rows = qq.fetch_all(&pool).await?;
    Ok(Json(Value::Array(rows.iter().map(row_to_json).collect())))
}

async fn detail(
    State(st): State<AppState>,
    Path((res, id)): Path<(String, i64)>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = auth(&st, &headers).await?;
    if res == "users" && !role_ok(&user, &["admin"]) {
        return Err(ApiError::forbidden());
    }
    let pool = pool(&st)?;
    let sp = spec(&res).ok_or_else(|| ApiError::nf("recurso desconocido"))?;
    let row = sqlx::query(&format!("SELECT * FROM {} WHERE id = ?", sp.table))
        .bind(id)
        .fetch_optional(&pool)
        .await?
        .ok_or_else(|| ApiError::nf("no encontrado"))?;
    if res == "tickets" {
        let lines = sqlx::query("SELECT * FROM ticket_lines WHERE ticket_id = ? ORDER BY id")
            .bind(id)
            .fetch_all(&pool)
            .await?;
        return Ok(Json(json!({
            "ticket": row_to_json(&row),
            "lines": lines.iter().map(row_to_json).collect::<Vec<_>>(),
        })));
    }
    Ok(Json(row_to_json(&row)))
}

async fn create(
    State(st): State<AppState>,
    Path(res): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let user = auth(&st, &headers).await?;
    match res.as_str() {
        "tickets" => return save_ticket(&st, &user, &body, None).await.map(|j| j.into_response()),
        "purchases" => return save_purchase(&st, &user, &body).await.map(|j| j.into_response()),
        _ => {}
    }
    if res == "users" {
        if !role_ok(&user, &["admin"]) {
            return Err(ApiError::forbidden());
        }
    }
    let pool = pool(&st)?;
    let sp = spec(&res).ok_or_else(|| ApiError::nf("recurso desconocido"))?;
    let mut obj = body.as_object().cloned().ok_or_else(|| ApiError::bad("json inválido"))?;
    obj.remove("id");
    if res == "users" {
        match user_password_hash(&obj)? {
            Some(h) => { obj.remove("password"); obj.insert("password_hash".into(), json!(h)); }
            None => { obj.remove("password"); return Err(ApiError::bad("contraseña requerida")); }
        }
        if !obj.contains_key("created_at") {
            obj.insert("created_at".into(), json!(now_ms()));
        }
        if !obj.contains_key("active") {
            obj.insert("active".into(), json!(1));
        }
    }
    let id = insert_obj(&pool, sp.table, sp.cols, &obj).await?;
    obj.insert("id".into(), json!(id));
    Ok(Json(obj).into_response())
}

async fn update(
    State(st): State<AppState>,
    Path((res, id)): Path<(String, i64)>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let user = auth(&st, &headers).await?;
    if res == "tickets" {
        let b = body.clone();
        let t = b.get("ticket").cloned().unwrap_or_else(|| json!({}));
        let mut t = t.as_object().cloned().unwrap_or_default();
        t.insert("id".into(), json!(id));
        // solo reenviar lines si venían en el body (si no, save_ticket las recarga de la BD)
        let mut b2 = json!({ "ticket": t });
        if let Some(lines) = b.get("lines") {
            b2["lines"] = lines.clone();
        }
        return save_ticket(&st, &user, &b2, Some(id)).await.map(|j| j.into_response());
    }
    if res == "users" && !role_ok(&user, &["admin"]) {
        return Err(ApiError::forbidden());
    }
    let pool = pool(&st)?;
    let sp = spec(&res).ok_or_else(|| ApiError::nf("recurso desconocido"))?;
    let mut obj = body.as_object().cloned().ok_or_else(|| ApiError::bad("json inválido"))?;
    obj.remove("id");
    if res == "users" {
        match user_password_hash(&obj)? {
            Some(h) => { obj.remove("password"); obj.insert("password_hash".into(), json!(h)); }
            None => { obj.remove("password"); }
        }
    }
    update_obj(&pool, sp.table, sp.cols, id, &obj).await?;
    obj.insert("id".into(), json!(id));
    Ok(Json(obj).into_response())
}

async fn remove(
    State(st): State<AppState>,
    Path((res, id)): Path<(String, i64)>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let user = auth(&st, &headers).await?;
    if res == "users" && !role_ok(&user, &["admin"]) {
        return Err(ApiError::forbidden());
    }
    let pool = pool(&st)?;
    let sp = spec(&res).ok_or_else(|| ApiError::nf("recurso desconocido"))?;
    sqlx::query(&format!("DELETE FROM {} WHERE id = ?", sp.table))
        .bind(id)
        .execute(&pool)
        .await?;
    if res == "tickets" {
        let _ = sqlx::query("DELETE FROM ticket_lines WHERE ticket_id = ?")
            .bind(id)
            .execute(&pool)
            .await;
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- tickets
async fn save_ticket(
    st: &AppState,
    user: &Value,
    body: &Value,
    id: Option<i64>,
) -> Result<Json<Value>, ApiError> {
    let pool = pool(st)?;
    let mut t = body
        .get("ticket")
        .and_then(|v| v.as_object())
        .cloned()
        .ok_or_else(|| ApiError::bad("ticket inválido"))?;
    let lines_present = body.get("lines").is_some();
    let mut lines = body
        .get("lines")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let status = t
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("abierto")
        .to_string();

    let mut tx = pool.begin().await?;
    let old: Option<String> = match id {
        Some(i) => sqlx::query_scalar("SELECT status FROM tickets WHERE id = ?")
            .bind(i)
            .fetch_optional(&mut *tx)
            .await?,
        None => None,
    };

    let tid = match id {
        None => {
            let number: i64 =
                sqlx::query_scalar("SELECT COALESCE(MAX(number),0)+1 FROM tickets")
                    .fetch_one(&mut *tx)
                    .await?;
            t.insert("number".into(), json!(number));
            if !t.contains_key("opened_at") || t["opened_at"].is_null() {
                t.insert("opened_at".into(), json!(now_ms()));
            }
            if !t.contains_key("user_id") || t["user_id"].is_null() {
                t.insert("user_id".into(), user["id"].clone());
            }
            let new_id = insert_obj(&mut *tx, "tickets", TICKET_COLS, &t).await?;
            t.insert("id".into(), json!(new_id));
            new_id
        }
        Some(i) => {
            update_obj(&mut *tx, "tickets", TICKET_COLS, i, &t).await?;
            // el body puede ser parcial (p. ej. solo status): traer number del repo
            if !t.contains_key("number") {
                let n: Option<i64> =
                    sqlx::query_scalar("SELECT number FROM tickets WHERE id = ?")
                        .bind(i)
                        .fetch_one(&mut *tx)
                        .await?;
                t.insert("number".into(), json!(n.unwrap_or(0)));
            }
            t.insert("id".into(), json!(i));
            i
        }
    };

    // reemplazar líneas
    if !lines_present && id.is_some() {
        // body parcial (p. ej. solo status): conservar las partidas ya guardadas
        let rows = sqlx::query("SELECT * FROM ticket_lines WHERE ticket_id = ?")
            .bind(tid)
            .fetch_all(&mut *tx)
            .await?;
        lines = rows.iter().map(row_to_json).collect();
    }
    sqlx::query("DELETE FROM ticket_lines WHERE ticket_id = ?")
        .bind(tid)
        .execute(&mut *tx)
        .await?;
    let mut stored: Vec<Value> = Vec::new();
    for l in &lines {
        let mut lo = l.as_object().cloned().ok_or_else(|| ApiError::bad("línea inválida"))?;
        lo.remove("id");
        lo.insert("ticket_id".into(), json!(tid));
        insert_obj(&mut *tx, "ticket_lines", LINE_COLS, &lo).await?;
        stored.push(Value::Object(lo));
    }

    // transiciones de stock
    let old_s = old.unwrap_or_else(|| "abierto".to_string());
    if status == "cerrado" && old_s != "cerrado" {
        for l in &stored {
            if let Some(pid) = l["product_id"].as_i64() {
                let qty = l["qty"].as_f64().unwrap_or(0.0);
                sqlx::query("UPDATE products SET stock = stock - ? WHERE id = ?")
                    .bind(qty)
                    .bind(pid)
                    .execute(&mut *tx)
                    .await?;
                let mut mv = Map::new();
                mv.insert("product_id".into(), json!(pid));
                mv.insert("type".into(), json!("salida"));
                mv.insert("qty".into(), json!(qty));
                mv.insert("reason".into(), json!(format!("Venta ticket #{}", t["number"])));
                mv.insert("ref".into(), json!(t["number"].clone()));
                mv.insert("user_id".into(), user["id"].clone());
                mv.insert("created_at".into(), json!(now_ms()));
                insert_obj(&mut *tx, "inventory_movements", MOV_COLS, &mv).await?;
            }
        }
    }
    if status == "cancelado" && old_s == "cerrado" {
        for l in &stored {
            if let Some(pid) = l["product_id"].as_i64() {
                let qty = l["qty"].as_f64().unwrap_or(0.0);
                sqlx::query("UPDATE products SET stock = stock + ? WHERE id = ?")
                    .bind(qty)
                    .bind(pid)
                    .execute(&mut *tx)
                    .await?;
                let mut mv = Map::new();
                mv.insert("product_id".into(), json!(pid));
                mv.insert("type".into(), json!("entrada"));
                mv.insert("qty".into(), json!(qty));
                mv.insert("reason".into(), json!(format!("Cancelación de ticket #{}", t["number"])));
                mv.insert("ref".into(), json!(t["number"].clone()));
                mv.insert("user_id".into(), user["id"].clone());
                mv.insert("created_at".into(), json!(now_ms()));
                insert_obj(&mut *tx, "inventory_movements", MOV_COLS, &mv).await?;
            }
        }
    }

    tx.commit().await?;
    // shortcut: editar un ticket ya cerrado no recalcula stock (cancelar y rehacer sí lo hace)
    Ok(Json(json!({ "ticket": t, "lines": stored })))
}

/// Devolución parcial: descuenta cantidades del ticket, restaura stock y
/// reduce total/pago para que reportes y cortes de caja vean solo lo vendido.
async fn ticket_return(
    State(st): State<AppState>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = auth(&st, &headers).await?;
    if !role_ok(&user, &["admin", "supervisor"]) {
        return Err(ApiError::forbidden());
    }
    let pool = pool(&st)?;
    let mut tx = pool.begin().await?;
    let row = sqlx::query("SELECT * FROM tickets WHERE id = ?")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::nf("ticket no encontrado"))?;
    let mut t = row_to_json(&row).as_object().cloned().unwrap_or_default();
    if t.get("status").and_then(|v| v.as_str()) != Some("cerrado") {
        return Err(ApiError::bad("solo se pueden devolver tickets cerrados"));
    }
    let rows = sqlx::query("SELECT * FROM ticket_lines WHERE ticket_id = ? ORDER BY id")
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
    let mut lines: Vec<Map<String, Value>> = rows
        .iter()
        .map(|r| row_to_json(r).as_object().cloned().unwrap_or_default())
        .collect();
    let items = body.get("items").and_then(|v| v.as_array())
        .ok_or_else(|| ApiError::bad("partidas inválidas"))?;
    let note = body.get("note").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let round2 = |v: f64| (v * 100.0).round() / 100.0;
    let mut amount = 0.0;
    let mut disc_sum = 0.0;
    let mut pct = 19.0;
    for it in items {
        let idx = it.get("index").and_then(|v| v.as_i64()).unwrap_or(-1);
        if idx < 0 { return Err(ApiError::bad("partida inválida")); }
        let q = it.get("qty").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if q <= 0.0 { continue; }
        let l = lines.get_mut(idx as usize).ok_or_else(|| ApiError::bad("partida no encontrada"))?;
        let avail = l.get("qty").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if q > avail { return Err(ApiError::bad("la cantidad supera la partida")); }
        let price = l.get("price").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let dp = l.get("discount_pct").and_then(|v| v.as_f64()).unwrap_or(0.0);
        pct = l.get("tax_pct").and_then(|v| v.as_f64()).unwrap_or(pct);
        let raw = q * price;
        let disc = raw * dp / 100.0;
        amount += raw - disc;
        disc_sum += disc;
        let left = round2(avail - q);
        l.insert("qty".into(), json!(left));
        l.insert("line_total".into(), json!(round2(left * price * (1.0 - dp / 100.0))));
        if let Some(pid) = l.get("product_id").and_then(|v| v.as_i64()) {
            sqlx::query("UPDATE products SET stock = stock + ? WHERE id = ?")
                .bind(q).bind(pid).execute(&mut *tx).await?;
            let mut mv = Map::new();
            mv.insert("product_id".into(), json!(pid));
            mv.insert("type".into(), json!("entrada"));
            mv.insert("qty".into(), json!(q));
            mv.insert("reason".into(), json!(format!("Devolución parcial ticket #{}", t["number"])));
            mv.insert("ref".into(), json!(t["number"].clone()));
            mv.insert("user_id".into(), user["id"].clone());
            mv.insert("created_at".into(), json!(now_ms()));
            insert_obj(&mut *tx, "inventory_movements", MOV_COLS, &mv).await?;
        }
    }
    if amount <= 0.0 { return Err(ApiError::bad("sin cantidades a devolver")); }
    let amount = round2(amount);
    let tax = round2(amount - amount / (1.0 + pct / 100.0));
    let sub = round2(amount - tax);
    for (k, less) in [("total", amount), ("subtotal", sub), ("tax", tax), ("discount", round2(disc_sum)), ("paid", amount)] {
        let v = t.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0) - less;
        t.insert(k.into(), json!(round2(v.max(0.0))));
    }
    update_obj(&mut *tx, "tickets", TICKET_COLS, id, &t).await?;
    let mut remaining = Vec::new();
    for l in &lines {
        let lid = l.get("id").and_then(|v| v.as_i64());
        let left = l.get("qty").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if left <= 0.0 {
            if let Some(lid) = lid {
                sqlx::query("DELETE FROM ticket_lines WHERE id = ?").bind(lid).execute(&mut *tx).await?;
            }
        } else {
            if let Some(lid) = lid {
                update_obj(&mut *tx, "ticket_lines", LINE_COLS, lid, l).await?;
            }
            remaining.push(json!(l));
        }
    }
    let mut ret = Map::new();
    ret.insert("ticket_id".into(), json!(id));
    ret.insert("amount".into(), json!(amount));
    ret.insert("note".into(), json!(note));
    ret.insert("user_id".into(), user["id"].clone());
    ret.insert("created_at".into(), json!(now_ms()));
    let rid = insert_obj(&mut *tx, "ticket_returns", RET_COLS, &ret).await?;
    ret.insert("id".into(), json!(rid));
    tx.commit().await?;
    Ok(Json(json!({ "ticket": t, "lines": remaining, "return": ret, "amount": amount })))
}

async fn save_purchase(st: &AppState, user: &Value, body: &Value) -> Result<Json<Value>, ApiError> {
    let pool = pool(st)?;
    let mut p = body
        .get("purchase")
        .and_then(|v| v.as_object())
        .cloned()
        .ok_or_else(|| ApiError::bad("compra inválida"))?;
    let lines = body
        .get("lines")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if !p.contains_key("created_at") {
        p.insert("created_at".into(), json!(now_ms()));
    }
    if !p.contains_key("user_id") {
        p.insert("user_id".into(), user["id"].clone());
    }

    let mut tx = pool.begin().await?;
    let pid = insert_obj(&mut *tx, "purchases", spec("purchases").unwrap().cols, &p).await?;
    p.insert("id".into(), json!(pid));
    let mut stored: Vec<Value> = Vec::new();
    for l in &lines {
        let mut lo = l.as_object().cloned().ok_or_else(|| ApiError::bad("línea inválida"))?;
        lo.remove("id");
        lo.insert("purchase_id".into(), json!(pid));
        insert_obj(&mut *tx, "purchase_lines", spec("purchase_lines").unwrap().cols, &lo).await?;
        if let Some(prodid) = lo["product_id"].as_i64() {
            let qty = lo["qty"].as_f64().unwrap_or(0.0);
            sqlx::query("UPDATE products SET stock = stock + ? WHERE id = ?")
                .bind(qty)
                .bind(prodid)
                .execute(&mut *tx)
                .await?;
            let mut mv = Map::new();
            mv.insert("product_id".into(), json!(prodid));
            mv.insert("type".into(), json!("entrada"));
            mv.insert("qty".into(), json!(qty));
            mv.insert("reason".into(), json!(format!("Compra #{pid}")));
            mv.insert("ref".into(), json!(pid));
            mv.insert("user_id".into(), user["id"].clone());
            mv.insert("created_at".into(), json!(now_ms()));
            insert_obj(&mut *tx, "inventory_movements", MOV_COLS, &mv).await?;
        }
        stored.push(Value::Object(lo));
    }
    tx.commit().await?;
    Ok(Json(json!({ "purchase": p, "lines": stored })))
}

// ---------------------------------------------------------------- reportes
async fn report_sales(
    State(st): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let _ = auth(&st, &headers).await?;
    let pool = pool(&st)?;
    let from = q.get("from").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    let to = q.get("to").and_then(|v| v.parse::<i64>().ok()).unwrap_or(i64::MAX);
    let tickets = sqlx::query(
        "SELECT * FROM tickets WHERE status = 'cerrado' AND closed_at >= ? AND closed_at <= ? ORDER BY closed_at",
    )
    .bind(from)
    .bind(to)
    .fetch_all(&pool)
    .await?;
    let mut out: Vec<Value> = Vec::new();
    let mut ids: Vec<i64> = Vec::new();
    for t in &tickets {
        let tj = row_to_json(&t);
        if let Some(i) = tj["id"].as_i64() {
            ids.push(i);
        }
        out.push(json!({ "ticket": tj, "lines": Vec::<Value>::new() }));
    }
    if !ids.is_empty() {
        let ph = vec!["?"; ids.len()].join(",");
        let sql = format!("SELECT * FROM ticket_lines WHERE ticket_id IN ({ph}) ORDER BY id");
        let mut qq = sqlx::query(&sql);
        for i in &ids {
            qq = qq.bind(i);
        }
        let lines = qq.fetch_all(&pool).await?;
        for l in &lines {
            let lj = row_to_json(&l);
            if let Some(tid) = lj["ticket_id"].as_i64() {
                if let Some(slot) = out.iter_mut().find(|o| o["ticket"]["id"] == json!(tid)) {
                    slot["lines"].as_array_mut().unwrap().push(lj);
                }
            }
        }
    }
    Ok(Json(json!({ "tickets": out })))
}

// ---------------------------------------------------------------- caja (apertura/cierre)
async fn register_current(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let _ = auth(&st, &headers).await?;
    let pool = pool(&st)?;
    let row = sqlx::query("SELECT * FROM registers WHERE status='abierto' ORDER BY id DESC LIMIT 1")
        .fetch_optional(&pool)
        .await?;
    Ok(Json(match row { Some(r) => row_to_json(&r), None => Value::Null }))
}

async fn register_open(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = auth(&st, &headers).await?;
    let pool = pool(&st)?;
    let existing = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM registers WHERE status='abierto'")
        .fetch_one(&pool).await.unwrap_or(0);
    if existing > 0 {
        return Err(ApiError::bad("ya hay una caja abierta"));
    }
    let amount = body.get("opening_amount").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let name = body.get("name").and_then(|v| v.as_str()).unwrap_or("Caja 1");
    let cashier_id = body.get("cashier_id").and_then(|v| v.as_i64()).or_else(|| user["id"].as_i64());
    let mut obj = Map::new();
    obj.insert("name".into(), json!(name));
    obj.insert("opened_at".into(), json!(now_ms()));
    obj.insert("status".into(), json!("abierto"));
    obj.insert("opening_amount".into(), json!(amount));
    obj.insert("user_id".into(), user["id"].clone());
    obj.insert("cashier_id".into(), json!(cashier_id));
    obj.insert("closed_by".into(), Value::Null);
    obj.insert("notes".into(), json!(""));
    let id = insert_obj(&pool, "registers", spec("registers").unwrap().cols, &obj).await?;
    obj.insert("id".into(), json!(id));
    Ok(Json(Value::Object(obj)))
}

async fn register_summary_for(pool: &MySqlPool, reg_id: i64, opening_amount: f64) -> Result<Value, ApiError> {
    let rows = sqlx::query("SELECT payment_method, total, paid FROM tickets WHERE register_id = ? AND status='cerrado'")
        .bind(reg_id)
        .fetch_all(pool)
        .await?;
    let mut efectivo_t = 0.0f64; let mut tarjeta = 0.0; let mut otro = 0.0; let mut credito = 0.0; let mut abonos_cred = 0.0; let mut n = 0i64;
    for r in &rows {
        let m = r.try_get::<String,_>("payment_method").unwrap_or_default();
        let total = r.try_get::<f64,_>("total").unwrap_or(0.0);
        let paid = r.try_get::<f64,_>("paid").unwrap_or(0.0);
        n += 1;
        match m.as_str() {
            "efectivo" => efectivo_t += total,
            "tarjeta" => tarjeta += total,
            "credito" => { credito += total; abonos_cred += paid; }
            _ => otro += total,
        }
    }
    let efectivo = ((efectivo_t + abonos_cred) * 100.0).round() / 100.0;
    let ventas_dia = ((efectivo_t + tarjeta + otro + credito) * 100.0).round() / 100.0;
    let expected = ((opening_amount + efectivo) * 100.0).round() / 100.0;
    Ok(json!({ "tickets": n, "efectivo_tickets": efectivo_t, "tarjeta": tarjeta, "otro": otro, "credito": credito, "abonos_credito": abonos_cred, "ventas_dia": ventas_dia, "efectivo_en_caja": efectivo, "expected_cash": expected }))
}

async fn register_summary(
    State(st): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let _ = auth(&st, &headers).await?;
    let pool = pool(&st)?;
    let id: i64 = q.get("id").and_then(|v| v.parse().ok()).unwrap_or(0);
    let row = sqlx::query("SELECT * FROM registers WHERE id = ?").bind(id).fetch_optional(&pool).await?
        .ok_or_else(|| ApiError::nf("caja no encontrada"))?;
    let reg = row_to_json(&row);
    let opening = reg["opening_amount"].as_f64().unwrap_or(0.0);
    let summary = register_summary_for(&pool, id, opening).await?;
    Ok(Json(json!({ "register": reg, "summary": summary })))
}

async fn register_close(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = auth(&st, &headers).await?;
    let pool = pool(&st)?;
    let id = body.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
    let counted = body.get("counted_cash").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let notes = body.get("notes").and_then(|v| v.as_str()).unwrap_or("");
    let row = sqlx::query("SELECT * FROM registers WHERE id = ?").bind(id).fetch_optional(&pool).await?
        .ok_or_else(|| ApiError::nf("caja no encontrada"))?;
    let reg = row_to_json(&row);
    if reg["status"].as_str().unwrap_or("") != "abierto" {
        return Err(ApiError::bad("la caja ya está cerrada"));
    }
    let opening = reg["opening_amount"].as_f64().unwrap_or(0.0);
    let summary = register_summary_for(&pool, id, opening).await?;
    let expected = summary["expected_cash"].as_f64().unwrap_or(0.0);
    let closed_at = now_ms();
    let closed_by = user["id"].as_i64();
    sqlx::query("UPDATE registers SET status='cerrado', closed_at=?, expected_cash=?, counted_cash=?, notes=?, closed_by=? WHERE id=?")
        .bind(closed_at).bind(expected).bind(counted).bind(notes).bind(closed_by).bind(id)
        .execute(&pool).await?;
    let mut out = reg.as_object().cloned().unwrap_or_default();
    out.insert("status".into(), json!("cerrado"));
    out.insert("closed_at".into(), json!(closed_at));
    out.insert("expected_cash".into(), json!(expected));
    out.insert("counted_cash".into(), json!(counted));
    out.insert("notes".into(), json!(notes));
    out.insert("closed_by".into(), json!(closed_by));
    Ok(Json(json!({ "register": Value::Object(out), "summary": summary })))
}

// ---------------------------------------------------------------- config
async fn get_config(State(st): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let _ = auth(&st, &headers).await?;
    let pool = pool(&st)?;
    let rows = sqlx::query("SELECT k, v FROM config").fetch_all(&pool).await?;
    let mut m = Map::new();
    for r in &rows {
        let k = r.try_get::<String, _>("k").unwrap_or_default();
        let v = r.try_get::<Option<String>, _>("v").unwrap_or(None).unwrap_or_default();
        m.insert(k, json!(v));
    }
    Ok(Json(Value::Object(m)))
}

async fn put_config(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let user = auth(&st, &headers).await?;
    if !role_ok(&user, &["admin"]) {
        return Err(ApiError::forbidden());
    }
    let pool = pool(&st)?;
    let obj = body.as_object().ok_or_else(|| ApiError::bad("json inválido"))?;
    for (k, v) in obj {
        let s = match v {
            Value::String(s) => s.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        };
        sqlx::query("INSERT INTO config (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)")
            .bind(k)
            .bind(s)
            .execute(&pool)
            .await?;
    }
    Ok(Json(json!({ "ok": true })))
}

// ---------------------------------------------------------------- hardware (solo servidor)
/// Diagnóstico: lista de puertos serie disponibles (báscula/impresora).
async fn list_ports(
    State(st): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let _ = auth(&st, &headers).await?;
    let ports = serialport::available_ports().map_err(|e| ApiError::bad(format!("puertos: {e}")))?;
    let arr: Vec<Value> = ports
        .into_iter()
        .map(|p| json!({ "name": p.port_name, "kind": format!("{:?}", p.port_type) }))
        .collect();
    Ok(Json(json!({ "ports": arr })))
}

async fn scale_read(
    State(st): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let _ = auth(&st, &headers).await?;
    let pool = pool(&st)?;
    let cfg = fetch_config(&pool).await?;
    let port = q
        .get("port")
        .cloned()
        .filter(|s| !s.is_empty())
        .or_else(|| cfg.get("scale_port").cloned().filter(|s| !s.is_empty()))
        .unwrap_or_else(|| default_port());
    let baud: u32 = q
        .get("baud")
        .or_else(|| cfg.get("scale_baud"))
        .and_then(|s| s.parse().ok())
        .unwrap_or(9600);
    if port.is_empty() {
        return Err(ApiError::bad(
            "no hay puerto de báscula configurado (Configuración → báscula)",
        ));
    }
    let res = tokio::task::spawn_blocking(move || read_serial(&port, baud, 1500)).await;
    match res {
        Ok(Ok((raw, weight))) => Ok(Json(json!({ "ok": true, "weight": weight, "raw": raw }))),
        Ok(Err(e)) => Err(ApiError::bad(format!("báscula: {e}"))),
        Err(_) => Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "hilo de báscula falló")),
    }
}

fn default_port() -> String {
    serialport::available_ports()
        .ok()
        .and_then(|p| p.into_iter().next().map(|i| i.port_name))
        .unwrap_or_default()
}

fn read_serial(port: &str, baud: u32, timeout_ms: u64) -> Result<(String, Option<f64>), String> {
    use std::io::Read;
    let mut sp = serialport::new(port, baud)
        .timeout(std::time::Duration::from_millis(300))
        .open()
        .map_err(|e| e.to_string())?;
    let mut buf: Vec<u8> = Vec::new();
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);
    while std::time::Instant::now() < deadline {
        let mut chunk = [0u8; 128];
        match sp.read(&mut chunk) {
            Ok(0) => {}
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::TimedOut => break,
            Err(e) => return Err(e.to_string()),
        }
    }
    let raw = String::from_utf8_lossy(&buf).to_string();
    // shortcut: se toma el primer número del stream; protocolos por modelo de báscula no se parsean
    let weight = first_number(&raw);
    Ok((raw, weight))
}

fn first_number(s: &str) -> Option<f64> {
    let mut cur = String::new();
    let mut neg = false;
    for c in s.chars() {
        if c.is_ascii_digit() || c == '.' {
            cur.push(c);
        } else if c == '-' && cur.is_empty() {
            neg = true;
        } else if c == ' ' && !cur.is_empty() && cur.ends_with('.') {
            // ignora
        } else {
            if !cur.is_empty() {
                if let Ok(v) = cur.parse::<f64>() {
                    return Some(if neg { -v } else { v });
                }
                cur.clear();
                neg = false;
            }
        }
    }
    if !cur.is_empty() {
        if let Ok(v) = cur.parse::<f64>() {
            return Some(if neg { -v } else { v });
        }
    }
    None
}

async fn print_escpos(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let _ = auth(&st, &headers).await?;
    let pool = pool(&st)?;
    let cfg = fetch_config(&pool).await?;
    let text = body.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if text.trim().is_empty() {
        return Err(ApiError::bad("texto vacío"));
    }
    let port = body
        .get("port")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| cfg.get("print_port").cloned().filter(|s| !s.is_empty()))
        .unwrap_or_else(default_port);
    let baud: u32 = body
        .get("baud")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse().ok())
        .or_else(|| cfg.get("print_baud").and_then(|s| s.parse().ok()))
        .unwrap_or(9600);
    if port.is_empty() {
        return Err(ApiError::bad("no hay puerto de impresora configurado"));
    }
    let res = tokio::task::spawn_blocking(move || -> Result<usize, String> {
        use std::io::Write;
        let mut sp = serialport::new(&port, baud)
            .timeout(std::time::Duration::from_millis(2000))
            .open()
            .map_err(|e| e.to_string())?;
        // inicializa ESC/POS, imprime texto + avances de línea
        let mut data: Vec<u8> = vec![0x1B, 0x40];
        data.extend_from_slice(text.as_bytes());
        data.extend_from_slice(b"\n\n\n");
        sp.write_all(&data).map_err(|e| e.to_string())?;
        sp.flush().map_err(|e| e.to_string())?;
        Ok(data.len())
    })
    .await;
    match res {
        Ok(Ok(n)) => Ok(Json(json!({ "ok": true, "bytes": n }))),
        Ok(Err(e)) => Err(ApiError::bad(format!("impresora: {e}"))),
        Err(_) => Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "hilo de impresión falló")),
    }
}

async fn fetch_config(pool: &MySqlPool) -> Result<HashMap<String, String>, ApiError> {
    let rows = sqlx::query("SELECT k, v FROM config").fetch_all(pool).await?;
    let mut m = HashMap::new();
    for r in &rows {
        if let (Ok(k), Ok(v)) = (
            r.try_get::<String, _>("k"),
            r.try_get::<Option<String>, _>("v"),
        ) {
            m.insert(k, v.unwrap_or_default());
        }
    }
    Ok(m)
}

// ------------------------------------------- configuración avanzada
// Cambio de base de datos (local o en la nube): requiere sesión de admin + contraseña.
const ADV_PASS_HASH: &str = "$2b$10$8kXpHLa0hb5H7SWjng1FT.M2InzSHYMbCnYI1HhEB4xt3PHQSoi0K";

async fn adv_auth(st: &AppState, h: &HeaderMap, body: &Value) -> Result<(), ApiError> {
    let u = auth(st, h).await?;
    if !role_ok(&u, &["admin"]) {
        return Err(ApiError::forbidden());
    }
    let pass = body.get("password").and_then(|v| v.as_str()).unwrap_or("");
    if !bcrypt::verify(pass, ADV_PASS_HASH).unwrap_or(false) {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "contraseña incorrecta"));
    }
    Ok(())
}

async fn adv_unlock(
    State(st): State<AppState>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    adv_auth(&st, &h, &body).await?;
    Ok(Json(json!({ "ok": true, "db_url": crate::db_url() })))
}

/// Conecta a la BD indicada, crea el esquema y (opción export) copia los datos
/// actuales. Al guardar se fija la URL en multipoint.conf y se activa el pool.
async fn adv_apply(
    State(st): State<AppState>,
    h: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    adv_auth(&st, &h, &body).await?;
    let url = body
        .get("db_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let action = body.get("action").and_then(|v| v.as_str()).unwrap_or("seed");
    if url.is_empty() {
        return Err(ApiError::bad("falta la URL de la base de datos"));
    }
    if !url.starts_with("mysql://") {
        return Err(ApiError::bad("la URL debe empezar con mysql:// (MySQL o MariaDB)"));
    }
    if action != "seed" && action != "export" {
        return Err(ApiError::bad("opción no válida"));
    }
    let new = crate::db::try_connect(&url)
        .await
        .map_err(|e| ApiError::bad(format!("sin conexión al servidor: {e}")))?;
    crate::db::init(&new)
        .await
        .map_err(|e| ApiError::bad(format!("preparando la base de datos: {e}")))?;
    if action == "export" {
        let old = pool(&st)?;
        crate::db::copy_data(&old, &new)
            .await
            .map_err(|e| ApiError::bad(format!("copiando los datos: {e}")))?;
    }
    crate::save_conf_db(&url)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, format!("guardando multipoint.conf: {e}")))?;
    st.set_pool(Some(new));
    println!("[db] base de datos cambiada a '{url}' ({action})");
    Ok(Json(json!({ "ok": true })))
}
