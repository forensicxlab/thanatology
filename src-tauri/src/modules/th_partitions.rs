//! App adapters for read-only GPT observations. Parsing and eligibility remain in Exhume.
use exhume_body::{Body, VolumeReader};
use exhume_filesystem::{
    detected_fs::{detect_filesystem, KeyMaterial},
    Filesystem,
};
use exhume_partitions::{
    gpt::GPTPartitionEntry,
    inspect_gpt,
    inspection::{
        ChecksumCheck, GptCopy, GptEntryInspection, GptInspection, GptInspectionIssue,
        InspectionStatus,
    },
    PartitionExtent,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{Row, SqlitePool};
use std::{
    collections::{HashMap, HashSet},
    io::{self, Read, Seek, SeekFrom},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::UNIX_EPOCH,
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use zeroize::Zeroize;

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum CopySource {
    Primary,
    Backup,
}

impl From<GptCopy> for CopySource {
    fn from(copy: GptCopy) -> Self {
        match copy {
            GptCopy::Primary => Self::Primary,
            GptCopy::Backup => Self::Backup,
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    source: CopySource,
    slot: u32,
    partition_guid: String,
    fvek: Option<String>,
}

impl Drop for Selection {
    fn drop(&mut self) {
        if let Some(key) = &mut self.fvek {
            key.zeroize();
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum ForensicRequest {
    Inspect,
    Probe {
        fingerprint: String,
        selections: Vec<Selection>,
    },
    Save {
        fingerprint: String,
        selections: Vec<Selection>,
    },
}

#[derive(Serialize)]
pub struct ExtentView {
    start_bytes: String,
    length_bytes: String,
    sector_size: String,
}

#[derive(Serialize)]
pub struct EntryView {
    slot: u32,
    name: String,
    partition_type_guid: String,
    partition_guid: String,
    description: String,
    starting_lba: String,
    ending_lba: String,
    attributes: String,
    extent: Option<ExtentView>,
    issues: Vec<String>,
}

#[derive(Serialize)]
pub struct CopyView {
    source: CopySource,
    header_lba: String,
    header: Value,
    header_checksum: ChecksumCheck,
    entry_array_checksum: ChecksumCheck,
    integrity_valid: bool,
    entries: Vec<EntryView>,
}

#[derive(Serialize)]
pub struct InspectionView {
    source_schema: &'static str,
    status: InspectionStatus,
    fingerprint: String,
    image_size_bytes: String,
    sector_size: String,
    selected_source: Option<CopySource>,
    copies: Vec<CopyView>,
    issues: Vec<GptInspectionIssue>,
}

#[derive(Serialize)]
pub struct ProbeResult {
    source: CopySource,
    slot: u32,
    partition_guid: String,
    filesystem: Option<String>,
    error: Option<String>,
    needs_fvek: bool,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ForensicResponse {
    Inspection {
        report: InspectionView,
    },
    Probed {
        results: Vec<ProbeResult>,
    },
    Saved {
        partition_ids: Vec<i64>,
        results: Vec<ProbeResult>,
    },
}

struct ActiveOperation {
    request_id: String,
    cancelled: Arc<AtomicBool>,
}

#[derive(Clone, Default)]
pub struct ForensicState(Arc<Mutex<HashMap<i64, ActiveOperation>>>);

struct OperationGuard {
    state: ForensicState,
    evidence_id: i64,
    request_id: String,
    cancelled: Arc<AtomicBool>,
}

impl ForensicState {
    fn begin(&self, evidence_id: i64, request_id: String) -> Result<OperationGuard, String> {
        if evidence_id <= 0
            || request_id.is_empty()
            || request_id.len() > 80
            || !request_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("Invalid forensic operation identity.".into());
        }
        let mut active = self
            .0
            .lock()
            .map_err(|_| "Cannot inspect forensic operations.")?;
        if active.contains_key(&evidence_id) {
            return Err("A forensic operation is still running for this evidence.".into());
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        active.insert(
            evidence_id,
            ActiveOperation {
                request_id: request_id.clone(),
                cancelled: cancelled.clone(),
            },
        );
        Ok(OperationGuard {
            state: self.clone(),
            evidence_id,
            request_id,
            cancelled,
        })
    }

    fn cancel(&self, evidence_id: i64, request_id: &str) -> Result<bool, String> {
        let active = self
            .0
            .lock()
            .map_err(|_| "Cannot inspect forensic operations.")?;
        if let Some(operation) = active
            .get(&evidence_id)
            .filter(|op| op.request_id == request_id)
        {
            operation.cancelled.store(true, Ordering::Relaxed);
            return Ok(true);
        }
        Ok(false)
    }
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = self.state.0.lock() {
            if active
                .get(&self.evidence_id)
                .is_some_and(|op| op.request_id == self.request_id)
            {
                active.remove(&self.evidence_id);
            }
        }
    }
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) {
        Err("Forensic operation cancelled.".into())
    } else {
        Ok(())
    }
}

struct CancellableReader<'a> {
    body: &'a mut Body,
    cancel: &'a AtomicBool,
}
impl Read for CancellableReader<'_> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        check_cancel(self.cancel).map_err(io::Error::other)?;
        self.body.read(bytes)
    }
}
impl Seek for CancellableReader<'_> {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        check_cancel(self.cancel).map_err(io::Error::other)?;
        self.body.seek(from)
    }
}
impl VolumeReader for CancellableReader<'_> {
    fn volume_len(&self) -> u64 {
        self.body.get_image_size()
    }
    fn sector_size(&self) -> u32 {
        u32::from(self.body.get_sector_size())
    }
}

// All numeric header fields are display strings; malformed u64 values must not
// be rounded by JSON.parse before an investigator can inspect them.
fn display_numbers(value: &mut Value) {
    match value {
        Value::Number(n) => *value = Value::String(n.to_string()),
        Value::Array(items) => items.iter_mut().for_each(display_numbers),
        Value::Object(items) => items.values_mut().for_each(display_numbers),
        _ => {}
    }
}

fn inspection_view(report: GptInspection, fingerprint: String) -> Result<InspectionView, String> {
    let mut copies = Vec::new();
    for table in report.copies {
        let mut header = serde_json::to_value(table.header).map_err(|e| e.to_string())?;
        display_numbers(&mut header);
        copies.push(CopyView {
            source: table.source.into(),
            header_lba: table.header_lba.to_string(),
            header,
            header_checksum: table.header_checksum,
            entry_array_checksum: table.entry_array_checksum,
            integrity_valid: table.integrity_valid,
            entries: table
                .entries
                .into_iter()
                .map(|entry| {
                    let description = entry
                        .extent
                        .as_ref()
                        .map(|extent| extent.partition_type.clone())
                        .unwrap_or_else(|| {
                            // The crate's public native-entry method supplies the common type label.
                            let guid = entry.partition_type_guid.replace('-', "");
                            let mut native = GPTPartitionEntry::default();
                            if let Ok(bytes) = hex::decode(guid) {
                                if let Ok(mut raw) = <[u8; 16]>::try_from(bytes.as_slice()) {
                                    raw[..4].reverse();
                                    raw[4..6].reverse();
                                    raw[6..8].reverse();
                                    native.partition_type_guid = raw;
                                }
                            }
                            native.partition_type_description().to_owned()
                        });
                    EntryView {
                        slot: entry.slot,
                        name: entry.name,
                        partition_type_guid: entry.partition_type_guid,
                        partition_guid: entry.partition_guid,
                        description,
                        starting_lba: entry.starting_lba.to_string(),
                        ending_lba: entry.ending_lba.to_string(),
                        attributes: entry.attributes.to_string(),
                        extent: entry.extent.map(|extent| ExtentView {
                            start_bytes: extent.start_bytes.to_string(),
                            length_bytes: extent.length_bytes.to_string(),
                            sector_size: extent.sector_size.to_string(),
                        }),
                        issues: entry
                            .issues
                            .iter()
                            .map(|code| code.as_str().to_owned())
                            .collect(),
                    }
                })
                .collect(),
        });
    }
    Ok(InspectionView {
        source_schema: report.schema,
        status: report.status,
        fingerprint,
        image_size_bytes: report.image_size_bytes.to_string(),
        sector_size: report.sector_size.to_string(),
        selected_source: report.selected_source.map(Into::into),
        copies,
        issues: report.issues,
    })
}

fn source_identity(path: &str) -> Result<String, String> {
    let meta =
        std::fs::metadata(path).map_err(|e| format!("Cannot inspect evidence source: {e}"))?;
    let modified = meta
        .modified()
        .map_err(|e| e.to_string())?
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?;
    let identity = format!("{path}\0{}\0{}", meta.len(), modified.as_nanos());
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        format!("{identity}\0{}\0{}", meta.dev(), meta.ino())
    };
    Ok(identity)
}

fn fingerprint(report: &GptInspection, identity: &str) -> Result<String, String> {
    let mut hash = Sha256::new();
    hash.update(identity.as_bytes());
    hash.update([0]);
    hash.update(serde_json::to_vec(report).map_err(|e| e.to_string())?);
    Ok(hex::encode(hash.finalize()))
}

struct Candidate {
    selection: Selection,
    entry: GptEntryInspection,
    extent: PartitionExtent,
}

fn resolve_selections(
    report: &GptInspection,
    selections: Vec<Selection>,
) -> Result<Vec<Candidate>, String> {
    if selections.is_empty() || selections.len() > 16_384 {
        return Err("Select at least one eligible GPT entry.".into());
    }
    let table = report
        .selected_table()
        .ok_or("No GPT copy is eligible for filesystem analysis.")?;
    let entries: HashMap<_, _> = table
        .entries
        .iter()
        .map(|entry| (entry.slot, entry))
        .collect();
    let mut slots = HashSet::new();
    selections
        .into_iter()
        .map(|selection| {
            if selection.source != CopySource::from(table.source) || !slots.insert(selection.slot) {
                return Err(
                    "Selection contains a nonselected GPT copy or a duplicate slot.".into(),
                );
            }
            let entry = entries
                .get(&selection.slot)
                .copied()
                .filter(|entry| {
                    entry
                        .partition_guid
                        .eq_ignore_ascii_case(&selection.partition_guid)
                })
                .ok_or("Selected GPT slot/GUID no longer matches the inspection.")?;
            let extent = entry
                .extent
                .clone()
                .ok_or("Excluded GPT entries cannot be analyzed.")?;
            Ok(Candidate {
                selection,
                entry: entry.clone(),
                extent,
            })
        })
        .collect()
}

fn storage_geometry(candidate: &Candidate) -> Result<(), String> {
    let extent = &candidate.extent;
    if [
        extent.start_bytes,
        extent.length_bytes,
        extent.sector_size,
        candidate.entry.starting_lba,
        candidate.entry.ending_lba,
    ]
    .iter()
    .any(|&number| number > MAX_SAFE_INTEGER)
    {
        return Err(
            "Partition geometry exceeds the numeric limits of the existing analysis pipeline."
                .into(),
        );
    }
    i64::try_from(candidate.entry.attributes)
        .map_err(|_| "Partition attributes exceed SQLite INTEGER limits.")?;
    Ok(())
}

fn probe_candidates(
    body: &Body,
    candidates: Vec<Candidate>,
    cancel: &AtomicBool,
) -> Result<(Vec<Candidate>, Vec<ProbeResult>), String> {
    let mut readable = Vec::new();
    let mut results = Vec::new();
    for candidate in candidates {
        check_cancel(cancel)?;
        let probe = (|| {
            storage_geometry(&candidate)?;
            let keys = candidate
                .selection
                .fvek
                .as_deref()
                .map(|key| {
                    if key.len() > 128 {
                        return Err("Invalid BitLocker FVEK length.".to_string());
                    }
                    let mut bytes = hex::decode(key)
                        .map_err(|_| "BitLocker FVEK must be hexadecimal.".to_string())?;
                    if !matches!(bytes.len(), 16 | 32 | 64) {
                        bytes.zeroize();
                        return Err("BitLocker FVEK must contain 16, 32 or 64 bytes.".into());
                    }
                    Ok(KeyMaterial {
                        bitlocker_fvek: Some(bytes),
                    })
                })
                .transpose()?;
            detect_filesystem(
                body,
                candidate.extent.start_bytes,
                candidate.extent.length_bytes,
                keys,
            )
            .map(|fs| fs.filesystem_type())
            .map_err(|e| e.to_string())
        })();
        check_cancel(cancel)?;
        let error = probe.as_ref().err().cloned();
        results.push(ProbeResult {
            source: candidate.selection.source,
            slot: candidate.selection.slot,
            partition_guid: candidate.entry.partition_guid.clone(),
            filesystem: probe.ok(),
            needs_fvek: error
                .as_ref()
                .is_some_and(|e| e.to_lowercase().contains("bitlocker")),
            error,
        });
        if results
            .last()
            .is_some_and(|result| result.filesystem.is_some())
        {
            readable.push(candidate);
        }
    }
    Ok((readable, results))
}

async fn persist_selections(
    pool: &SqlitePool,
    evidence_id: i64,
    source_path: &str,
    format: &str,
    candidates: &[Candidate],
    cancel: &AtomicBool,
) -> Result<Vec<i64>, String> {
    if candidates.is_empty() {
        return Err("No readable partitions to save.".into());
    }
    check_cancel(cancel)?;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let source = sqlx::query("SELECT path, status FROM evidence WHERE id = ?")
        .bind(evidence_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    if source
        .try_get::<String, _>("path")
        .map_err(|e| e.to_string())?
        != source_path
        || source
            .try_get::<i64, _>("status")
            .map_err(|e| e.to_string())?
            != 0
    {
        return Err("Evidence source or lifecycle changed. Restart preprocessing.".into());
    }
    sqlx::query("DELETE FROM partitions WHERE evidence_id = ?")
        .bind(evidence_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("DELETE FROM evidence_preprocessing_metadata WHERE evidence_id = ?")
        .bind(evidence_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    sqlx::query("INSERT INTO evidence_preprocessing_metadata (evidence_id, disk_image_format) VALUES (?, ?)").bind(evidence_id).bind(format).execute(&mut *tx).await.map_err(|e| e.to_string())?;
    let mut ids = Vec::new();
    for candidate in candidates {
        check_cancel(cancel)?;
        storage_geometry(candidate)?;
        let entry = &candidate.entry;
        let extent = &candidate.extent;
        let attributes = i64::try_from(entry.attributes).map_err(|e| e.to_string())?;
        let row = sqlx::query("INSERT INTO partitions (evidence_id, kind, partition_guid, partition_type_guid, start_lba, end_lba, attributes, partition_name, description, first_byte_addr, size_sectors, sector_size, size_bytes, fvek) VALUES (?, 'gpt', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(evidence_id).bind(&entry.partition_guid).bind(&entry.partition_type_guid)
            .bind(entry.starting_lba as i64).bind(entry.ending_lba as i64).bind(attributes)
            .bind(&entry.name).bind(&extent.partition_type).bind(extent.start_bytes as i64)
            .bind((extent.length_bytes / extent.sector_size) as i64).bind(extent.sector_size as i64)
            .bind(extent.length_bytes as i64).bind(candidate.selection.fvek.as_deref())
            .execute(&mut *tx).await.map_err(|e| format!("Cannot save GPT selections: {e}"))?;
        ids.push(row.last_insert_rowid());
    }
    let updated =
        sqlx::query("UPDATE evidence SET status = 1 WHERE id = ? AND status = 0 AND path = ?")
            .bind(evidence_id)
            .bind(source_path)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    if updated.rows_affected() != 1 {
        return Err("Evidence changed while saving preprocessing.".into());
    }
    check_cancel(cancel)?;
    tx.commit()
        .await
        .map_err(|e| format!("Cannot commit preprocessing: {e}"))?;
    Ok(ids)
}

#[tauri::command]
pub fn cancel_forensic_gpt(
    state: State<'_, ForensicState>,
    evidence_id: i64,
    request_id: String,
) -> Result<bool, String> {
    state.cancel(evidence_id, &request_id)
}

#[tauri::command]
pub async fn forensic_gpt(
    app: AppHandle,
    evidence_id: i64,
    request_id: String,
    request: ForensicRequest,
    on_started: Channel<()>,
) -> Result<ForensicResponse, String> {
    let operation = app
        .state::<ForensicState>()
        .begin(evidence_id, request_id)?;
    let work = super::th_updater::begin_work(&app, "GPT forensic preprocessing")?;
    // Detached ownership keeps lifecycle/update leases alive even if an IPC caller disappears.
    tauri::async_runtime::spawn(async move {
        let _work = work;
        let cancel = operation.cancelled.clone();
        let _operation = operation;
        let lifecycle = app.state::<crate::ProcessingState>();
        let _guard = lifecycle.begin_idle_lifecycle(evidence_id, "inspect GPT")?;
        let (db_path, _) = crate::app_evidence_paths(&app, evidence_id)?;
        let pool = crate::open_existing_main_pool(&db_path).await?;
        let source = crate::fetch_evidence_source(&pool, evidence_id).await?;
        if source.status != 0 || source.evidence_type == "Folder" {
            return Err("Forensic GPT selection is available only for disk evidence awaiting preprocessing.".into());
        }
        crate::validate_evidence_source(std::path::Path::new(&source.path), &source.evidence_type)?;
        on_started.send(()).map_err(|_| "Forensic caller disconnected before start.")?;
        let worker_app = app.clone();
        let path = source.path.clone();
        let worker_cancel = cancel.clone();
        let (response, save) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
            let mut body = super::th_image_credentials::open_image(&worker_app, &path)?;
            let identity = source_identity(&path)?;
            let report = inspect_gpt(&mut CancellableReader { body: &mut body, cancel: &worker_cancel }).map_err(|e| e.to_string())?;
            let current = fingerprint(&report, &identity)?;
            if source_identity(&path)? != identity { return Err("Evidence source changed during inspection. Inspect again.".into()); }
            check_cancel(&worker_cancel)?;
            let save_requested = matches!(request, ForensicRequest::Save { .. });
            match request {
                ForensicRequest::Inspect => Ok((ForensicResponse::Inspection { report: inspection_view(report, current)? }, None)),
                ForensicRequest::Probe { fingerprint: expected, selections } | ForensicRequest::Save { fingerprint: expected, selections } => {
                    if expected != current { return Err("GPT inspection is stale. Inspect the evidence again before continuing.".into()); }
                    let candidates = resolve_selections(&report, selections)?;
                    let (readable, results) = probe_candidates(&body, candidates, &worker_cancel)?;
                    if source_identity(&path)? != identity { return Err("Evidence source changed while reading partitions. Inspect again.".into()); }
                    let save = (save_requested && !readable.is_empty()).then(|| (readable, body.format_description().to_owned(), identity));
                    Ok((ForensicResponse::Probed { results }, save))
                }
            }
        }).await.map_err(|e| format!("GPT inspection worker failed: {e}"))??;
        check_cancel(&cancel)?;
        if let Some((candidates, format, identity)) = save {
            if source_identity(&source.path)? != identity { return Err("Evidence source changed before saving. Inspect again.".into()); }
            let ids = persist_selections(&pool, evidence_id, &source.path, &format, &candidates, &cancel).await?;
            if let ForensicResponse::Probed { results } = response { return Ok(ForensicResponse::Saved { partition_ids: ids, results }); }
        }
        Ok(response)
    }).await.map_err(|e| format!("Forensic operation failed: {e}"))?
}

#[cfg(test)]
#[path = "th_partitions_tests.rs"]
mod tests;
