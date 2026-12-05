# ANALISIS.md — Ingeniería inversa de "Abarrotes Punto de Venta" v2.12

**Objeto:** `C:\Program Files (x86)\AbarrotesPDV\Abarrotes.exe`
SHA-256: `5e63084ec0b73eb0febfa868539abca98e36017e7a0711c0a470ec6ea2460b10` · 20.907.384 bytes · PE32 x86

## 1. Métodos usados
| Método | Resultado |
|---|---|
| **Ejecución real** (objetivo pedido) | PID 30200, ventana "Bienvenido a Abarrotes Punto de Venta" → asistente de 1ª configuración → pantalla principal **VENTA**. Capturas: `abarrotes_run.png`, `abarrotes_step*.png`. |
| **REA `inspect_pe_imports`** (Evidence `ev_40a779c81e2fe125564b0d6939f9edea7dbd1fad314bbc421086256ef8be3296`) | Solo 2 imports (kernel32!lstrcpy, comctl32!InitCommonControls): binario protegido/empaquetado, Delphi carga APIs dinámicamente. |
| **REA `inspect_pe_resources`** | Falla: directorio de recursos apunta fuera del rango file-backed (RVA 0x73f194) → confirma protección del empaquetado. |
| **Strings ASCII (unidades .pas, clases, captiones)** | Inventario completo de módulos (ver §3). |
| **Esquema `db/PDVDATA.FDB`** (Firebird) | Tablas/entidades: PRODUCTOS, VENTAS, TICKETS, VENTATICKETS, USUARIOS, CLIENTES, ABONOS, CAJAS, DEPARTAMENTOS, MOVIMIENTOS, IMPUESTOS, INVENTARIO, PAGOS, NOTAS (vía sentencias SQL y nombres referenciados). |

**Conclusión de método:** la descompilación completa NO fue necesaria: ejecución + strings + esquema de BD dieron el inventario funcional. El binario está protegido (packing), por lo que Ghidra no aportaría más sin desempaquetado.

## 2. Ejecución observada (asistente de 1ª corrida)
1. **Bienvenida** — "¡Bienvenido! ... Haz clic en Siguiente para comenzar" (o "Configurar después").
2. **(Paso 2)** — datos generales del negocio.
3. **3 - Configuración del ticket** — encabezado (nombre, dirección, teléfono, RFC), líneas en blanco al inicio/fin, vista previa con columnas **Cant. / Descripción / Importe**, "No. de Artículos", "Total", pie "Gracias por su compra" + URL del sitio.
4. Tras el asistente → **pantalla principal VENTA**:
   - Panel izquierdo: `F1 Venta`, código del producto, "Ticket abierto", venta rápida (INS), etc.
   - Inferior: contador "Productos en la venta actual", `F5-Cambiar`, `F6-Pendiente` (ticket en espera), `Eliminar`, `Total`, `Pagó Con`, `Cambio`, **`F12-Cobrar`**, `Revisar Último Ticket`, `Ventas del día y Devoluciones`, total en `$0.00`.
   - Superior derecho: "Le atiende: **Administrador de la Tienda**" (control de usuarios/cajeros), botón `Salir`.
   - Teclas de función como atajos de venta (estilo PDV clásico).

## 3. Inventario de funciones (por unidades Delphi localizadas en strings)
| Área | Unidades / clases detectadas | Funciones |
|---|---|---|
| **Venta / tickets** | `uVentaRapida`, `ClaseVentaTicket`, `ClaseVentaTicketArticulo`, `uframeTicket`, `udlgDescuento`, `udlgNotasVenta`, `ufrmCambioTkt`, `ufrmHistorialTickets` | Venta rápida, tickets múltiples abiertos, pendientes, descuentos %, notas de venta, cobro con cambio, historial/cancelación de tickets, devoluciones (`DevolverPagoDelTicket`) |
| **Productos / catálogo** | `ufrmProductos`, `ClaseProducto`, `uframeProducto`, `ClaseDepartamento`, `uframeDepartamento`, `uframeCatalogo`, `ClaseCotizador` | Altas/bajas/ediciones, departamentos, precios con impuestos, producto compuesto (recetas), promociones/precios de cotización, unidades |
| **Impuestos** | `ClaseImpuesto`, `obtenerImpuestos`, `ObtenerImpuestosUsados` | Múltiples impuestos por producto (IVA/IEPS), cálculo por línea y total |
| **Inventario** | `ufrmInventario`, `urMovimientoInventario`, `ClaseInventarioEnVenta`, `ClaseReporteInventario` | Existencias, movimientos (entrada/salida/ajuste), descuento automático al vender, devolución a inventario, productos compuestos, reporte de inventario |
| **Clientes / crédito** | `ufrmClientes`, `ClaseCliente`, `ClaseAbono`, `udlgAbono`, `udlgDetalleAbonos`, `uframeSeleccionaCliente` | Altas de clientes, ventas a crédito, abonos, historial de pagos, listado de pagos por cliente |
| **Compras / proveedores** | `ufrmComprar`, `utProveedores` | Compras a proveedores, entrada a inventario |
| **Cajas** | `ClaseCaja`, `dlgInicioCaja`, `ufrmCorte`, `uframeCajero`, `uframeCajerosIniciales` | Apertura de caja con fondo inicial, cierre/corte de caja (esperado vs contado), cajeros iniciales |
| **Usuarios / acceso** | `ClaseUsuario`, `uAcceso` (`AccederUsuario`, `guardarUsuario`), `udlgAcceso`, `ufrmAccesoDenegado`, `dlgActualizacionAUsuarios` | Login por usuario, roles (Administrador de la Tienda), control de acceso denegado, alta/actualización de usuarios |
| **Reportes** | `ClaseReporteVentasPorPeriodo`, `ClaseFacturaDelDia/Mes`, `VentasPorDepartamento`, `ufrmVentas` | Ventas por período, por departamento, factura del día/mes, utilidades |
| **Facturación** | `ufrmFacturar`, `ufrmFacturacion`, `ClaseFacturaEleventa`, `ClaseFacturacionEmisor/Cliente/Contribuyente`, `FacturaElectronica`, `FacturaTipos`, `FacturaReglamentacion` | Facturas CFDI vía servicio externo **Eleventa** (SAT/PAC), emisor/contribuyente, tipos y reglamentación de factura, informes mensuales |
| **Dispositivos** | `dispositivos.xml` (básculas Torrey_MFQ, NCI, CAS_PD-I/II por puerto serie: baudrate, paridad, posición del peso), `ufrmDiagnostico` | Básculas seriales, impresoras de ticket, diagnóstico de dispositivos |
| **Respaldos** | `RespaldoAutomatico.exe`, `RestaurarAnterior.exe`, carpeta `respaldos/`, `db/` | Respaldo automático y restauración de la BD Firebird |
| **Otros** | `ufrmWizard`, `ufrmSplash`, `ufrmTrial`, `ufrmAviso`, `IssSurvey.dll` | Asistente 1ª corrida, splash, prueba/trial, avisos, encuesta de desinstalación (Inno Setup) |

## 4. Stack original
- Delphi (VCL, `TJvWizard` de JVCL), Firebird (`fbclient.dll`/`gds32.dll`), 32 bits.
- Config en XML (`dispositivos.xml`), respaldo en carpeta `respaldos/`, base en `db/PDVDATA.FDB` (6,9 MB).

## 5. Traducción al nuevo sistema (MultiPointFull en Rust)
| Original | MultiPointFull |
|---|---|
| Delphi VCL | Frontend web SPA (vanilla JS) + servidor Rust (Axum) |
| Firebird (`db/PDVDATA.FDB`) | MySQL/MariaDB configurable (BD `multipointfull`, usuario `multipoint`) en modo servidor; `localStorage` en modo web |
| Login/clases de usuario | `/api/auth/*` con sesiones + bcrypt, roles admin/supervisor/vendedor/cajero |
| Báscula serie | `/api/scale` (solo servidor, `serialport`) |
| Impresora ticket | `window.print()` (ESC/POS por driver) + `/api/print` (serie, servidor) |
| Facturación Eleventa | **Simulador de CFDI** (XML de muestra, "NO FISCAL") |
| Respaldo .exe | Exportar/Importar JSON (Configuración) + respaldo manual de la BD |
