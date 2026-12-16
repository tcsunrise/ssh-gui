// Hide the console window in release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod config;
mod deploy;
mod files;
mod keys;
mod known_hosts;
mod passwords;
mod sftp;
mod shell;
mod ssh_config;
mod vbox;

use std::time::Duration;
use tauri::Manager;

fn main() {
    deploy::handle_askpass();

    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(shell::Sessions::default())
        .manage(bridge::Bridge::default())
        .setup(|app| {
            bridge::init(app.handle());
            // The frontend shows the window after its first paint; this is a
            // fallback so the window never stays hidden if that fails
            if let Some(window) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(3));
                    let _ = window.show();
                });
            }
            Ok(())
        })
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
            shell::shell_open,
            shell::shell_write,
            shell::shell_resize,
            shell::shell_close,
            sftp::sftp_home,
            sftp::sftp_list,
            sftp::sftp_mkdir,
            sftp::sftp_rename,
            sftp::sftp_remove,
            sftp::sftp_download,
            sftp::sftp_upload,
            files::read_ssh_file,
            files::reveal_ssh_file,
            deploy::deploy_key,
            passwords::password_get,
            passwords::password_set,
            bridge::bridge_status,
            bridge::bridge_update,
            bridge::bridge_regenerate_token,
            bridge::bridge_respond,
            vbox::vbox_status,
            vbox::vbox_set_path,
            vbox::vbox_list,
            vbox::vbox_power,
            vbox::vbox_set_link,
            vbox::wait_tcp,
            vbox::vbox_details,
            vbox::vbox_modify,
            vbox::vbox_snapshots,
            vbox::vbox_snapshot_take,
            vbox::vbox_snapshot_restore,
            vbox::vbox_snapshot_delete,
            vbox::vbox_screenshot,
            vbox::vbox_find_ip,
            vbox::clone::vbox_suggest_ip,
            vbox::clone::vbox_clone,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
