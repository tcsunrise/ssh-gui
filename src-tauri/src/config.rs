//! The app's own settings file, `~/.sshgui/config.json`: one JSON object with
//! a section per feature. Sections the running version does not know are kept.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{Map, Value};

/// Serializes read-modify-write of the file
static LOCK: Mutex<()> = Mutex::new(());

pub fn dir() -> PathBuf {
    dirs::home_dir().unwrap_or_default().join(".sshgui")
}

pub fn path() -> PathBuf {
    dir().join("config.json")
}

fn read_all() -> Map<String, Value> {
    std::fs::read_to_string(path())
        .ok()
        .and_then(|text| serde_json::from_str::<Map<String, Value>>(&text).ok())
        .unwrap_or_default()
}

/// A section, or its default when missing or unreadable
pub fn load<T: DeserializeOwned + Default>(section: &str) -> T {
    let _guard = LOCK.lock().unwrap();
    read_all()
        .remove(section)
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

/// Replace one section, leaving the others as they are
pub fn save<T: Serialize>(section: &str, value: &T) -> Result<(), String> {
    let _guard = LOCK.lock().unwrap();
    let mut all = read_all();
    all.insert(section.to_string(), serde_json::to_value(value).map_err(|e| e.to_string())?);
    std::fs::create_dir_all(dir()).map_err(|e| format!("Cannot create {}: {e}", dir().display()))?;
    let text = serde_json::to_string_pretty(&all).unwrap();
    std::fs::write(path(), text).map_err(|e| format!("Cannot write {}: {e}", path().display()))
}
