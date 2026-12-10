// Embebe el icono y los metadatos de Windows en el .exe (assets/multipoint.ico).
fn main() {
    #[cfg(windows)]
    if let Err(e) = winres::WindowsResource::new()
        .set_icon("assets/multipoint.ico")
        .set("ProductName", "MultiPoint")
        .set("FileDescription", "MultiPoint - Punto de Venta (servidor)")
        .set("CompanyName", "Jeyson Zuñiga (JZG Apps)")
        .set("LegalCopyright", "© 2026 Jeyson Zuñiga. Uso educativo/personal.")
        .compile()
    {
        println!("cargo:warning=no se pudo embeber el icono: {e}");
    }
}
