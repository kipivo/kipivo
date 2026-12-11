#![forbid(unsafe_code)]

mod uds_bridge;

use std::collections::HashMap;
use uds_bridge::{RpcBridgeResponse, proxy_rpc_over_uds};

#[tauri::command]
fn kipivo_rpc(
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body_base64: Option<String>,
) -> Result<RpcBridgeResponse, String> {
    proxy_rpc_over_uds(&method, &path, headers, body_base64, None)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![kipivo_rpc])
        .run(tauri::generate_context!())
        .expect("error while running Kipivo Desktop");
}
