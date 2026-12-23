//! Tells the user before the game expires, even when the app is closed.
//!
//! A copy of the app started with [`FLAG`] runs without a window from login on.
//! It reads what the app last saw on the iPhone and shows a notification.

use std::{
    fs::{File, OpenOptions},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tauri::{AppHandle, Manager};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_notification::NotificationExt;
use tracing::{info, warn};

use crate::error::AppError;

pub const FLAG: &str = "--reminder";

const HOUR: u64 = 60 * 60 * 1000;
const CHECK_INTERVAL: Duration = Duration::from_secs(30 * 60);

/// The parts of the frontend's `preferences.json` that matter here.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Preferences {
    last_game_check: Option<GameCheck>,
    reminder_texts: Option<Texts>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GameCheck {
    expires_at: Option<u64>,
}

/// Written by the frontend, which has the translations.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Texts {
    soon_title: String,
    soon_body: String,
    expired_title: String,
    expired_body: String,
}

/// The last notification shown, so that each one appears once.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Shown {
    expires_at: u64,
    stage: u8,
}

/// 0: nothing to say, 1: two days left, 2: one day left, 3: expired.
fn stage(now: u64, expires_at: u64) -> u8 {
    match expires_at.saturating_sub(now) {
        0 => 3,
        left if left <= 24 * HOUR => 2,
        left if left <= 48 * HOUR => 1,
        _ => 0,
    }
}

/// Returns what to record when a new notification is due.
fn due(now: u64, expires_at: u64, shown: Option<Shown>) -> Option<Shown> {
    let stage = stage(now, expires_at);
    let already = shown
        .filter(|shown| shown.expires_at == expires_at)
        .map_or(0, |shown| shown.stage);
    (stage > already).then_some(Shown { expires_at, stage })
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    app.path()
        .app_data_dir()
        .map_err(|e| AppError::Filesystem("Failed to get the app data folder".into(), e.to_string()))
}

/// Keeps a second reminder from running. The lock lasts as long as the file.
pub fn lock(app: &AppHandle) -> Option<File> {
    let dir = data_dir(app).ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("reminder.lock"))
        .ok()?;
    file.try_lock().ok()?;
    Some(file)
}

fn check(app: &AppHandle) -> Result<(), AppError> {
    let dir = data_dir(app)?;
    let Some(Preferences {
        last_game_check: Some(GameCheck {
            expires_at: Some(expires_at),
        }),
        reminder_texts: Some(texts),
    }) = read_json(&dir.join("preferences.json"))
    else {
        return Ok(());
    };

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64);
    let shown_path = dir.join("reminder.json");
    let Some(shown) = due(now, expires_at, read_json(&shown_path)) else {
        return Ok(());
    };

    let (title, body) = if shown.stage == 3 {
        (texts.expired_title, texts.expired_body)
    } else {
        (texts.soon_title, texts.soon_body)
    };
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| AppError::Misc(format!("Failed to show a notification: {e}")))?;
    info!("Showed expiry reminder {}", shown.stage);

    let json = serde_json::to_vec(&shown)
        .map_err(|e| AppError::Misc(format!("Failed to encode the reminder state: {e}")))?;
    std::fs::write(shown_path, json).map_err(|e| {
        AppError::Filesystem("Failed to save the reminder state".into(), e.to_string())
    })
}

/// Checks regularly until the reminder is turned off.
pub fn run(app: AppHandle, lock: File) {
    tauri::async_runtime::spawn(async move {
        let _lock = lock;
        loop {
            if app.autolaunch().is_enabled().unwrap_or(false) {
                if let Err(e) = check(&app) {
                    warn!("Expiry reminder failed: {e}");
                }
            } else if app.get_webview_window("main").is_none() {
                // On macOS this copy may also be the open app.
                break;
            }
            tokio::time::sleep(CHECK_INTERVAL).await;
        }
        app.exit(0);
    });
}

/// Starts the background copy. It quits by itself if one is already running.
fn start_background() {
    let started = std::env::current_exe()
        .and_then(|exe| std::process::Command::new(exe).arg(FLAG).spawn());
    if let Err(e) = started {
        warn!("Failed to start the expiry reminder: {e}");
    }
}

/// Called when the app opens, for when the background copy is not running.
pub fn resume(app: &AppHandle) {
    if app.autolaunch().is_enabled().unwrap_or(false) {
        start_background();
    }
}

/// macOS runs an app opened from its disk image, or not yet moved to
/// Applications, from a temporary path that is gone at the next login.
fn installed_for_good() -> bool {
    std::env::current_exe().is_ok_and(|exe| {
        let path = exe.to_string_lossy();
        !path.starts_with("/Volumes/") && !path.contains("/AppTranslocation/")
    })
}

#[tauri::command]
pub fn reminder_enabled(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

/// Turns the reminder on or off. Returns false if it cannot be turned on from here.
#[tauri::command]
pub fn set_reminder(app: AppHandle, enabled: bool) -> Result<bool, AppError> {
    if enabled && !installed_for_good() {
        return Ok(false);
    }
    let autolaunch = app.autolaunch();
    let result = if enabled {
        autolaunch.enable()
    } else {
        autolaunch.disable()
    };
    result.map_err(|e| AppError::Misc(format!("Failed to change the reminder: {e}")))?;
    if enabled {
        start_background();
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXPIRES: u64 = 1_000 * HOUR;

    #[test]
    fn picks_the_stage() {
        assert_eq!(stage(EXPIRES - 49 * HOUR, EXPIRES), 0);
        assert_eq!(stage(EXPIRES - 48 * HOUR, EXPIRES), 1);
        assert_eq!(stage(EXPIRES - 24 * HOUR, EXPIRES), 2);
        assert_eq!(stage(EXPIRES, EXPIRES), 3);
        assert_eq!(stage(EXPIRES + HOUR, EXPIRES), 3);
    }

    #[test]
    fn shows_each_stage_once_and_starts_over_after_a_renewal() {
        let now = EXPIRES - 47 * HOUR;
        let first = due(now, EXPIRES, None);
        assert_eq!(
            first,
            Some(Shown {
                expires_at: EXPIRES,
                stage: 1
            })
        );
        assert_eq!(due(now, EXPIRES, first), None);
        assert_eq!(due(EXPIRES, EXPIRES, first).map(|s| s.stage), Some(3));

        let renewed = EXPIRES + 168 * HOUR;
        assert_eq!(due(now, renewed, first), None);
        assert_eq!(due(renewed - HOUR, renewed, first).map(|s| s.stage), Some(2));
    }

    #[test]
    fn reads_the_frontend_preferences() {
        let preferences: Preferences = serde_json::from_str(
            r#"{"lang":"fr","lastGameCheck":{"expiresAt":5,"udid":"x"},
                "reminderTexts":{"soonTitle":"a","soonBody":"b","expiredTitle":"c","expiredBody":"d"}}"#,
        )
        .unwrap();
        assert_eq!(preferences.last_game_check.unwrap().expires_at, Some(5));
        assert_eq!(preferences.reminder_texts.unwrap().expired_body, "d");

        let empty: Preferences = serde_json::from_str(r#"{"lastGameCheck":null}"#).unwrap();
        assert!(empty.last_game_check.is_none() && empty.reminder_texts.is_none());
    }
}
