//! Saved login passwords, one per host alias, kept in the OS credential store
//! (Windows Credential Manager, macOS Keychain, Linux keyutils) rather than in
//! `~/.ssh/config`. Logins try them first, and the terminal offers them at
//! `sudo` prompts.

use serde::{Deserialize, Serialize};

use crate::config;
use crate::shell::is_safe_alias;

const SERVICE: &str = "ssh-gui";
/// Section of the app's config file
const SECTION: &str = "passwords";

#[derive(Default, Serialize, Deserialize)]
struct Settings {
    /// Aliases whose typed login password should never be offered for saving
    #[serde(default)]
    never_ask: Vec<String>,
}

/// Whether the user said never to ask about saving the password for `alias`
pub(crate) fn never_ask(alias: &str) -> bool {
    config::load::<Settings>(SECTION).never_ask.iter().any(|a| a == alias)
}

/// Stop (or resume) asking about saving the password for `alias`
pub(crate) fn set_never_ask(alias: &str, never: bool) -> Result<(), String> {
    let mut settings: Settings = config::load(SECTION);
    let listed = settings.never_ask.iter().any(|a| a == alias);
    if never == listed {
        return Ok(());
    }
    if never {
        settings.never_ask.push(alias.to_string());
    } else {
        settings.never_ask.retain(|a| a != alias);
    }
    config::save(SECTION, &settings)
}

fn entry(alias: &str) -> Result<keyring::Entry, String> {
    if !is_safe_alias(alias) {
        return Err(format!("Invalid alias \"{alias}\""));
    }
    keyring::Entry::new(SERVICE, alias).map_err(|e| e.to_string())
}

/// The saved password for `alias`, if any; store errors count as none
pub(crate) fn get(alias: &str) -> Option<String> {
    entry(alias).ok()?.get_password().ok()
}

/// Save the password for `alias`
pub(crate) fn set(alias: &str, password: &str) -> Result<(), String> {
    entry(alias)?.set_password(password).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn password_get(alias: String) -> Option<String> {
    get(&alias)
}

/// Save the password for `alias`, or forget it when `password` is empty or null.
/// Saving one by hand also undoes an earlier "never ask".
#[tauri::command]
pub fn password_set(alias: String, password: Option<String>) -> Result<(), String> {
    match password.filter(|p| !p.is_empty()) {
        Some(p) => {
            set(&alias, &p)?;
            set_never_ask(&alias, false)
        }
        None => match entry(&alias)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        },
    }
}
