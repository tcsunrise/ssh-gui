//! The window's menu bar: a Help menu with links and an About box that shows
//! the version.

use tauri::menu::{AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;

const REPO: &str = "https://github.com/tcsunrise/ssh-gui";

fn item<R: Runtime>(app: &AppHandle<R>, id: &str, text: &str) -> tauri::Result<MenuItem<R>> {
    MenuItem::with_id(app, id, text, true, None::<&str>)
}

fn about<R: Runtime>(app: &AppHandle<R>) -> AboutMetadata<'static> {
    let info = app.package_info();
    AboutMetadata {
        name: Some(info.name.clone()),
        version: Some(info.version.to_string()),
        authors: Some(vec!["Cheng TANG".into()]),
        comments: Some(format!(
            "Desktop SSH manager: ssh config, keys, terminal, SFTP, VirtualBox and Claude Code (MCP).\n\nTauri {} · {} {}",
            tauri::VERSION,
            std::env::consts::OS,
            std::env::consts::ARCH,
        )),
        website: Some(REPO.into()),
        website_label: Some("GitHub".into()),
        icon: app.default_window_icon().map(|i| i.clone().to_owned()),
        ..Default::default()
    }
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
            &PredefinedMenuItem::about(app, Some("About SSH GUI"), Some(about(app)))?,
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
                &PredefinedMenuItem::about(app, None, Some(about(app)))?,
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

    #[allow(unreachable_code)]
    Menu::with_items(app, &[&help])
}

pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    let url = match event.id().as_ref() {
        "homepage" => REPO.to_string(),
        "releases" => format!("{REPO}/releases"),
        "issue" => format!("{REPO}/issues/new"),
        _ => return,
    };
    let _ = app.opener().open_url(url, None::<&str>);
}
