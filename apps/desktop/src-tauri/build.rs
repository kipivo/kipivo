fn main() {
    println!("cargo:rerun-if-changed=locales");
    println!("cargo:rustc-check-cfg=cfg(bundled_node)");
    println!("cargo:rerun-if-env-changed=KIPIVO_BUNDLED_NODE");
    if std::env::var_os("KIPIVO_BUNDLED_NODE").is_some() {
        println!("cargo:rustc-cfg=bundled_node");
    }
    tauri_build::build()
}
