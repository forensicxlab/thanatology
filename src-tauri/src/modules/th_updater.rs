use super::update_activity::{UpdateActivity, WorkLease};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const DOWNLOAD_PAGE: &str = "https://www.forensicxlab.com/download";

#[derive(Default)]
pub struct DesktopUpdaterState {
    pending: tokio::sync::Mutex<Option<PendingUpdate>>,
    terminals: Mutex<HashMap<u64, (String, WorkLease)>>,
    next_terminal: AtomicU64,
}

struct PendingUpdate {
    update: Update,
    bytes: Option<Vec<u8>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    notes: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterInfo {
    current_version: String,
    supported: bool,
    reason: Option<String>,
    download_page: &'static str,
    blockers: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    downloaded: u64,
    total: Option<u64>,
}

pub fn begin_work(app: &AppHandle, label: &'static str) -> Result<WorkLease, String> {
    app.state::<UpdateActivity>().begin(label)
}

fn main_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Manage application updates from the main window.".into());
    }
    Ok(())
}

fn unsupported_reason(app: &AppHandle) -> Option<String> {
    if cfg!(target_os = "linux")
        && tauri::utils::platform::bundle_type() != Some(tauri::utils::config::BundleType::AppImage)
    {
        return Some("For this installation, download the latest package from the website.".into());
    }
    if !((cfg!(target_os = "macos") && cfg!(target_arch = "aarch64"))
        || ((cfg!(target_os = "windows") || cfg!(target_os = "linux"))
            && cfg!(target_arch = "x86_64")))
    {
        return Some("Visit the website for downloads for your platform.".into());
    }
    let key = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config.get("pubkey"))
        .and_then(|value| value.as_str())
        .unwrap_or_default();
    if key.trim().is_empty() {
        return Some("This build does not support in-app updates. Download an official release from the website.".into());
    }
    None
}

fn require_supported(app: &AppHandle) -> Result<(), String> {
    match unsupported_reason(app) {
        Some(reason) => Err(reason),
        None => Ok(()),
    }
}

fn window_blockers(app: &AppHandle) -> Vec<String> {
    let mut windows = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| label != "main")
        .map(|(label, window)| format!("Close {}", window.title().unwrap_or(label)))
        .collect::<Vec<_>>();
    windows.sort();
    windows
}

#[tauri::command]
pub fn updater_info(window: WebviewWindow, app: AppHandle) -> Result<UpdaterInfo, String> {
    main_window(&window)?;
    let reason = unsupported_reason(&app);
    let mut blockers = app.state::<UpdateActivity>().blockers()?;
    blockers.extend(window_blockers(&app));
    Ok(UpdaterInfo {
        current_version: app.package_info().version.to_string(),
        supported: reason.is_none(),
        reason,
        download_page: DOWNLOAD_PAGE,
        blockers,
    })
}

#[tauri::command]
pub async fn check_app_update(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, DesktopUpdaterState>,
) -> Result<Option<UpdateInfo>, String> {
    main_window(&window)?;
    require_supported(&app)?;
    let mut pending = state
        .pending
        .try_lock()
        .map_err(|_| "An update operation is already running.")?;
    // A new check invalidates a previous download, including on a network failure.
    *pending = None;
    let update = app
        .updater_builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|error| error.to_string())?
        .check()
        .await
        .map_err(|error| format!("Could not check for updates: {error}"))?;
    let Some(mut update) = update else {
        return Ok(None);
    };
    if update.download_url.scheme() != "https" {
        return Err("The update download must use HTTPS.".into());
    }
    update.timeout = Some(Duration::from_secs(30 * 60));
    let info = UpdateInfo {
        version: update.version.clone(),
        notes: update.body.clone().unwrap_or_default(),
    };
    *pending = Some(PendingUpdate {
        update,
        bytes: None,
    });
    Ok(Some(info))
}

#[tauri::command]
pub async fn download_app_update(
    window: WebviewWindow,
    state: State<'_, DesktopUpdaterState>,
    on_progress: Channel<DownloadProgress>,
) -> Result<(), String> {
    main_window(&window)?;
    let mut pending = state
        .pending
        .try_lock()
        .map_err(|_| "An update operation is already running.")?;
    let pending = pending
        .as_mut()
        .ok_or("Check for updates before downloading.")?;
    pending.bytes = None;
    let mut downloaded = 0u64;
    let bytes = pending
        .update
        .download(
            |length, total| {
                downloaded += length as u64;
                let _ = on_progress.send(DownloadProgress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|error| format!("Could not download and verify the update: {error}"))?;
    // Tauri has verified the mandatory signature before returning these bytes.
    pending.bytes = Some(bytes);
    Ok(())
}

#[tauri::command]
pub async fn install_app_update(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, DesktopUpdaterState>,
) -> Result<(), String> {
    main_window(&window)?;
    require_supported(&app)?;
    let mut pending = state
        .pending
        .try_lock()
        .map_err(|_| "An update operation is already running.")?;
    if pending
        .as_ref()
        .and_then(|item| item.bytes.as_ref())
        .is_none()
    {
        return Err("Download and verify an update before installing.".into());
    }
    // Admission and liveness use one mutex: work cannot race the install check.
    let install = app.state::<UpdateActivity>().begin_install()?;
    let windows = window_blockers(&app);
    if !windows.is_empty() {
        return Err(format!(
            "Save your work before installing. {}.",
            windows.join(". ")
        ));
    }
    if app.state::<crate::ProcessingState>().has_in_flight_work()? {
        return Err("Finish evidence processing before installing.".into());
    }
    let item = pending
        .take()
        .ok_or("The pending update is no longer available.")?;
    let (item, error) = tauri::async_runtime::spawn_blocking(move || {
        let _install = install;
        let bytes = item.bytes.as_deref().unwrap_or_default();
        match item.update.install(bytes) {
            Ok(()) => app.restart(),
            Err(error) => (item, format!("Could not install the update: {error}")),
        }
    })
    .await
    .map_err(|error| format!("Installation failed. Check for updates and retry: {error}"))?;
    *pending = Some(item);
    Err(error)
}

// Embedded terminal tabs can outlive their React view while the PTY exits.
#[tauri::command]
pub fn updater_hold_terminal(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, DesktopUpdaterState>,
) -> Result<u64, String> {
    let lease = begin_work(&app, "Terminal sessions")?;
    let id = state.next_terminal.fetch_add(1, Ordering::Relaxed);
    state
        .terminals
        .lock()
        .map_err(|_| "Cannot track terminal session.")?
        .insert(id, (window.label().to_string(), lease));
    Ok(id)
}

#[tauri::command]
pub fn updater_release_terminal(
    window: WebviewWindow,
    state: State<'_, DesktopUpdaterState>,
    id: u64,
) -> Result<(), String> {
    let mut terminals = state
        .terminals
        .lock()
        .map_err(|_| "Cannot track terminal session.")?;
    if terminals
        .get(&id)
        .is_some_and(|(owner, _)| owner != window.label())
    {
        return Err("Terminal session belongs to another window.".into());
    }
    terminals.remove(&id);
    Ok(())
}

pub fn release_window_terminals(app: &AppHandle, label: &str) {
    if let Ok(mut terminals) = app.state::<DesktopUpdaterState>().terminals.lock() {
        terminals.retain(|_, (owner, _)| owner != label);
    }
}
