// Hide the console window in release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod files;
mod keys;
mod known_hosts;
mod terminal;
mod ssh_config;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .invoke_handler(tauri::generate_handler![
            ssh_config::list_hosts,
            ssh_config::save_host,
            ssh_config::import_hosts,
            ssh_config::delete_host,
            keys::list_keys,
            keys::generate_key,
            keys::read_public_key,
            keys::delete_key,
            known_hosts::list_known_hosts,
            known_hosts::remove_known_hosts,
            terminal::open_terminal,
            files::read_ssh_file,
            files::reveal_ssh_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
