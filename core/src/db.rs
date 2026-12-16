use sqlx::mysql::MySqlPoolOptions;
use sqlx::{Column, MySqlPool, Row};

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Conecta al servidor MySQL/MariaDB (URL configurable: local o remota).
pub async fn connect(url: &str) -> Option<MySqlPool> {
    match try_connect(url).await {
        Ok(p) => Some(p),
        Err(e) => {
            eprintln!("[db] sin conexion a '{url}': {e}");
            None
        }
    }
}

/// Igual que connect pero devolviendo el motivo del fallo (Configuración avanzada).
pub async fn try_connect(url: &str) -> Result<MySqlPool, String> {
    MySqlPoolOptions::new()
        .max_connections(10)
        .acquire_timeout(std::time::Duration::from_secs(5))
        .connect(url)
        .await
        .map_err(|e| e.to_string())
}

const COPY_TABLES: &[&str] = &[
    "users", "departments", "products", "inventory_movements", "registers",
    "tickets", "ticket_lines", "ticket_returns", "customers", "customer_payments", "suppliers",
    "purchases", "purchase_lines", "invoices", "config",
];

/// Vuelca todos los datos de `from` hacia `to` (que se vacía tabla a tabla).
/// No copia `sessions`: al cambiar de base de datos se cierra la sesión.
pub async fn copy_data(from: &MySqlPool, to: &MySqlPool) -> Result<(), String> {
    for t in COPY_TABLES {
        let rows = sqlx::query(&format!("SELECT * FROM {t}"))
            .fetch_all(from)
            .await
            .map_err(|e| format!("{t}: {e}"))?;
        sqlx::query(&format!("DELETE FROM {t}"))
            .execute(to)
            .await
            .map_err(|e| format!("{t}: {e}"))?;
        if rows.is_empty() {
            continue;
        }
        let cols: Vec<String> = rows[0].columns().iter().map(|c| c.name().to_string()).collect();
        let sql = format!(
            "INSERT INTO {t} ({}) VALUES ({})",
            cols.join(", "),
            vec!["?"; cols.len()].join(", ")
        );
        for row in &rows {
            let j = crate::api::row_to_json(row);
            let mut q = sqlx::query(&sql);
            for c in &cols {
                let v = &j[c.as_str()];
                // valores propios (sin préstamos) para no pelear con las vidas de sqlx
                q = if let Some(i) = v.as_i64() {
                    q.bind(i)
                } else if let Some(f) = v.as_f64() {
                    q.bind(f)
                } else if let Some(s) = v.as_str() {
                    q.bind(s.to_string())
                } else if v.is_null() {
                    q.bind::<Option<String>>(None)
                } else {
                    q.bind(v.to_string())
                };
            }
            q.execute(to).await.map_err(|e| format!("{t}: {e}"))?;
        }
    }
    Ok(())
}

/// Crea las tablas si no existen y siembra datos iniciales.
pub async fn init(pool: &MySqlPool) -> Result<(), String> {
    let schema = include_str!("../schema.sql");
    for stmt in schema.split(';') {
        let s = strip_comments(stmt);
        if s.is_empty() {
            continue;
        }
        if let Err(e) = sqlx::query(&s).execute(pool).await {
            return Err(format!("error aplicando esquema: {e}"));
        }
    }
    migrate_co(pool)
        .await
        .map_err(|e| format!("error en migración colombiana: {e}"))?;
    seed(pool).await.map_err(|e| format!("error sembrando datos: {e}"))?;
    Ok(())
}

/// Migración única a contexto colombiano (NIT/CUFE/IVA 19) con marcador `locale_co`.
async fn migrate_co(pool: &MySqlPool) -> Result<(), sqlx::Error> {
    // migración incremental: devoluciones parciales (v2.7.0)
    let _ = sqlx::query(
        "CREATE TABLE IF NOT EXISTS ticket_returns (
            id INT AUTO_INCREMENT PRIMARY KEY,
            ticket_id INT NOT NULL,
            amount DOUBLE NOT NULL DEFAULT 0,
            note VARCHAR(191) NOT NULL DEFAULT '',
            user_id INT NULL,
            created_at BIGINT NOT NULL,
            KEY idx_returns_ticket (ticket_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    )
    .execute(pool)
    .await;
    let done: Option<String> =
        sqlx::query_scalar("SELECT v FROM config WHERE k = 'locale_co'")
            .fetch_optional(pool)
            .await?;
    if done.is_some() {
        // migración incremental: nombre de caja (v2.5.0)
        let _ = sqlx::query("ALTER TABLE registers ADD COLUMN name VARCHAR(64) NOT NULL DEFAULT 'Caja 1'")
            .execute(pool)
            .await;
        // migración incremental: cajero asignado/cierre (v2.6.0)
        let _ = sqlx::query("ALTER TABLE registers ADD COLUMN cashier_id INT NULL").execute(pool).await;
        let _ = sqlx::query("ALTER TABLE registers ADD COLUMN closed_by INT NULL").execute(pool).await;
        return Ok(());
    }
    // errores ignorados: la columna puede no existir en una BD ya migrada
    let ignores = [
        "ALTER TABLE customers CHANGE COLUMN rfc nit VARCHAR(32) NOT NULL DEFAULT ''",
        "ALTER TABLE invoices CHANGE COLUMN uuid cufe VARCHAR(64) NOT NULL DEFAULT ''",
        "ALTER TABLE invoices CHANGE COLUMN rfc_cliente nit_cliente VARCHAR(32) NOT NULL DEFAULT ''",
        "ALTER TABLE invoices CHANGE COLUMN uso_cfdi tipo_operacion VARCHAR(16) NOT NULL DEFAULT ''",
        "ALTER TABLE invoices MODIFY COLUMN regimen VARCHAR(64) NOT NULL DEFAULT ''",
        "UPDATE config SET k = 'business_nit' WHERE k = 'business_rfc'",
        "UPDATE config SET v = '19' WHERE k = 'tax_pct' AND v = '16'",
        "UPDATE products SET tax_pct = 19 WHERE tax_pct = 16",
    ];
    for sql in ignores {
        let _ = sqlx::query(sql).execute(pool).await;
    }
    sqlx::query(
        "INSERT INTO config (k, v) VALUES ('locale_co', '1') \
         ON DUPLICATE KEY UPDATE v = VALUES(v)",
    )
    .execute(pool)
    .await?;
    println!("[db] datos migrados a contexto colombiano (NIT, IVA 19%, CUFE)");
    Ok(())
}

fn strip_comments(sql: &str) -> String {
    sql.lines()
        .filter(|l| !l.trim_start().starts_with("--"))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

const SEED_JSON: &str = include_str!("../../seed.json");

#[derive(serde::Deserialize)]
struct SeedFile {
    departments: Vec<String>,
    products: Vec<SeedProduct>,
}

#[derive(serde::Deserialize)]
struct SeedProduct {
    sku: String,
    name: String,
    dept: i64,
    cost: f64,
    price: f64,
    stock: f64,
    unit: String,
}

/// Datos semilla compartidos con la version web (`seed.json`).
fn seed_data() -> SeedFile {
    serde_json::from_str(SEED_JSON).unwrap_or(SeedFile {
        departments: Vec::new(),
        products: Vec::new(),
    })
}

async fn seed(pool: &MySqlPool) -> Result<(), sqlx::Error> {
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(pool)
        .await?;
    if n == 0 {
        let hash = bcrypt::hash("admin", bcrypt::DEFAULT_COST).unwrap_or_default();
        sqlx::query(
            "INSERT INTO users (username, password_hash, name, role, active, created_at) \
             VALUES ('admin', ?, 'Administrador', 'admin', 1, ?)",
        )
        .bind(&hash)
        .bind(now_ms())
        .execute(pool)
        .await?;
    }

    let seed = seed_data();

    let deps: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM departments").fetch_one(pool).await?;
    if deps == 0 {
        for (i, name) in seed.departments.iter().enumerate() {
            sqlx::query("INSERT INTO departments (name, sort) VALUES (?, ?)")
                .bind(name)
                .bind(i as i64)
                .execute(pool)
                .await?;
        }
    }

    let prods: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM products").fetch_one(pool).await?;
    if prods == 0 {
        for p in &seed.products {
            sqlx::query(
                "INSERT INTO products (sku, name, department_id, barcode, cost, price, tax_pct, stock, unit, min_stock, active) \
                 VALUES (?, ?, ?, '', ?, ?, 19, ?, ?, 5, 1)",
            )
            .bind(&p.sku)
            .bind(&p.name)
            .bind(p.dept)
            .bind(p.cost)
            .bind(p.price)
            .bind(p.stock)
            .bind(&p.unit)
            .execute(pool)
            .await?;
        }
    }

    let cfg: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM config").fetch_one(pool).await?;
    if cfg == 0 {
        for (k, v) in [
            ("business_name", "Mi Negocio"),
            ("business_nit", "900000000-1"),
            ("business_address", ""),
            ("business_phone", ""),
            ("ticket_header", ""),
            ("ticket_footer", "¡Gracias por su compra!"),
            ("tax_pct", "19"),
            ("currency", "$"),
            ("scale_port", ""),
            ("scale_baud", "9600"),
            ("print_port", ""),
            ("print_baud", "9600"),
        ] {
            sqlx::query("INSERT INTO config (k, v) VALUES (?, ?)")
                .bind(k)
                .bind(v)
                .execute(pool)
                .await?;
        }
    }
    Ok(())
}
