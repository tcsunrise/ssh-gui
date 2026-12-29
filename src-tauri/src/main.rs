// Hide the console window in release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod config;
mod deploy;
mod files;
mod keys;
mod known_hosts;
mod menu;
mod passwords;
mod sftp;
mod shell;
mod ssh_config;
mod tray;
mod vbox;

use std::time::Duration;
use tauri::webview::PageLoadEvent;
use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;

fn main() {
    deploy::handle_askpass();

    // Started by the login item: stay in the tray until the user opens the window
    let hidden = tray::launched_hidden();

    let app = tauri::Builder::default()
        // First, so a second launch only brings the running window forward
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| tray::show_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec![tray::HIDDEN_ARG])))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .menu(menu::build)
        .on_menu_event(menu::on_event)
        .manage(shell::Sessions::default())
        .manage(bridge::Bridge::default())
        // The window starts hidden (no blank flash) and is shown once the page has loaded.
        // Not left to the frontend: a hidden WebView may never run requestAnimationFrame.
        .on_page_load(move |webview, payload| {
            if payload.event() == PageLoadEvent::Finished && !hidden {
                let _ = webview.window().show();
            }
        })
        .on_window_event(tray::on_window_event)
        .setup(move |app| {
            bridge::init(app.handle());
            tray::setup(app.handle())?;
            // A last resort so the window never stays hidden if the page load event is missed
            if let Some(window) = app.get_webview_window("main").filter(|_| !hidden) {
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
            tray::app_settings_get,
            tray::app_settings_set,
            menu::open_project_page,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_app, _event| {
        // macOS: clicking the Dock icon brings back a window hidden to the tray
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = _event {
            tray::show_main(_app);
        }
    });
}
