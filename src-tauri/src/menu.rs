//! The window's menu bar: Settings and About open the app's own dialogs, and a
//! Help menu links to the project pages.

use serde::Serialize;
use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_opener::OpenerExt;

const REPO: &str = "https://github.com/tcsunrise/ssh-gui";

fn item<R: Runtime>(app: &AppHandle<R>, id: &str, text: &str) -> tauri::Result<MenuItem<R>> {
    MenuItem::with_id(app, id, text, true, None::<&str>)
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let sep = || PredefinedMenuItem::separator(app);
    let help = Submenu::with_items(
        app,
        "Help",
        true,
        &[
            &item(app, "homepage", "Project Homepage")?,
            &item(app, "releases", "Release Notes")?,
            &item(app, "issue", "Submit a Bug or Idea")?,
            &sep()?,
            &item(app, "about", "About SSH GUI")?,
        ],
    )?;

    // macOS puts the first submenu under the app name and needs an Edit menu
    // for the copy and paste shortcuts to keep working in the page
    #[cfg(target_os = "macos")]
    {
        let app_menu = Submenu::with_items(
            app,
            "SSH GUI",
            true,
            &[
                &item(app, "about", "About SSH GUI")?,
                &sep()?,
                &MenuItem::with_id(app, "settings", "Settings…", true, Some("Cmd+,"))?,
                &sep()?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?;
        let edit = Submenu::with_items(
            app,
            "Edit",
            true,
            &[
                &PredefinedMenuItem::undo(app, None)?,
                &PredefinedMenuItem::redo(app, None)?,
                &sep()?,
                &PredefinedMenuItem::cut(app, None)?,
                &PredefinedMenuItem::copy(app, None)?,
                &PredefinedMenuItem::paste(app, None)?,
                &PredefinedMenuItem::select_all(app, None)?,
            ],
        )?;
        return Menu::with_items(app, &[&app_menu, &edit, &help]);
    }

    // Elsewhere a plain item in the bar opens the dialog in one click
    #[allow(unreachable_code)]
    Menu::with_items(app, &[&item(app, "settings", "Settings")?, &help])
}

/// What the About dialog shows
#[derive(Clone, Serialize)]
struct AboutInfo {
    name: String,
    version: String,
    tauri: &'static str,
    os: &'static str,
    arch: &'static str,
    repo: &'static str,
}

fn about_info<R: Runtime>(app: &AppHandle<R>) -> AboutInfo {
    let info = app.package_info();
    AboutInfo {
        name: info.name.clone(),
        version: info.version.to_string(),
        tauri: tauri::VERSION,
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        repo: REPO,
    }
}

/// Brings the window forward and asks the page to open one of its dialogs
fn show_dialog<R: Runtime, S: Serialize + Clone>(app: &AppHandle<R>, event: &str, payload: S) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = window.emit_to("main", event, payload);
    }
}

fn open_page<R: Runtime>(app: &AppHandle<R>, page: &str) {
    let url = match page {
        "homepage" => REPO.to_string(),
        "releases" => format!("{REPO}/releases"),
        "issue" => format!("{REPO}/issues/new"),
        _ => return,
    };
    let _ = app.opener().open_url(url, None::<&str>);
}

pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    match event.id().as_ref() {
        "settings" => show_dialog(app, "open-settings", ()),
        "about" => show_dialog(app, "open-about", about_info(app)),
        page => open_page(app, page),
    }
}

/// Opens one of the project's pages (homepage, releases, issue) in the browser
#[tauri::command]
pub fn open_project_page(app: AppHandle, page: String) {
    open_page(&app, &page);
}
