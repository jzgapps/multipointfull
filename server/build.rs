// Embebe el icono de Windows en el .exe (assets/multipoint.ico).
fn main() {
    #[cfg(windows)]
    if let Err(e) = winres::WindowsResource::new()
        .set_icon("assets/multipoint.ico")
        .compile()
    {
        println!("cargo:warning=no se pudo embeber el icono: {e}");
    }
}
