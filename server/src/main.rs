// Binario de servidor: verifica requisitos, arranca el núcleo (API + web
// embebida) y abre el navegador.
// Sin ventana de consola al abrir el .exe (los logs siguen en `cargo run`).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[tokio::main]
async fn main() {
    // El servidor no necesita WebView2 (abre el navegador del sistema).
    if !multipoint_core::ensure_requirements(false) {
        return;
    }
    multipoint_core::start_server(true).await;
    // el serve quedó en una tarea de fondo: mantener vivo el proceso
    std::future::pending::<()>().await;
}
