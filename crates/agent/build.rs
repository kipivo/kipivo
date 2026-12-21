use std::{env, fs, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-env-changed=KIPIVO_AGENT_BUNDLE");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("agent.mjs");
    if let Some(path) = env::var_os("KIPIVO_AGENT_BUNDLE") {
        println!("cargo:rerun-if-changed={}", PathBuf::from(&path).display());
        fs::copy(path, out).expect("build the bundled Kipivo agent first");
    } else {
        // Standalone Cargo checks and binding generation need no JavaScript build.
        fs::write(out, []).unwrap();
    }
}
