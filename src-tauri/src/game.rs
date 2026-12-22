//! Finds, downloads and installs the current Naruto Blazing Revival build.

use std::{
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

use reqwest::Url;
use serde::Serialize;
use tauri::{AppHandle, Manager, State, Window};

use crate::{
    device::DeviceInfoMutex,
    error::AppError,
    operation::Operation,
    sideload::{SideloaderMutex, sideload},
};

/// Public page listing the current builds. Publishing a new game version only
/// requires updating this page, not the installer.
const GAME_PAGE: &str = "https://cdn.nbrevival.uk/client/beta/";
const GAME_HOST: &str = "cdn.nbrevival.uk";

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GameBuild {
    pub version: String,
    pub url: String,
}

/// "NBRC3.00.204.ipa" -> "3.00.204"
fn version_from_file_name(name: &str) -> Option<String> {
    let version = name
        .strip_suffix(".ipa")?
        .trim_start_matches(|c: char| !c.is_ascii_digit());
    let valid = !version.is_empty()
        && version
            .split('.')
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()));
    valid.then(|| version.to_string())
}

fn version_key(version: &str) -> Vec<u64> {
    version
        .split('.')
        .map(|part| part.parse().unwrap_or(0))
        .collect()
}

/// Returns the newest IPA linked from the page, ignoring links to other hosts.
fn find_latest_ipa(html: &str) -> Option<GameBuild> {
    let base = Url::parse(GAME_PAGE).ok()?;
    html.split("href=\"")
        .skip(1)
        .filter_map(|rest| {
            let href = rest.split('"').next()?;
            let url = base.join(href).ok()?;
            if url.scheme() != "https" || url.host_str() != Some(GAME_HOST) {
                return None;
            }
            let version = version_from_file_name(url.path().rsplit('/').next()?)?;
            Some(GameBuild {
                version,
                url: url.to_string(),
            })
        })
        .max_by_key(|build| version_key(&build.version))
}

fn http_client() -> Result<reqwest::Client, AppError> {
    reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        // Applies to each read, so a slow but steady download is never cut off.
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| AppError::Download(e.to_string()))
}

async fn fetch_latest_game() -> Result<GameBuild, AppError> {
    let html = http_client()?
        .get(GAME_PAGE)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| AppError::Download(format!("Failed to open the game download page: {e}")))?
        .text()
        .await
        .map_err(|e| AppError::Download(format!("Failed to read the game download page: {e}")))?;

    find_latest_ipa(&html).ok_or_else(|| {
        AppError::Download("No iOS version was found on the game download page".into())
    })
}

async fn download_game(url: &str, dest: &Path, op: &Operation<'_>) -> Result<(), AppError> {
    let mut response = http_client()?
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| AppError::Download(format!("Failed to download the game: {e}")))?;

    let write_error =
        |e: std::io::Error| AppError::Filesystem("Failed to save the game".into(), e.to_string());

    let total = response.content_length().unwrap_or(0);
    let mut file = std::fs::File::create(dest).map_err(write_error)?;
    let mut downloaded: u64 = 0;
    let mut last_percent = 0;
    let mut is_zip = false;

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| AppError::Download(format!("The game download was interrupted: {e}")))?
    {
        if downloaded == 0 {
            is_zip = chunk.starts_with(b"PK");
        }
        file.write_all(&chunk).map_err(write_error)?;
        downloaded += chunk.len() as u64;

        if total > 0 {
            let percent = (downloaded * 100 / total).min(100) as u8;
            if percent > last_percent {
                last_percent = percent;
                op.progress("download", percent)?;
            }
        }
    }
    file.flush().map_err(write_error)?;

    if total > 0 && downloaded != total {
        return Err(AppError::Download(format!(
            "The game download is incomplete ({downloaded} of {total} bytes)"
        )));
    }
    if !is_zip {
        return Err(AppError::Download(
            "The downloaded file is not a valid IPA".into(),
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn latest_game() -> Result<GameBuild, AppError> {
    fetch_latest_game().await
}

#[tauri::command]
pub async fn install_game_operation(
    handle: AppHandle,
    window: Window,
    device_state: State<'_, DeviceInfoMutex>,
    sideloader_state: State<'_, SideloaderMutex>,
) -> Result<(), AppError> {
    let op = Operation::new("install_game".to_string(), &window);

    op.start("download")?;
    let build = op.fail_if_err("download", fetch_latest_game().await)?;
    let dest: PathBuf = op
        .fail_if_err(
            "download",
            handle
                .path()
                .temp_dir()
                .map_err(|e| AppError::Filesystem("Failed to get temp dir".into(), e.to_string())),
        )?
        .join("nbr-installer-game.ipa");

    let downloaded = download_game(&build.url, &dest, &op).await;
    if downloaded.is_err() {
        std::fs::remove_file(&dest).ok();
    }
    op.fail_if_err("download", downloaded)?;
    op.move_on("download", "install")?;

    let installed = sideload(
        device_state,
        sideloader_state,
        dest.to_string_lossy().to_string(),
    )
    .await;
    std::fs::remove_file(&dest).ok();
    op.fail_if_err("install", installed)?;

    op.complete("install")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_ipa_and_ignores_the_apk() {
        let html = r#"<a class="dl" href="https://cdn.nbrevival.uk/client/beta/NBRC3.00.204.apk">A</a>
            <a class="dl" href="https://cdn.nbrevival.uk/client/beta/NBRC3.00.204.ipa">i</a>"#;
        assert_eq!(
            find_latest_ipa(html),
            Some(GameBuild {
                version: "3.00.204".into(),
                url: "https://cdn.nbrevival.uk/client/beta/NBRC3.00.204.ipa".into(),
            })
        );
    }

    #[test]
    fn picks_the_highest_version_and_accepts_relative_links() {
        let html = r#"<a href="NBRC3.00.99.ipa">1</a><a href="NBRC3.00.204.ipa">2</a>"#;
        assert_eq!(find_latest_ipa(html).unwrap().version, "3.00.204");
    }

    #[test]
    fn rejects_other_hosts_and_plain_http() {
        let html = r#"<a href="https://example.com/NBRC9.0.ipa">1</a>
            <a href="http://cdn.nbrevival.uk/client/beta/NBRC9.0.ipa">2</a>"#;
        assert_eq!(find_latest_ipa(html), None);
    }
}
