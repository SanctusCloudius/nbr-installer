//! Finds out why Windows does not show a connected iPhone.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ServiceState {
    Missing,
    Stopped,
    Running,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    /// The "Apple Mobile Device Service" that iTunes installs.
    pub service: ServiceState,
    /// Whether Apple's software answers, from iTunes or the Apple Devices app.
    pub connected: bool,
    /// Whether Windows itself sees an iPhone or iPad on USB.
    pub phone_seen: bool,
}

/// `sc.exe query` exits with this code when the service is not installed.
#[cfg(any(windows, test))]
const ERROR_SERVICE_DOES_NOT_EXIST: i32 = 1060;

#[cfg(any(windows, test))]
fn service_state(exit_code: Option<i32>, output: &str) -> ServiceState {
    if exit_code == Some(ERROR_SERVICE_DOES_NOT_EXIST) {
        ServiceState::Missing
    } else if output.contains("RUNNING") {
        ServiceState::Running
    } else {
        ServiceState::Stopped
    }
}

/// Apple's vendor id is 05AC. Its phones and tablets use product ids 12xx, which
/// leaves out keyboards and other accessories.
#[cfg(any(windows, test))]
fn lists_a_phone(devices: &str) -> bool {
    devices.to_uppercase().contains("VID_05AC&PID_12")
}

#[cfg(windows)]
async fn run(program: &str, args: &[&str]) -> std::io::Result<(Option<i32>, String)> {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let mut command = std::process::Command::new(program);
    std::os::windows::process::CommandExt::creation_flags(&mut command, CREATE_NO_WINDOW);
    command.args(args);
    let output = tauri::async_runtime::spawn_blocking(move || command.output())
        .await
        .map_err(|e| std::io::Error::other(e.to_string()))??;
    Ok((
        output.status.code(),
        String::from_utf8_lossy(&output.stdout).into_owned(),
    ))
}

/// Returns nothing on systems that need no extra driver.
#[cfg(windows)]
#[tauri::command]
pub async fn device_diagnostics() -> Option<Diagnostics> {
    let service = match run("sc.exe", &["query", "Apple Mobile Device Service"]).await {
        Ok((code, output)) => service_state(code, &output),
        Err(_) => ServiceState::Missing,
    };
    let phone_seen = run("pnputil.exe", &["/enum-devices", "/connected"])
        .await
        .is_ok_and(|(_, output)| lists_a_phone(&output));

    Some(Diagnostics {
        service,
        connected: crate::device::get_usbmuxd().await.is_ok(),
        phone_seen,
    })
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn device_diagnostics() -> Option<Diagnostics> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_service_state() {
        assert_eq!(service_state(Some(1060), ""), ServiceState::Missing);
        assert_eq!(
            service_state(Some(0), "        STATE              : 4  RUNNING"),
            ServiceState::Running
        );
        assert_eq!(
            service_state(Some(0), "        STATE              : 1  STOPPED"),
            ServiceState::Stopped
        );
    }

    #[test]
    fn tells_a_phone_from_a_keyboard() {
        assert!(lists_a_phone(r"USB\VID_05AC&PID_12A8\0000"));
        assert!(!lists_a_phone(r"USB\VID_05AC&PID_024F\0000"));
        assert!(!lists_a_phone(""));
    }
}
