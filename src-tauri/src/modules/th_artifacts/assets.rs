//! Tauri admission/transport for indexed Signal media. Crypto and the persistent
//! catalogue remain reusable Exhume APIs. Queued requests share ProcessingState.
use crate::{ProcessingEntry, ProcessingState, ProcessingTaskKind};
use exhume_artefacts::assets::{self as attachment, Rendition};
use exhume_indexer::{
    assets::{self, AssetLimits},
    recovery::RecoveryScope,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, Weak,
    },
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

#[derive(Debug, Serialize)]
pub struct AssetApiError {
    code: String,
    message: String,
}
fn api(code: &str, message: &str) -> AssetApiError {
    AssetApiError {
        code: code.into(),
        message: message.into(),
    }
}
fn internal(_: impl std::fmt::Display) -> AssetApiError {
    api(
        "internal",
        "Attachment recovery could not finish. Refresh the conversation and retry.",
    )
}
impl From<assets::AssetError> for AssetApiError {
    fn from(error: assets::AssetError) -> Self {
        Self {
            code: serde_json::to_value(error.code)
                .ok()
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_else(|| "internal".into()),
            message: error.to_string(),
        }
    }
}
fn cancelled() -> AssetApiError {
    api("cancelled", "Attachment recovery cancelled.")
}

struct Request {
    scope: RecoveryScope,
    cancel: Arc<AtomicBool>,
}
/// Scheduling only: admitted workers use the existing evidence task tracker.
pub(crate) struct AssetRequests {
    requests: Arc<Mutex<HashMap<String, Request>>>,
    lanes: Mutex<HashMap<i64, Weak<Semaphore>>>,
    global: Arc<Semaphore>,
}
impl Default for AssetRequests {
    fn default() -> Self {
        Self {
            requests: Default::default(),
            lanes: Default::default(),
            global: Arc::new(Semaphore::new(2)),
        }
    }
}
struct Registration {
    requests: Arc<Mutex<HashMap<String, Request>>>,
    id: String,
    cancel: Arc<AtomicBool>,
    lane: Arc<Semaphore>,
    global: Arc<Semaphore>,
}
impl Drop for Registration {
    fn drop(&mut self) {
        if let Ok(mut requests) = self.requests.lock() {
            requests.remove(&self.id);
        }
    }
}
impl AssetRequests {
    fn register(&self, id: &str, scope: RecoveryScope) -> Result<Registration, AssetApiError> {
        if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
            return Err(api("invalid_request", "Invalid attachment request ID."));
        }
        let mut requests = self.requests.lock().map_err(internal)?;
        if requests.len() >= 128 || requests.contains_key(id) {
            return Err(api(
                "busy",
                "Too many attachment requests. Retry after the current requests finish.",
            ));
        }
        let mut lanes = self.lanes.lock().map_err(internal)?;
        lanes.retain(|_, lane| lane.strong_count() > 0);
        let lane = lanes
            .get(&scope.evidence_id)
            .and_then(Weak::upgrade)
            .unwrap_or_else(|| Arc::new(Semaphore::new(1)));
        lanes.insert(scope.evidence_id, Arc::downgrade(&lane));
        let cancel = Arc::new(AtomicBool::new(false));
        requests.insert(
            id.into(),
            Request {
                scope,
                cancel: cancel.clone(),
            },
        );
        Ok(Registration {
            requests: self.requests.clone(),
            id: id.into(),
            cancel,
            lane,
            global: self.global.clone(),
        })
    }
    fn cancel(&self, id: &str, scope: RecoveryScope) -> Result<(), AssetApiError> {
        let requests = self.requests.lock().map_err(internal)?;
        if let Some(request) = requests.get(id).filter(|r| r.scope == scope) {
            request.cancel.store(true, Ordering::Relaxed);
        }
        Ok(())
    }
}
async fn permit(
    semaphore: Arc<Semaphore>,
    cancel: &AtomicBool,
) -> Result<OwnedSemaphorePermit, AssetApiError> {
    let cancelled = async {
        loop {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
    };
    tokio::select! {value=semaphore.acquire_owned()=>value.map_err(internal),_=cancelled=>Err(self::cancelled())}
}
fn validate(scope: RecoveryScope) -> Result<(), AssetApiError> {
    if scope.evidence_id <= 0 || scope.partition_id <= 0 {
        Err(api(
            "invalid_scope",
            "Select a valid evidence and partition.",
        ))
    } else {
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetResponse {
    asset_id: String,
    url: String,
    mime: Option<String>,
    size: u64,
    sha256: String,
    source_sha256: String,
    authentication: String,
    metadata_hash_checked: bool,
    cache_hit: bool,
    rendition: Rendition,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssetRequest {
    evidence_id: i64,
    partition_id: i64,
    reference_id: i64,
    generation: String,
    rendition: Rendition,
    request_id: String,
}
impl AssetRequest {
    fn scope(&self) -> RecoveryScope {
        RecoveryScope {
            evidence_id: self.evidence_id,
            partition_id: self.partition_id,
        }
    }
}

#[tauri::command]
pub async fn get_asset_generation(
    app: AppHandle,
    evidence_id: i64,
) -> Result<String, AssetApiError> {
    if evidence_id <= 0 {
        return Err(api("invalid_scope", "Select a valid evidence."));
    }
    let pool = super::recovery::open_analysis(&app, evidence_id)
        .await
        .map_err(internal)?
        .ok_or_else(|| {
            api(
                "stale_reference",
                "This analysis is unavailable. Refresh the evidence.",
            )
        })?;
    let generation = assets::asset_generation(&pool).await.map_err(Into::into);
    pool.close().await;
    generation
}

#[tauri::command]
pub async fn cancel_attachment(
    app: AppHandle,
    evidence_id: i64,
    partition_id: i64,
    request_id: String,
) -> Result<(), AssetApiError> {
    let scope = RecoveryScope {
        evidence_id,
        partition_id,
    };
    validate(scope)?;
    app.state::<ProcessingState>()
        .asset_requests
        .cancel(&request_id, scope)
}

#[tauri::command]
pub async fn prepare_attachment(
    app: AppHandle,
    request: AssetRequest,
) -> Result<AssetResponse, AssetApiError> {
    dispatch(app, request, None).await
}
#[tauri::command]
pub async fn save_attachment(
    app: AppHandle,
    request: AssetRequest,
    destination: String,
) -> Result<AssetResponse, AssetApiError> {
    let path = PathBuf::from(destination);
    if !path.is_absolute() || path.file_name().is_none() {
        return Err(api(
            "invalid_destination",
            "Choose an absolute destination filename.",
        ));
    }
    dispatch(app, request, Some(path)).await
}
async fn dispatch(
    app: AppHandle,
    request: AssetRequest,
    destination: Option<PathBuf>,
) -> Result<AssetResponse, AssetApiError> {
    let scope = request.scope();
    validate(scope)?;
    if request.reference_id <= 0
        || request.generation.len() != 32
        || !request.generation.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(api(
            "stale_reference",
            "Refresh the conversation before recovering this attachment.",
        ));
    }
    let work =
        crate::modules::th_updater::begin_work(&app, "Attachment recovery").map_err(internal)?;
    let state = app.state::<ProcessingState>();
    let registration = state.asset_requests.register(&request.request_id, scope)?;
    let lane = permit(registration.lane.clone(), &registration.cancel).await?;
    let global = permit(registration.global.clone(), &registration.cancel).await?;
    // A prior asset worker can release its lane just before JoinHandle reports
    // completion. Give that task its final drop before lifecycle admission.
    for _ in 0..100 {
        let tail = state
            .tokens
            .lock()
            .map_err(internal)?
            .get(&scope.evidence_id)
            .is_some_and(|entry| {
                entry.kind == ProcessingTaskKind::AttachmentRecovery
                    && !entry.handle.inner().is_finished()
            });
        if !tail {
            break;
        }
        if registration.cancel.load(Ordering::Relaxed) {
            return Err(cancelled());
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    let admission = state
        .begin_idle_lifecycle(scope.evidence_id, "recover attachment")
        .map_err(|_| {
            api(
                "busy",
                "This evidence has another active operation. Retry when it finishes.",
            )
        })?;
    let token = registration.cancel.clone();
    let tracked = token.clone();
    let task_app = app.clone();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let handle = tauri::async_runtime::spawn(async move {
        let (_work, _registration, _lane, _global) = (work, registration, lane, global);
        let event = format!("attachment_progress_{}", request.request_id);
        let _ = task_app.emit(&event, "recovering");
        let result = run(&task_app, &request, destination.as_deref(), &token).await;
        let _ = sender.send(result);
    });
    match state.tokens.lock() {
        Ok(mut tokens) => {
            tokens.insert(
                scope.evidence_id,
                ProcessingEntry {
                    cancel: tracked,
                    handle,
                    kind: ProcessingTaskKind::AttachmentRecovery,
                },
            );
        }
        Err(_) => {
            handle.abort();
            return Err(api("internal", "Could not register attachment recovery."));
        }
    }
    drop(admission);
    receiver.await.map_err(internal)?
}

async fn run(
    app: &AppHandle,
    request: &AssetRequest,
    destination: Option<&Path>,
    cancel: &AtomicBool,
) -> Result<AssetResponse, AssetApiError> {
    let scope = request.scope();
    let reference_id = request.reference_id;
    let generation = request.generation.as_str();
    let rendition = request.rendition;
    if cancel.load(Ordering::Relaxed) {
        return Err(cancelled());
    }
    let (main_path, analysis_path) =
        crate::app_evidence_paths(app, scope.evidence_id).map_err(internal)?;
    let main = crate::open_existing_main_pool(&main_path)
        .await
        .map_err(internal)?;
    let source = crate::fetch_evidence_source(&main, scope.evidence_id)
        .await
        .map_err(internal);
    main.close().await;
    let source = source?;
    let pool = super::recovery::open_analysis(app, scope.evidence_id)
        .await
        .map_err(internal)?
        .ok_or_else(|| api("stale_reference", "The evidence analysis is unavailable."))?;
    let result = async {
        let registered: Option<(String, String)> =
            sqlx::query_as("SELECT path,type FROM evidence WHERE id=?")
                .bind(scope.evidence_id)
                .fetch_optional(&pool)
                .await
                .map_err(internal)?;
        if registered.as_ref() != Some(&(source.path.clone(), source.evidence_type.clone())) {
            return Err(api(
                "stale_reference",
                "The analysis belongs to a different evidence source.",
            ));
        }
        let prepared = assets::prepare_asset(
            &pool,
            &exhume_artefacts::parsers::build_registry(),
            scope,
            reference_id,
            rendition,
        )
        .await?;
        if prepared.generation != generation {
            return Err(api(
                "stale_reference",
                "This evidence was reprocessed. Refresh the conversation.",
            ));
        }
        let directory = analysis_path.with_extension("assets");
        let mut opened = if let Some(asset) =
            assets::open_cached_asset(&pool, &prepared, &directory, Some(cancel)).await?
        {
            asset
        } else {
            crate::validate_evidence_source(Path::new(&source.path), &source.evidence_type)
                .map_err(|_| {
                    api(
                        "source_unavailable",
                        "Reconnect or unlock the source evidence to recover this media.",
                    )
                })?;
            if source.evidence_type == "Folder" {
                attachment::validate_dump_destination(Path::new(&source.path), &directory)
                    .map_err(|_| {
                        api(
                            "unsafe_destination",
                            "The asset cache would overlap acquired folder evidence.",
                        )
                    })?;
            }
            let partition = exhume_indexer::get_partition(&pool, scope.partition_id)
                .await
                .map_err(internal)?
                .filter(|p| p.evidence_id == scope.evidence_id)
                .ok_or_else(|| {
                    api(
                        "invalid_scope",
                        "The partition does not belong to this evidence.",
                    )
                })?;
            let mut fs =
                super::recovery::open_filesystem(app, &source, partition).map_err(|_| {
                    api(
                        "source_unavailable",
                        "Reconnect or unlock the source evidence to recover this media.",
                    )
                })?;
            assets::recover_asset(
                &pool,
                &exhume_artefacts::parsers::build_registry(),
                &mut fs,
                prepared,
                &directory,
                &AssetLimits::default(),
                Some(cancel),
            )
            .await?
        };
        if let Some(destination) = destination {
            if source.evidence_type == "Folder" {
                attachment::validate_dump_destination(
                    Path::new(&source.path),
                    destination.parent().ok_or_else(|| {
                        api("invalid_destination", "Choose a destination directory.")
                    })?,
                )
                .map_err(|_| {
                    api(
                        "unsafe_destination",
                        "Recovered files cannot be saved inside acquired folder evidence.",
                    )
                })?;
            }
            tokio::task::block_in_place(|| {
                save_copy(
                    &mut opened.file,
                    destination,
                    cancel,
                    &opened.record.output.proof.plaintext_sha256,
                    opened.record.output.proof.plaintext_size,
                )
            })?;
        }
        if cancel.load(Ordering::Relaxed) {
            return Err(cancelled());
        }
        let record = &opened.record;
        let response = AssetResponse {
            asset_id: record.asset_id.clone(),
            url: String::new(),
            mime: record.mime.clone(),
            size: record.output.proof.plaintext_size,
            sha256: record.output.proof.plaintext_sha256.clone(),
            source_sha256: record.output.proof.source_sha256.clone(),
            authentication: record.output.proof.authentication.clone(),
            metadata_hash_checked: record.output.proof.metadata_hash_checked,
            cache_hit: opened.cache_hit,
            rendition,
        };
        let cache_path = directory.join(&record.output.relative_path);
        let media = app.state::<crate::modules::th_filesystem::MediaServeState>();
        let url = crate::modules::th_filesystem::register_derived_media(
            &media,
            scope.evidence_id,
            &record.asset_id,
            opened.file,
            cache_path,
            record.mime.clone(),
        )
        .map_err(internal)?;
        Ok(AssetResponse { url, ..response })
    }
    .await;
    pool.close().await;
    result
}
fn save_copy(
    source: &mut std::fs::File,
    destination: &Path,
    cancel: &AtomicBool,
    expected_hash: &str,
    expected_size: u64,
) -> Result<(), AssetApiError> {
    use std::io::{Read, Seek, SeekFrom, Write};
    source.seek(SeekFrom::Start(0)).map_err(internal)?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut output = options.open(destination).map_err(|_| {
        api(
            "destination_unavailable",
            "Choose a new writable filename; existing files are preserved.",
        )
    })?;
    let result = (|| {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        let mut total = 0u64;
        let mut bytes = zeroize::Zeroizing::new(vec![0; 64 * 1024]);
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(cancelled());
            }
            let count = source.read(&mut bytes).map_err(internal)?;
            if count == 0 {
                break;
            }
            total = total
                .checked_add(count as u64)
                .ok_or_else(|| api("validation_failed", "Recovered file changed during export."))?;
            if total > expected_size {
                return Err(api(
                    "validation_failed",
                    "Recovered file changed during export.",
                ));
            }
            hash.update(&bytes[..count]);
            output.write_all(&bytes[..count]).map_err(internal)?;
        }
        if total != expected_size || hex::encode(hash.finalize()) != expected_hash {
            return Err(api(
                "validation_failed",
                "Recovered file changed during export.",
            ));
        }
        output.sync_all().map_err(internal)?;
        source.seek(SeekFrom::Start(0)).map_err(internal)?;
        Ok(())
    })();
    drop(output);
    if result.is_err() {
        let _ = std::fs::remove_file(destination);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    fn scope(evidence_id: i64) -> RecoveryScope {
        RecoveryScope {
            evidence_id,
            partition_id: 1,
        }
    }
    #[tokio::test]
    async fn asset_queue_serializes_per_evidence_and_cancels_only_matching_scope() {
        let requests = AssetRequests::default();
        let first = requests
            .register("00000000-0000-4000-8000-000000000001", scope(1))
            .unwrap();
        let second = requests
            .register("00000000-0000-4000-8000-000000000002", scope(1))
            .unwrap();
        let other = requests
            .register("00000000-0000-4000-8000-000000000003", scope(2))
            .unwrap();
        let first_permit = permit(first.lane.clone(), &first.cancel).await.unwrap();
        assert!(second.lane.clone().try_acquire_owned().is_err());
        assert!(other.lane.clone().try_acquire_owned().is_ok());
        requests.cancel(&second.id, scope(2)).unwrap();
        assert!(!second.cancel.load(Ordering::Relaxed));
        requests.cancel(&second.id, scope(1)).unwrap();
        assert_eq!(
            permit(second.lane.clone(), &second.cancel)
                .await
                .unwrap_err()
                .code,
            "cancelled"
        );
        assert!(!first.cancel.load(Ordering::Relaxed));
        drop(first_permit);
        drop(second);
        assert_eq!(requests.requests.lock().unwrap().len(), 2);
        drop(first);
        drop(other);
        assert!(requests.requests.lock().unwrap().is_empty());
    }
    #[test]
    fn asset_export_preserves_existing_files_and_removes_unverified_outputs() {
        let directory = tempfile::tempdir().unwrap();
        let input = directory.path().join("source");
        let output = directory.path().join("export");
        let bytes = b"verified recovered media";
        std::fs::write(&input, bytes).unwrap();
        let mut source = std::fs::File::open(&input).unwrap();
        let cancel = AtomicBool::new(false);
        let hash = hex::encode(Sha256::digest(bytes));
        assert!(save_copy(
            &mut source,
            &output,
            &cancel,
            &"00".repeat(32),
            bytes.len() as u64
        )
        .is_err());
        assert!(!output.exists());
        cancel.store(true, Ordering::Relaxed);
        assert_eq!(
            save_copy(&mut source, &output, &cancel, &hash, bytes.len() as u64)
                .unwrap_err()
                .code,
            "cancelled"
        );
        assert!(!output.exists());
        cancel.store(false, Ordering::Relaxed);
        save_copy(&mut source, &output, &cancel, &hash, bytes.len() as u64).unwrap();
        assert_eq!(std::fs::read(&output).unwrap(), bytes);
        assert_eq!(
            save_copy(&mut source, &output, &cancel, &hash, bytes.len() as u64)
                .unwrap_err()
                .code,
            "destination_unavailable"
        );
        assert_eq!(std::fs::read(&output).unwrap(), bytes);
        assert_eq!(std::fs::read(&input).unwrap(), bytes);
    }
}
