//! Staying in the system tray: a tray icon that brings the window back, the
//! window's close button hiding it instead of quitting (a setting), and an
//! optional launch at login that starts straight into the tray.

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Window, WindowEvent};
use tauri_plugin_autostart::ManagerExt;

use crate::config;

/// Passed by the login item so the app starts hidden in the tray
pub const HIDDEN_ARG: &str = "--hidden";
const SECTION: &str = "window";

#[derive(Serialize, Deserialize)]
struct Settings {
    #[serde(default = "yes")]
    close_to_tray: bool,
}

fn yes() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Settings { close_to_tray: true }
    }
}

/// Whether this run was started by the login item
pub fn launched_hidden() -> bool {
    std::env::args().any(|a| a == HIDDEN_ARG)
}

/// Bring the main window to the front, un-hiding and un-minimizing it
pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// The tray icon: a click shows the window, its menu shows it or quits
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Show SSH GUI", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("SSH GUI")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// The close button hides the window to the tray when that setting is on
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == "main" && config::load::<Settings>(SECTION).close_to_tray {
            api.prevent_close();
            let _ = window.hide();
        }
    }
}

#[derive(Serialize)]
pub struct AppSettings {
    close_to_tray: bool,
    autostart: bool,
}

#[tauri::command]
pub fn app_settings_get(app: AppHandle) -> AppSettings {
    AppSettings {
        close_to_tray: config::load::<Settings>(SECTION).close_to_tray,
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
    }
}

#[tauri::command]
pub fn app_settings_set(app: AppHandle, close_to_tray: bool, autostart: bool) -> Result<AppSettings, String> {
    config::save(SECTION, &Settings { close_to_tray })?;
    let launcher = app.autolaunch();
    if launcher.is_enabled().unwrap_or(false) != autostart {
        let result = if autostart { launcher.enable() } else { launcher.disable() };
        result.map_err(|e| format!("Could not change launch at login: {e}"))?;
    }
    Ok(app_settings_get(app))
}
