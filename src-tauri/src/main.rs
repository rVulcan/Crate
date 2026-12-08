// Desktop shell for Crate: one window that loads the bundled web app from ../www.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("failed to start Crate");
}
