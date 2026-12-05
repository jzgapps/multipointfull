# MultiPointFull

Sistema de Punto de Venta (PDV) reescrito completamente en **Rust**, con las mismas funciones que el original *Abarrotes Punto de Venta* (ver `ANALISIS.md`).

## Dos versiones, un mismo código

| Versión | Cómo se usa | Almacenamiento |
|---|---|---|
| **Web** (GitHub Pages) | Abre `index.html` en el navegador o visita la URL de Pages | `localStorage` del navegador (100% cliente) |
| **Escritorio/Servidor** (`.exe` del Release) | Ejecuta `multipoint-server.exe` y abre `http://localhost:8080` | **MySQL/MariaDB** configurable (local o remota) |

El frontend detecta automáticamente si hay servidor (`/api/health`); si no, trabaja en `localStorage`.

## Módulos
- **Venta**: búsqueda por código/barras/nombre, tickets abiertos múltiples (pendientes), descuentos, cobro con cambio (efectivo/tarjeta/otro), impresión de ticket, teclas de atajo.
- **Productos / Departamentos**: catálogo con costo, precio, IVA, stock, unidad, mínimo.
- **Inventario**: movimientos de entrada/salida/ajuste, alertas de stock mínimo.
- **Clientes**: crédito, abonos e historial.
- **Compras / Proveedores**: recepción con entrada automática a inventario.
- **Caja**: apertura con fondo inicial, corte (esperado vs contado, ventas por método de pago).
- **Reportes**: ventas por período/departamento, productos más vendidos, inventario valorizado, utilidades.
- **Facturación**: simulador de factura electrónica colombiana (XML DIAN de muestra con CUFE — *no timbrado, no fiscal*).
- **Usuarios**: roles `admin`, `supervisor`, `vendedor`, `cajero` con permisos por módulo.
- **Dispositivos** (solo servidor): báscula por puerto serie, impresión ESC/POS por serie.
- **Configuración**: datos fiscales, encabezado/pie de ticket, exportar/importar respaldo JSON.

## Compilar el servidor (Rust)
```powershell
# 1) Crear BD y usuario en MariaDB/MySQL local
pwsh scripts/setup-db.ps1            # crea BD multipointfull + usuario multipoint

# 2) Compilar
cd server
cargo build --release

# 3) Ejecutar
.\target\release\multipoint-server.exe
# Puerto: 8080 (MP_PORT). URL de BD: MP_DB (por defecto mysql://multipoint:...@127.0.0.1/multipointfull)
```
El servidor crea las tablas automáticamente al arrancar y si la BD está vacía siembra datos de ejemplo (usuario `admin` / `admin`).

## API (resumen)
`/api/health`, `/api/auth/{login,logout,me}`, CRUD genérico `GET|POST /api/{recurso}`, `PUT|DELETE /api/{recurso}/{id}`
con recursos: `users, departments, products, inventory_movements, registers, tickets, customers, customer_payments, suppliers, purchases, invoices`.
Especiales: `POST /api/tickets {ticket,lines}` (cierra venta ⇒ descuenta stock), `POST /api/purchases {purchase,lines}` (⇒ incrementa stock), `GET /api/reports/sales`, `GET|PUT /api/config`, `GET /api/scale`, `POST /api/print`.

## Licencia
Uso educativo/personal.
