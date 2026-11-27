//! Explicit user account operations; credentials remain behind native IPC.
use exhume_agent::{auth, config::AgentConfig, providers::runtimes};
use serde::Serialize;
use std::{collections::HashMap, process::Stdio, time::Duration};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{watch, Mutex};

#[derive(Default)]
pub struct AccountAuthState {
    pending: Mutex<HashMap<String, SignInOperation>>,
}

struct SignInOperation {
    owner: String,
    pending: Option<auth::PendingSignIn>,
    cancel: watch::Sender<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignInRequest {
    request_id: String,
}

fn cancel_owned_requests(requests: &mut HashMap<String, SignInOperation>, owner: &str) {
    requests.retain(|_, operation| {
        if operation.owner != owner {
            return true;
        }
        let _ = operation.cancel.send(true);
        false
    });
}
fn cancel_request(
    requests: &mut HashMap<String, SignInOperation>,
    request_id: &str,
    owner: &str,
) -> Result<bool, String> {
    if requests
        .get(request_id)
        .is_some_and(|operation| operation.owner != owner)
    {
        return Err("Sign-in request is unavailable for this window".into());
    }
    if let Some(operation) = requests.remove(request_id) {
        let _ = operation.cancel.send(true);
        return Ok(true);
    }
    Ok(false)
}

pub fn cancel_window_sign_ins(app: &AppHandle, owner: &str) {
    let app = app.clone();
    let owner = owner.to_string();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AccountAuthState>();
        cancel_owned_requests(&mut *state.pending.lock().await, &owner);
    });
}

#[tauri::command]
pub async fn cancel_agent_sign_in(
    window: WebviewWindow,
    state: State<'_, AccountAuthState>,
    request_id: String,
) -> Result<bool, String> {
    cancel_request(
        &mut *state.pending.lock().await,
        &request_id,
        window.label(),
    )
}

#[tauri::command]
pub async fn list_agent_accounts(
    reload_credentials: Option<bool>,
) -> Result<Vec<auth::AccountStatus>, String> {
    if reload_credentials.unwrap_or(false) {
        return auth::refresh_account_status()
            .await
            .map_err(|e| e.to_string());
    }
    tokio::task::spawn_blocking(auth::account_status)
        .await
        .map_err(|_| "Could not load saved account details".to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_agent_api_key(provider: String) -> Result<(), String> {
    if !matches!(
        provider.as_str(),
        "openai" | "mistral" | "claude" | "anthropic"
    ) {
        return Err("Unsupported API-key provider".into());
    }
    tokio::task::spawn_blocking(move || auth::delete_api_key(&format!("thanatology:{provider}")))
        .await
        .map_err(|_| "Could not finish removing the saved API key".to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn begin_agent_sign_in(
    window: WebviewWindow,
    state: State<'_, AccountAuthState>,
    account_id: Option<String>,
) -> Result<SignInRequest, String> {
    let request_id = exhume_agent::ui::unique_id("signin");
    let (cancel, _) = watch::channel(false);
    let mut requests = state.pending.lock().await;
    cancel_owned_requests(&mut requests, window.label());
    if requests.len() >= 8 {
        return Err("Too many account sign-ins are pending".into());
    }
    // Reserve before awaiting local setup, so a superseded begin cannot cancel or
    // overwrite a newer attempt when it finishes later.
    requests.insert(
        request_id.clone(),
        SignInOperation {
            owner: window.label().into(),
            pending: None,
            cancel,
        },
    );
    drop(requests);
    // A renderer may disappear before it receives the request ID. Bound abandoned
    // listeners even if complete/cancel is never invoked by that renderer.
    let expiry_id = request_id.clone();
    let owner = window.label().to_string();
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(300)).await;
        let state = app.state::<AccountAuthState>();
        let _ = cancel_request(&mut *state.pending.lock().await, &expiry_id, &owner);
    });
    let pending = match auth::begin_chatgpt_sign_in(account_id.as_deref()).await {
        Ok(pending) => pending,
        Err(error) => {
            state.pending.lock().await.remove(&request_id);
            return Err(error.to_string());
        }
    };
    let authorization_url = pending.authorization_url.clone();
    let mut requests = state.pending.lock().await;
    let operation = requests
        .get_mut(&request_id)
        .ok_or_else(|| "Sign-in was cancelled or replaced before the browser opened".to_string())?;
    operation.pending = Some(pending);
    drop(requests);
    if window
        .opener()
        .open_url(&authorization_url, None::<&str>)
        .is_err()
    {
        cancel_request(
            &mut *state.pending.lock().await,
            &request_id,
            window.label(),
        )?;
        return Err("Could not open the default browser. No sign-in remains pending; try Sign in with ChatGPT again after configuring a default browser.".into());
    }
    Ok(SignInRequest { request_id })
}

#[tauri::command]
pub async fn complete_agent_sign_in(
    window: WebviewWindow,
    state: State<'_, AccountAuthState>,
    request_id: String,
) -> Result<auth::AccountStatus, String> {
    let mut requests = state.pending.lock().await;
    let operation = requests
        .get_mut(&request_id)
        .filter(|operation| operation.owner == window.label())
        .ok_or_else(|| "Sign-in request is unavailable for this window".to_string())?;
    let pending = operation
        .pending
        .take()
        .ok_or_else(|| "Sign-in is already being completed".to_string())?;
    let mut cancelled = operation.cancel.subscribe();
    drop(requests);
    let result = tokio::select! {
        biased;
        _ = cancelled.changed() => Err("Sign-in cancelled or expired; no pending callback remains".to_string()),
        result = pending.complete() => result.map_err(|error| error.to_string()),
    };
    // Keep the operation addressable while awaiting the browser; cleanup is per request,
    // so a late completion cannot remove a newer attempt from this window.
    state.pending.lock().await.remove(&request_id);
    result
}

#[tauri::command]
pub async fn disconnect_agent_account(
    provider: String,
    account_id: String,
) -> Result<auth::DisconnectResult, String> {
    match provider.as_str() {
        "openai" => auth::disconnect_chatgpt(&account_id).await,
        "mistral" => tokio::task::spawn_blocking(move || auth::disconnect_mistral(&account_id))
            .await
            .map_err(|_| "Could not finish disconnecting the account".to_string())?,
        _ => return Err("Use the official runtime to disconnect this provider".into()),
    }
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_agent_account_models(
    account_id: String,
    allow_credential_access: Option<bool>,
) -> Result<Vec<auth::AccountModel>, String> {
    let allow_credential_access = allow_credential_access.unwrap_or(false);
    if account_id.starts_with("mistral-") {
        if !allow_credential_access {
            return Err("credential_access_required: Allow credential-store access to load this account's models".into());
        }
        auth::mistral_models(&account_id).await
    } else if !allow_credential_access {
        auth::chatgpt_models_cached(&account_id).await
    } else {
        auth::chatgpt_models(&account_id).await
    }
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn import_mistral_agent_account(
    account_id: String,
) -> Result<auth::AccountStatus, String> {
    auth::import_mistral_runtime_credentials(&account_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn native_agent_account_action(
    provider: String,
    action: String,
    runtime_path: Option<String>,
) -> Result<runtimes::RuntimeAccountStatus, String> {
    if !matches!(provider.as_str(), "claude" | "anthropic") {
        return Err("Use the official Mistral setup in a terminal, then import its provisioned API credential".into());
    }
    let config = AgentConfig {
        provider,
        model: String::new(),
        endpoint: String::new(),
        api_key: String::new(),
        auth_mode: auth::AuthMode::Subscription,
        account_id: None,
        runtime_path,
        llm_endpoint: None,
        image_endpoint: None,
        audio_endpoint: None,
    };
    if action != "status" {
        let action = match action.as_str() {
            "login" => runtimes::RuntimeAuthAction::Login,
            "logout" => runtimes::RuntimeAuthAction::Logout,
            _ => return Err("Unknown account operation".into()),
        };
        let mut command =
            runtimes::native_auth_command(&config, action).map_err(|e| e.to_string())?;
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let status = tokio::time::timeout(Duration::from_secs(300), command.status()).await.map_err(|_| "Native sign-in timed out; complete it using exhume-agent --provider claude --auth login".to_string())?.map_err(|e| format!("Could not launch the official runtime: {e}"))?;
        if !status.success() {
            return Err("Native account operation did not succeed. Run exhume-agent --provider claude --auth login in a terminal for the interactive flow.".into());
        }
    }
    runtimes::native_account_status(&config)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod cancellation_tests {
    use super::*;
    fn active(owner: &str) -> (SignInOperation, watch::Receiver<bool>) {
        let (cancel, receiver) = watch::channel(false);
        (
            SignInOperation {
                owner: owner.into(),
                pending: None,
                cancel,
            },
            receiver,
        )
    }
    #[test]
    fn cancellation_is_window_owned_and_notifies_active_completion() {
        let (operation, receiver) = active("settings");
        let mut requests = HashMap::from([("request".into(), operation)]);
        assert!(cancel_request(&mut requests, "request", "another-window").is_err());
        assert!(!*receiver.borrow());
        assert!(cancel_request(&mut requests, "request", "settings").unwrap());
        assert!(*receiver.borrow());
        assert!(requests.is_empty());
        assert!(!cancel_request(&mut requests, "request", "settings").unwrap());
    }
    #[test]
    fn late_expiry_or_cleanup_cannot_remove_a_replacement() {
        let (current, receiver) = active("settings");
        let mut requests = HashMap::from([("current".into(), current)]);
        assert!(!cancel_request(&mut requests, "old", "settings").unwrap());
        assert!(!*receiver.borrow());
        assert!(requests.contains_key("current"));
    }
    #[test]
    fn replacement_or_window_close_preserves_other_windows() {
        let (old, old_receiver) = active("settings");
        let (other, other_receiver) = active("another-window");
        let mut requests = HashMap::from([("old".into(), old), ("other".into(), other)]);
        cancel_owned_requests(&mut requests, "settings");
        assert!(*old_receiver.borrow());
        assert!(!*other_receiver.borrow());
        assert_eq!(requests.len(), 1);
    }
}
