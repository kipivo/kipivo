#[derive(Default)]
pub struct Provision;

#[tauri::command]
pub fn ensure_runner() -> Result<String, String> {
    Ok("".into())
}
