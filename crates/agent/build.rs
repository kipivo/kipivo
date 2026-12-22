use std::{env, fs, path::PathBuf};

fn main() {
    copy("KIPIVO_AGENT_BUNDLE", "agent.mjs");
    copy("KIPIVO_SERVICE_BUNDLE", "service.mjs");
}

fn copy(variable: &str, file: &str) {
    println!("cargo:rerun-if-env-changed={variable}");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join(file);
    if let Some(path) = env::var_os(variable) {
        println!("cargo:rerun-if-changed={}", PathBuf::from(&path).display());
        fs::copy(path, out).expect("build the bundled Kipivo runtime first");
    } else {
        // Standalone Cargo checks and binding generation need no JavaScript build.
        fs::write(out, []).unwrap();
    }
}
