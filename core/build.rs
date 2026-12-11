// Los estáticos y scripts se embeben con include_str!: avisar a cargo para
// recompilar cuando cambien (si no, el .exe sigue sirviendo la versión anterior).
fn main() {
    for f in [
        "../../index.html",
        "../../styles.css",
        "../../app.js",
        "../../seed.json",
        "../../setup/req-check.ps1",
        "../../scripts/setup-db.ps1",
    ] {
        println!("cargo:rerun-if-changed={f}");
    }
}
