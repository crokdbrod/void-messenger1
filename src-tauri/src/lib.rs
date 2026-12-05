use std::fs;
use std::path::PathBuf;
use tauri::Manager;

#[tauri::command]
fn save_received_file(
    app: tauri::AppHandle,
    filename: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let safe_name: String = filename
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            _ => c,
        })
        .collect();

    let download_dir: PathBuf = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| format!("Не удалось определить каталог загрузок: {e}"))?;

    fs::create_dir_all(&download_dir)
        .map_err(|e| format!("Ошибка создания каталога: {e}"))?;

    let target = download_dir.join(safe_name);
    fs::write(&target, bytes).map_err(|e| format!("Ошибка записи файла: {e}"))?;

    Ok(target.to_string_lossy().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![save_received_file])
        .run(tauri::generate_context!())
        .expect("Failed to launch Kordon Tauri v2 application");
}
