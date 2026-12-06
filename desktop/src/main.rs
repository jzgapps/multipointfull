// MultiPoint Desktop: el mismo núcleo (API + web embebida) dentro de una
// ventana nativa Tauri. La ventana carga http://127.0.0.1:<puerto>/ servido
// por el propio proceso, así que todo el comportamiento del .exe de servidor
// (login, BD, impresión serie, respaldos) es idéntico.
use tauri::{
    webview::DownloadEvent,
    WebviewUrl, WebviewWindowBuilder,
};

fn main() {
    // Arranca el servidor interno y espera a que el puerto esté enlazado
    // (sin abrir navegador: la ventana de Tauri es el "navegador").
    let port = tauri::async_runtime::block_on(multipoint_core::start_server(false));
    let url: tauri::Url = format!("http://127.0.0.1:{port}/").parse().expect("url interna");

    tauri::Builder::default()
        .setup(move |app| {
            let mut wb = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.clone()))
                .title("MultiPoint — Punto de Venta")
                .inner_size(1200.0, 800.0)
                .min_inner_size(980.0, 640.0)
                .center();
            // Diagnóstico opcional: MP_DEVTOOLS_PORT abre el puerto CDP del webview
            // (mismos args por defecto de wry + remote debugging).
            if let Ok(p) = std::env::var("MP_DEVTOOLS_PORT") {
                wb = wb.additional_browser_args(&format!(
                    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={p}"
                ));
            }
            wb = wb
                // Exportaciones (CSV/JSON/XML) y plantillas: el webview descarga
                // <a download> a la carpeta Descargas del usuario.
                .on_download(|_webview, event| match event {
                    DownloadEvent::Requested { url, destination } => {
                        println!("[descarga] {} → {}", url, destination.display());
                        true
                    }
                    DownloadEvent::Finished { url, path, success } => {
                        println!(
                            "[descarga] {} terminada (ok: {}) en {}",
                            url,
                            success,
                            path.as_ref()
                                .map(|p| p.display().to_string())
                                .unwrap_or_else(|| "?".into())
                        );
                        true
                    }
                    _ => true,
                });
            wb.build()?;
            println!("[mp] ventana abierta en http://127.0.0.1:{port}");
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error ejecutando MultiPoint Desktop");
}
