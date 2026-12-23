use futures::FutureExt;
use isideload::{
    SideloadError,
    anisette::{
        AnisetteClientInfo,
        remote_v3::{ANISETTE_STATE_KEY, RemoteV3AnisetteProvider},
    },
    auth::apple_account::{AppleAccount, TwoFactorCallbackParams, TwoFactorCallbackResponse},
    dev::{
        app_ids::{AppIdsApi, ListAppIdsResponse},
        certificates::{CertificatesApi, DevelopmentCertificate},
        developer_session::DeveloperSession,
    },
    sideload::{
        SideloaderBuilder,
        builder::{ExtensionsBehavior, ExtensionsBehaviorSelection, MaxCertsBehavior},
        sideloader::Sideloader,
    },
    util::{
        callbacks::{ExtensionsBehaviorCallbackBox, MaxCertsCallbackBox},
        storage::SideloadingStorage,
    },
};
use keyring::Entry;
use rootcause::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Listener, State, Window};
use tauri_plugin_store::StoreExt;
use tracing::{debug, warn};

use crate::{
    error::AppError,
    secure_storage::create_sideloading_storage,
    sideload::{SideloaderGuard, SideloaderMutex},
};

/// Signs in and returns the Anisette server that worked, tried in the given order.
#[tauri::command]
pub async fn login_new(
    handle: AppHandle,
    window: Window,
    sideloader_state: State<'_, SideloaderMutex>,
    email: String,
    password: String,
    anisette_servers: Vec<String>,
    save_credentials: bool,
) -> Result<String, AppError> {
    let (account, server) = login(&handle, window, &email, &password, anisette_servers).await?;
    let mut sideloader_guard = sideloader_state.lock().unwrap();
    *sideloader_guard = Some(account);

    if save_credentials {
        let pass_entry = Entry::new("iloader", &email).map_err(|e| {
            AppError::KeyringWithMessage(
                "Failed to create entry for credentials".into(),
                e.to_string(),
            )
        })?;
        if pass_entry.get_password().ok().as_deref() != Some(password.as_str()) {
            pass_entry.set_password(&password).map_err(|e| {
                AppError::KeyringWithMessage("Failed to save credentials".into(), e.to_string())
            })?;
        }
        let store = handle
            .store("data.json")
            .map_err(|e| AppError::Misc(format!("Failed to get store: {:?}", e)))?;
        let mut existing_ids = store
            .get("ids")
            .unwrap_or_else(|| Value::Array(vec![]))
            .as_array()
            .cloned()
            .unwrap_or_else(std::vec::Vec::new);
        let value = Value::String(email.clone());
        if !existing_ids.contains(&value) {
            existing_ids.push(value);
        }
        store.set("ids", Value::Array(existing_ids));
    }
    Ok(server)
}

#[tauri::command]
pub async fn login_stored(
    handle: AppHandle,
    window: Window,
    email: String,
    anisette_servers: Vec<String>,
    sideloader_state: State<'_, SideloaderMutex>,
) -> Result<String, AppError> {
    let pass_entry = Entry::new("iloader", &email).map_err(|e| {
        AppError::KeyringWithMessage(
            "Failed to create keyring entry for credentials".to_string(),
            e.to_string(),
        )
    })?;
    let password = pass_entry.get_password().map_err(|e| {
        AppError::KeyringWithMessage("Failed to get credentials".to_string(), e.to_string())
    })?;
    let (account, server) = login(&handle, window, &email, &password, anisette_servers).await?;
    let mut sideloader_guard = sideloader_state.lock().unwrap();
    *sideloader_guard = Some(account);

    Ok(server)
}

#[tauri::command]
pub fn delete_account(handle: AppHandle, email: String) -> Result<(), AppError> {
    let store = handle
        .store("data.json")
        .map_err(|e| AppError::Misc(format!("Failed to get store: {:?}", e)))?;
    let mut existing_ids = store
        .get("ids")
        .unwrap_or_else(|| Value::Array(vec![]))
        .as_array()
        .cloned()
        .unwrap_or_else(std::vec::Vec::new);
    existing_ids.retain(|v| v.as_str().is_none_or(|s| s != email));
    store.set("ids", Value::Array(existing_ids));
    let pass_entry = Entry::new("iloader", &email).map_err(|e| {
        AppError::KeyringWithMessage(
            "Failed to create keyring entry for credentials".into(),
            e.to_string(),
        )
    })?;
    pass_entry.delete_credential().map_err(|e| {
        AppError::KeyringWithMessage("Failed to delete credentials".into(), e.to_string())
    })?;
    Ok(())
}

#[tauri::command]
pub fn logged_in_as(sideloader_state: State<'_, SideloaderMutex>) -> Option<String> {
    let sideloader_guard = sideloader_state.lock().unwrap();
    sideloader_guard
        .as_ref()
        .map(|account| account.get_email().to_string())
}

#[tauri::command]
pub fn invalidate_account(sideloader_state: State<'_, SideloaderMutex>) {
    let mut sideloader_guard = sideloader_state.lock().unwrap();
    *sideloader_guard = None;
}

#[tauri::command]
pub fn reset_anisette_state(
    app: AppHandle, // sideloader_state: State<'_, SideloaderMutex>,
) -> Result<bool, AppError> {
    // I failed to consider when designing the api like this that it would require you to be signed in...
    // maybe i should try thinking ahead
    // let mut sideloader = SideloaderGuard::take(&sideloader_state)?;
    // let provider_guard = sideloader
    //     .get_mut()
    //     .get_dev_session()
    //     .get_anisette_provider();
    // let provider = provider_guard.read().await;
    // let res = provider.reset_anisette_state()?;

    let storage = create_sideloading_storage(&app)?;
    let res = storage.delete(ANISETTE_STATE_KEY)?;
    Ok(res)
}

/// How long the user has to enter a verification code or pick another method.
const TWO_FACTOR_TIMEOUT: Duration = Duration::from_secs(300);

/// The user's answer to the two-factor prompt, sent by the frontend.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum TwoFactorReply {
    Code { code: String },
    Sms { id: u32 },
    Devices,
    Abort,
}

impl From<TwoFactorReply> for TwoFactorCallbackResponse {
    fn from(reply: TwoFactorReply) -> Self {
        match reply {
            TwoFactorReply::Code { code } => Self::SubmitCode(code),
            TwoFactorReply::Sms { id } => Self::SendSms(id),
            TwoFactorReply::Devices => Self::SendToDevices,
            TwoFactorReply::Abort => Self::Abort,
        }
    }
}

/// Apple's "environment mismatch" error: it refuses the machine that the Anisette
/// server describes, before it looks at the password.
const ENVIRONMENT_MISMATCH: i64 = -29004;
/// Apple may lock an account after many refused attempts.
const MAX_REFUSED_ATTEMPTS: u32 = 3;
const ANISETTE_CHECK_TIMEOUT: Duration = Duration::from_secs(8);

fn anisette_url(server: &str) -> String {
    if server.starts_with("http") {
        server.to_string()
    } else {
        format!("https://{server}")
    }
}

async fn anisette_server_answers(url: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(ANISETTE_CHECK_TIMEOUT)
        .build()
    else {
        return false;
    };
    client
        .get(format!("{url}/v3/client_info"))
        .send()
        .await
        .is_ok_and(|response| response.status().is_success())
}

fn is_environment_mismatch(report: &Report) -> bool {
    report.iter_reports().any(|cause| {
        matches!(
            cause.downcast_current_context::<SideloadError>(),
            Some(SideloadError::AuthWithMessage(ENVIRONMENT_MISMATCH, _))
        )
    })
}

/// Tries the servers in order until one works, and returns it with the account.
/// Any error that another server cannot fix, like a wrong password, stops there.
async fn sign_in(
    app: &AppHandle,
    window: &Window,
    email: &str,
    password: &str,
    servers: Vec<String>,
) -> Result<(AppleAccount, String), AppError> {
    let mut last_error = AppError::Anisette("No Anisette server is set".into());
    let mut refused = 0;

    for server in servers {
        let url = anisette_url(&server);
        if !anisette_server_answers(&url).await {
            warn!("Anisette server {server} does not answer");
            last_error = AppError::Anisette(format!("Anisette server {server} does not answer"));
            continue;
        }

        let storage = create_sideloading_storage(app)?;
        let report = match sign_in_with(window, email, password, &url, storage).await {
            Ok(account) => return Ok((account, server)),
            Err(report) => report,
        };

        let mismatch = is_environment_mismatch(&report);
        last_error = AppError::from(report);
        if !mismatch && !matches!(last_error, AppError::Anisette(_)) {
            break;
        }
        warn!("Sign-in failed with Anisette server {server}: {last_error}");
        if mismatch {
            refused += 1;
            if refused == MAX_REFUSED_ATTEMPTS {
                break;
            }
            // Apple remembers the refused machine, so the next server needs a new one.
            create_sideloading_storage(app)?.delete(ANISETTE_STATE_KEY)?;
        }
    }

    Err(last_error)
}

async fn sign_in_with(
    window: &Window,
    email: &str,
    password: &str,
    anisette_url: &str,
    storage: Box<dyn SideloadingStorage>,
) -> Result<AppleAccount, Report> {
    let tfa_closure = {
        let window_clone = window.clone();
        move |params: TwoFactorCallbackParams| {
            let window_clone = window_clone.clone();

            async move {
                let (tx, rx) = std::sync::mpsc::channel::<TwoFactorReply>();
                let handler_id = window_clone.listen("2fa-reply", move |event| {
                    match serde_json::from_str::<TwoFactorReply>(event.payload()) {
                        Ok(reply) => {
                            let _ = tx.send(reply);
                        }
                        // The payload may hold the code, so it is not logged.
                        Err(_) => warn!("Ignored an invalid two-factor reply"),
                    }
                });

                let emitted = window_clone.emit("2fa-required", params);
                if emitted.is_err() {
                    window_clone.unlisten(handler_id);
                }
                emitted.context("Failed to emit 2fa-required event")?;

                let reply = rx.recv_timeout(TWO_FACTOR_TIMEOUT);
                window_clone.unlisten(handler_id);
                if reply.is_err() {
                    let _ = window_clone.emit("2fa-closed", ());
                }

                let reply = reply.context("No verification code was entered in time")?;
                Ok(TwoFactorCallbackResponse::from(reply))
            }
            .boxed()
        }
    };

    AppleAccount::builder(&email.to_lowercase())
        .anisette_provider(
            RemoteV3AnisetteProvider::default_provider()?
                .set_serial_number("0".to_string())
                .set_storage(storage)
                // just temporary while waiting for the anisette servers to start reporting this
                .set_client_info_override(Some(AnisetteClientInfo {
                    client_info:
                        "<MacBookPro17,1> <Mac OS X;27.2.1;26B131> <com.apple.AuthKit/1 (com.apple.akd/1.0)>"
                            .to_string(),
                    user_agent: "akd/1.0 CFNetwork/3896.200.61 Darwin/27.2.0".to_string(),
                }))
                .set_url(anisette_url),
        )
        .login(password, Box::new(tfa_closure))
        .await
}

async fn login(
    app: &AppHandle,
    window: Window,
    email: &str,
    password: &str,
    anisette_servers: Vec<String>,
) -> Result<
    (
        Sideloader<MaxCertsCallbackBox, ExtensionsBehaviorCallbackBox>,
        String,
    ),
    AppError,
> {
    let (mut account, server) = sign_in(app, &window, email, password, anisette_servers).await?;

    debug!("Logged in");

    let dev_session = DeveloperSession::from_account(&mut account).await?;

    debug!("Created developer session");

    let max_certs_callback: MaxCertsCallbackBox =
        Box::new(move |certs: Vec<DevelopmentCertificate>| {
            let window_clone = window.clone();
            Box::pin(async move {
                let cert_infos: Vec<CertificateInfo> = certs
                    .iter()
                    .map(|cert| CertificateInfo {
                        name: cert.name.clone(),
                        certificate_id: cert.certificate_id.clone(),
                        serial_number: cert.serial_number.clone(),
                        machine_name: cert.machine_name.clone(),
                        machine_id: cert.machine_id.clone(),
                    })
                    .collect();
                window_clone.emit("max-certs-reached", cert_infos)?;

                let (tx, rx) = std::sync::mpsc::channel::<Option<Vec<String>>>();
                let handler_id = window_clone.listen("max-certs-response", move |event| {
                    let certs = event.payload();
                    let certs = serde_json::from_str::<Option<Vec<String>>>(certs).unwrap_or(None);
                    let _ = tx.send(certs);
                });

                let result = rx.recv_timeout(Duration::from_secs(300));
                window_clone.unlisten(handler_id);
                Ok(result?)
            })
        });

    // TODO: Team Selection

    let sideloader = SideloaderBuilder::new(dev_session, email.to_lowercase())
        .machine_name("iloader".into())
        .storage(create_sideloading_storage(app)?)
        .extensions_behavior(ExtensionsBehaviorSelection::Fixed(
            ExtensionsBehavior::ReuseMain,
        ))
        .max_certs_behavior(MaxCertsBehavior::Prompt(max_certs_callback))
        .build();

    debug!("Built sideloader");

    Ok((sideloader, server))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CertificateInfo {
    pub name: Option<String>,
    pub certificate_id: Option<String>,
    pub serial_number: Option<String>,
    pub machine_name: Option<String>,
    pub machine_id: Option<String>,
}

#[tauri::command]
pub async fn get_certificates(
    sideloader_state: State<'_, SideloaderMutex>,
) -> Result<Vec<CertificateInfo>, AppError> {
    let mut sideloader = SideloaderGuard::take(&sideloader_state)?;

    let team = sideloader.get_mut().get_team().await?;
    let dev_session = sideloader.get_mut().get_dev_session();

    let certificates = dev_session.list_all_development_certs(&team, None).await?;

    Ok(certificates
        .into_iter()
        .map(|cert| CertificateInfo {
            name: cert.name,
            certificate_id: cert.certificate_id,
            serial_number: cert.serial_number,
            machine_name: cert.machine_name,
            machine_id: cert.machine_id,
        })
        .collect())
}

#[tauri::command]
pub async fn revoke_certificate(
    serial_number: String,
    sideloader_state: State<'_, SideloaderMutex>,
) -> Result<(), AppError> {
    let mut sideloader = SideloaderGuard::take(&sideloader_state)?;

    let team = sideloader.get_mut().get_team().await?;
    let dev_session = sideloader.get_mut().get_dev_session();

    dev_session
        .revoke_development_cert(&team, &serial_number, None)
        .await?;

    Ok(())
}

#[tauri::command]
pub async fn list_app_ids(
    sideloader_state: State<'_, SideloaderMutex>,
) -> Result<ListAppIdsResponse, AppError> {
    let mut sideloader = SideloaderGuard::take(&sideloader_state)?;

    let team = sideloader.get_mut().get_team().await?;
    let dev_session = sideloader.get_mut().get_dev_session();

    let response = dev_session.list_app_ids(&team, None).await?;

    Ok(response.clone())
}

#[tauri::command]
pub async fn delete_app_id(
    app_id_id: String,
    sideloader_state: State<'_, SideloaderMutex>,
) -> Result<(), AppError> {
    let mut sideloader = SideloaderGuard::take(&sideloader_state)?;

    let team = sideloader.get_mut().get_team().await?;
    let dev_session = sideloader.get_mut().get_dev_session();

    dev_session.delete_app_id(&team, &app_id_id, None).await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(json: &str) -> TwoFactorCallbackResponse {
        serde_json::from_str::<TwoFactorReply>(json).unwrap().into()
    }

    #[test]
    fn recognizes_the_environment_mismatch() {
        let error = |code| report!(SideloadError::AuthWithMessage(code, "refused".into()));
        let mismatch: Report = error(ENVIRONMENT_MISMATCH).context("Failed to log in").into();
        let wrong_password: Report = error(-20101).context("Failed to log in").into();
        assert!(is_environment_mismatch(&mismatch));
        assert!(!is_environment_mismatch(&wrong_password));
    }

    #[test]
    fn completes_server_addresses() {
        assert_eq!(anisette_url("ani.example"), "https://ani.example");
        assert_eq!(anisette_url("http://localhost:1"), "http://localhost:1");
    }

    #[test]
    fn reads_every_two_factor_reply() {
        assert!(matches!(
            parse(r#"{"kind":"code","code":"012345"}"#),
            TwoFactorCallbackResponse::SubmitCode(code) if code == "012345"
        ));
        assert!(matches!(
            parse(r#"{"kind":"sms","id":1}"#),
            TwoFactorCallbackResponse::SendSms(1)
        ));
        assert!(matches!(
            parse(r#"{"kind":"devices"}"#),
            TwoFactorCallbackResponse::SendToDevices
        ));
        assert!(matches!(
            parse(r#"{"kind":"abort"}"#),
            TwoFactorCallbackResponse::Abort
        ));
    }
}
