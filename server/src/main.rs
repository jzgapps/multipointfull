// Binario de servidor: arranca el núcleo (API + web embebida) y abre el navegador.
#[tokio::main]
async fn main() {
    multipoint_core::start_server(true).await;
    // el serve quedó en una tarea de fondo: mantener vivo el proceso
    std::future::pending::<()>().await;
}
