// MultiPoint Desktop: el mismo núcleo (API + web embebida) dentro de una
// ventana nativa Tauri. La ventana carga http://127.0.0.1:<puerto>/ servido
// por el propio proceso, así que todo el comportamiento del .exe de servidor
// (login, BD, impresión serie, respaldos) es idéntico.
// Sin ventana de consola al abrir el .exe (los logs siguen en `cargo run`).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::Path;

use rfd::{FileDialog, MessageDialog, MessageDialogResult, MessageButtons, MessageLevel};
use tauri::{
    webview::DownloadEvent,
    WebviewUrl, WebviewWindowBuilder,
};

fn main() {
    // Verifica requisitos (MariaDB, BD, WebView2, VC++) antes de abrir la ventana.
    if !multipoint_core::ensure_requirements(true) {
        std::process::exit(1);
    }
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
            // Diagnóstico opcional: MP_DEVTOOLS_PORT abre el puerto CDP del webview.
            if let Ok(p) = std::env::var("MP_DEVTOOLS_PORT") {
                wb = wb.additional_browser_args(&format!(
                    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={p}"
                ));
            }
            wb = wb
                // Exportaciones (CSV/JSON/XML) y plantillas: en el escritorio se
                // elige la carpeta de destino y, al terminar, se pregunta si se
                // abre el archivo o la carpeta.
                .on_download(move |_webview, event| match event {
                    DownloadEvent::Requested { url, mut destination } => {
                        let default_name = destination
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("descarga")
                            .to_string();
                        if let Some(carpeta) = FileDialog::new()
                            .set_title("Guardar archivo")
                            .pick_folder()
                        {
                            *destination = carpeta.join(&default_name);
                            println!("[descarga] {} → {}", url, destination.display());
                            true
                        } else {
                            // El usuario canceló: no se descarga nada.
                            false
                        }
                    }
                    DownloadEvent::Finished { url, path, success } => {
                        if let (Some(p), true) = (path, success) {
                            let p_str = p.display().to_string();
                            println!(
                                "[descarga] {} terminada (ok) en {}",
                                url, p_str
                            );
                            let res = MessageDialog::new()
                                .set_level(MessageLevel::Info)
                                .set_title("Descarga completada")
                                .set_description(format!(
                                    "Se guardó el archivo en la carpeta {}.\n¿Que desea hacer?\n\nSí - Abrir archivo\nNo - Abrir carpeta",
                                    p_str
                                ))
                                .set_buttons(MessageButtons::YesNoCancelCustom(
                                    "Sí".into(),
                                    "No".into(),
                                    "Cancelar".into(),
                                ))
                                .show();
                            match res {
                                MessageDialogResult::Yes => {
                                    let _ = std::process::Command::new("cmd")
                                        .args(["/c", "start", "", &p_str])
                                        .spawn();
                                }
                                MessageDialogResult::No => {
                                    let carpeta = Path::new(&p_str)
                                        .parent()
                                        .unwrap_or(Path::new(""))
                                        .to_path_buf();
                                    let _ = std::process::Command::new("cmd")
                                        .args(["/c", "start", "", &carpeta.display().to_string()])
                                        .spawn();
                                }
                                _ => {}
                            }
                        }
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
