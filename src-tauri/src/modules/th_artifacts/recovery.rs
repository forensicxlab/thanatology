//! Evidence-scoped IPC adaptation. Discovery, cryptography and publication belong
//! to Exhume; this module admits/cancels work using the normal evidence lifecycle.
use crate::{ProcessingEntry, ProcessingState, ProcessingTaskKind};
use exhume_artefacts::{parsers::build_registry, ParserOptionValue, ParserSecret};
use exhume_filesystem::detected_fs::{detect_filesystem, detect_filesystem_from_path, KeyMaterial};
use exhume_indexer::recovery::{
    load_recovery_jobs, process_recovery_jobs, report_recovery_outcomes, run_reported_recovery,
    CredentialRequest, RecoveryJob, RecoveryReport, RecoveryScope, RecoverySession,
};
use serde::{Deserialize, Serialize};
use sqlx::{sqlite::SqlitePoolOptions, SqlitePool};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::{AppHandle, Emitter, Manager};
use zeroize::Zeroize;

#[derive(Debug, Serialize)]
pub struct RecoveryError {
    code: &'static str,
    message: &'static str,
}
impl std::fmt::Display for RecoveryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message)
    }
}
fn error(code: &'static str, message: &'static str) -> RecoveryError {
    RecoveryError { code, message }
}
fn internal(_: impl std::fmt::Display) -> RecoveryError {
    // Never forward a transport/native error that could contain input bytes.
    error(
        "internal",
        "Recovery could not finish. Refresh the recovery panel and retry.",
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryView {
    evidence_id: i64,
    evidence_status: i64,
    busy: bool,
    recovering: bool,
    jobs: Vec<RecoveryJob>,
    requests: Vec<CredentialRequest>,
}

#[derive(Serialize)]
pub struct RecoveryOutcome {
    cancelled: bool,
}

/// No Debug/Serialize implementation: credential bytes are operation-local.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecoveryInput {
    target_ids: Vec<String>,
    credential_id: Option<String>,
    password: Option<String>,
    secret_option: Option<String>,
    secret: Option<String>,
    #[serde(default)]
    parameters: BTreeMap<String, ParserOptionValue>,
}

impl Drop for RecoveryInput {
    fn drop(&mut self) {
        if let Some(password) = &mut self.password {
            password.zeroize();
        }
        if let Some(key) = &mut self.secret {
            key.zeroize();
        }
    }
}

fn validate_scope(evidence_id: i64, partition_id: Option<i64>) -> Result<(), RecoveryError> {
    if evidence_id <= 0 || partition_id.is_some_and(|id| id <= 0) {
        return Err(error(
            "invalid_scope",
            "Select a valid evidence and partition.",
        ));
    }
    Ok(())
}

fn activity(app: &AppHandle, evidence_id: i64) -> Result<(bool, bool), RecoveryError> {
    let state = app.state::<ProcessingState>();
    let operations = state.lifecycle_operations.lock().map_err(internal)?;
    let tokens = state.tokens.lock().map_err(internal)?;
    let live = tokens
        .get(&evidence_id)
        .filter(|entry| !entry.handle.inner().is_finished());
    Ok((
        operations.contains(&evidence_id) || live.is_some(),
        live.is_some_and(|entry| entry.kind == ProcessingTaskKind::Recovery),
    ))
}

pub(super) async fn open_analysis(
    app: &AppHandle,
    evidence_id: i64,
) -> Result<Option<SqlitePool>, RecoveryError> {
    let (_, path) = crate::app_evidence_paths(app, evidence_id).map_err(internal)?;
    if !path.try_exists().map_err(internal)? {
        return Ok(None);
    }
    let pool = SqlitePoolOptions::new()
        .max_connections(2)
        .connect_with(crate::existing_sqlite_options(&path))
        .await
        .map_err(internal)?;
    if let Err(error) = exhume_indexer::recovery::ensure_schema(&pool).await {
        pool.close().await;
        return Err(internal(error));
    }
    Ok(Some(pool))
}

async fn current_jobs(
    pool: &SqlitePool,
    evidence_id: i64,
    partition_id: Option<i64>,
) -> Result<RecoveryReport, RecoveryError> {
    let exists: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='recovery_jobs'",
    )
    .fetch_one(pool)
    .await
    .map_err(internal)?;
    if exists == 0 {
        return Ok(RecoveryReport::default());
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM recovery_jobs WHERE evidence_id=? AND (? IS NULL OR partition_id=?)",
    )
    .bind(evidence_id)
    .bind(partition_id)
    .bind(partition_id)
    .fetch_one(pool)
    .await
    .map_err(internal)?;
    if count > 4096 {
        return Err(error(
            "limit",
            "Too many recovery targets. Select a smaller evidence scope.",
        ));
    }
    let partitions: Vec<i64> = sqlx::query_scalar("SELECT DISTINCT partition_id FROM recovery_jobs WHERE evidence_id=? AND (? IS NULL OR partition_id=?) ORDER BY partition_id")
        .bind(evidence_id).bind(partition_id).bind(partition_id).fetch_all(pool).await.map_err(internal)?;
    let mut report = RecoveryReport::default();
    for partition_id in partitions {
        report.jobs.extend(
            load_recovery_jobs(
                pool,
                RecoveryScope {
                    evidence_id,
                    partition_id,
                },
            )
            .await
            .map_err(internal)?
            .jobs,
        );
    }
    Ok(report)
}

#[tauri::command]
pub async fn get_recovery(
    app: AppHandle,
    evidence_id: i64,
    partition_id: Option<i64>,
) -> Result<RecoveryView, RecoveryError> {
    validate_scope(evidence_id, partition_id)?;
    let (main_path, _) = crate::app_evidence_paths(&app, evidence_id).map_err(internal)?;
    let main = crate::open_existing_main_pool(&main_path)
        .await
        .map_err(internal)?;
    let source = crate::fetch_evidence_source(&main, evidence_id)
        .await
        .map_err(internal);
    main.close().await;
    let source = source?;
    let report = if let Some(pool) = open_analysis(&app, evidence_id).await? {
        let result = current_jobs(&pool, evidence_id, partition_id).await;
        pool.close().await;
        result?
    } else {
        RecoveryReport::default()
    };
    let (busy, recovering) = activity(&app, evidence_id)?;
    Ok(RecoveryView {
        evidence_id,
        evidence_status: source.status,
        busy,
        recovering,
        requests: report.requests(),
        jobs: report.jobs,
    })
}

/// Bind credentials and parser settings to persisted targets before admission.
fn prepare(
    mut input: RecoveryInput,
    report: &RecoveryReport,
) -> Result<(RecoverySession, Vec<RecoveryJob>), RecoveryError> {
    let ids = std::mem::take(&mut input.target_ids);
    let password = input
        .password
        .take()
        .map(|value| ParserSecret::new(value.into_bytes()));
    let secret = input
        .secret
        .take()
        .map(|value| ParserSecret::new(value.into_bytes()));
    if ids.is_empty()
        || ids.len() > 64
        || ids.iter().any(|id| id.len() > 128)
        || ids.iter().collect::<BTreeSet<_>>().len() != ids.len()
    {
        return Err(error(
            "invalid_selection",
            "Select between one and 64 distinct recovery targets.",
        ));
    }
    let jobs = ids
        .iter()
        .map(|id| {
            report
                .jobs
                .iter()
                .find(|job| &job.target_id == id)
                .cloned()
                .ok_or_else(|| {
                    error(
                        "stale_selection",
                        "This target is no longer in the inventory. Refresh the panel.",
                    )
                })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut session = RecoverySession::default();
    match (
        password,
        secret,
        input.credential_id.take(),
        input.secret_option.take(),
    ) {
        (Some(password), None, Some(id), None)
            if jobs
                .iter()
                .all(|job| job.credentials.iter().any(|credential| credential.id == id)) =>
        {
            session.provide_password(&id, password).map_err(|_| {
                error(
                    "invalid_credentials",
                    "The credential exceeds its size limit or has an invalid selector.",
                )
            })?;
        }
        (None, Some(secret), None, Some(option)) if jobs.len() == 1 => {
            session
                .provide_secret(&jobs[0].target_id, &option, secret)
                .map_err(|_| {
                    error(
                        "invalid_credentials",
                        "The secret exceeds its size limit or has an invalid selector.",
                    )
                })?;
        }
        (None, None, None, None) => {}
        _ => {
            return Err(error(
                "invalid_credentials",
                "Supply one acquired-store password or one declared secret for a single target.",
            ))
        }
    }
    if input.parameters.len() > 64 || (!input.parameters.is_empty() && jobs.len() != 1) {
        return Err(error(
            "invalid_parameters",
            "Parser settings must apply to one selected target.",
        ));
    }
    for (name, value) in std::mem::take(&mut input.parameters) {
        session
            .provide_target_parameter(&jobs[0].target_id, &name, value)
            .map_err(|_| {
                error(
                    "invalid_parameters",
                    "The parser option is invalid or too large.",
                )
            })?;
    }
    session
        .validate_scope(&RecoveryReport { jobs: jobs.clone() })
        .map_err(|_| {
            error(
                "invalid_parameters",
                "An input is outside this scope or does not match a declared parser option.",
            )
        })?;
    Ok((session, jobs))
}

pub(super) fn open_filesystem(
    app: &AppHandle,
    source: &crate::EvidenceSourceRecord,
    partition: exhume_indexer::PartitionRecord,
) -> Result<
    exhume_filesystem::detected_fs::DetectedFs<exhume_filesystem::detected_fs::ImageStream>,
    RecoveryError,
> {
    tokio::task::block_in_place(|| {
        Ok::<_, RecoveryError>(if source.evidence_type == "Folder" {
            detect_filesystem_from_path(&source.path).map_err(internal)?
        } else {
            let body = crate::modules::th_image_credentials::open_image(app, &source.path)
                .map_err(|_| {
                    error(
                        "source_unavailable",
                        "Unlock or reconnect the evidence image before retrying recovery.",
                    )
                })?;
            let size = if partition.size_bytes > 0 {
                partition.size_bytes
            } else {
                partition
                    .size_sectors
                    .checked_mul(partition.sector_size)
                    .ok_or_else(|| error("invalid_scope", "The partition size is invalid."))?
            };
            let keys = partition
                .fvek
                .map(|text| {
                    hex::decode(text).map(|fvek| KeyMaterial {
                        bitlocker_fvek: Some(fvek),
                    })
                })
                .transpose()
                .map_err(internal)?;
            detect_filesystem(&body, partition.first_byte_addr, size, keys).map_err(internal)?
        })
    })
}

async fn run_recovery(
    app: &AppHandle,
    evidence_id: i64,
    pool: &SqlitePool,
    session: &mut RecoverySession,
    jobs: Vec<RecoveryJob>,
    cancel: Arc<AtomicBool>,
) -> Result<(), RecoveryError> {
    let (main_path, _) = crate::app_evidence_paths(app, evidence_id).map_err(internal)?;
    let main = crate::open_existing_main_pool(&main_path)
        .await
        .map_err(internal)?;
    let source = crate::fetch_evidence_source(&main, evidence_id)
        .await
        .map_err(internal);
    main.close().await;
    let source = source?;
    crate::validate_evidence_source(Path::new(&source.path), &source.evidence_type).map_err(
        |_| {
            error(
                "source_unavailable",
                "Reconnect the registered evidence source before retrying recovery.",
            )
        },
    )?;
    let registered: Option<(String, String)> =
        sqlx::query_as("SELECT path,type FROM evidence WHERE id=?")
            .bind(evidence_id)
            .fetch_optional(pool)
            .await
            .map_err(internal)?;
    let Some((registered, kind)) = registered else {
        return Err(error(
            "stale_inventory",
            "The evidence registration is missing from this inventory.",
        ));
    };
    if kind != source.evidence_type
        || std::fs::canonicalize(registered).map_err(internal)?
            != std::fs::canonicalize(&source.path).map_err(internal)?
    {
        return Err(error(
            "stale_inventory",
            "The inventory belongs to a different evidence source. Reprocess this evidence.",
        ));
    }
    let registry = build_registry();
    let mut groups = BTreeMap::<i64, Vec<String>>::new();
    for job in jobs {
        let current =
            exhume_indexer::latest_inventory_report(pool, evidence_id, job.scope.partition_id)
                .await
                .map_err(internal)?;
        if current.as_ref().map(|r| r.run_id) != job.inventory_run_id {
            return Err(error(
                "stale_inventory",
                "The recovery inventory has changed. Refresh the recovery panel.",
            ));
        }
        groups
            .entry(job.scope.partition_id)
            .or_default()
            .push(job.target_id);
    }
    for (partition_id, selected) in groups {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let partition = exhume_indexer::get_partition(pool, partition_id)
            .await
            .map_err(internal)?
            .filter(|p| p.evidence_id == evidence_id)
            .ok_or_else(|| {
                error(
                    "invalid_scope",
                    "This partition no longer belongs to the selected evidence.",
                )
            })?;
        let mut fs = open_filesystem(app, &source, partition)?;
        // Let the indexer reach its cancellation/publication boundary before
        // finalizing the phase report; do not race it by dropping its future.
        let mut outcome = Ok(());
        let (tx, mut rx) = tokio::sync::mpsc::channel::<exhume_indexer::IndexerEvent>(128);
        let app_for_progress = app.clone();
        let monitor = tokio::spawn(async move {
            while let Some(event) = rx.recv().await {
                let _ = app_for_progress
                    .emit(&format!("recovery_progress_{evidence_id}"), event.message);
            }
        });
        let report = exhume_indexer::latest_inventory_report(pool, evidence_id, partition_id)
            .await
            .map_err(internal)?;
        let phase = if let Some(mut report) = report {
            run_reported_recovery(
                pool,
                &mut fs,
                &registry,
                session,
                &mut report,
                Some(&selected),
                false,
                Some(tx),
                cancel.clone(),
            )
            .await
            .map(|_| ())
            .map_err(internal)
        } else {
            // Inventories made before discovery reports still retain their scoped journal.
            match process_recovery_jobs(
                RecoveryScope {
                    evidence_id,
                    partition_id,
                },
                pool,
                &mut fs,
                &registry,
                session,
                Some(&selected),
                Some(tx.clone()),
                Some(cancel.clone()),
            )
            .await
            {
                Ok(report) => {
                    outcome = report_recovery_outcomes(pool, &report, Some(tx.clone()))
                        .await
                        .map_err(internal);
                    Ok(())
                }
                Err(error) => Err(internal(error)),
            }
        };
        let _ = monitor.await;
        phase?;
        outcome?;
    }
    Ok(())
}

#[tauri::command]
pub async fn retry_recovery(
    app: AppHandle,
    evidence_id: i64,
    input: RecoveryInput,
) -> Result<RecoveryOutcome, RecoveryError> {
    validate_scope(evidence_id, None)?;
    let update_work = crate::modules::th_updater::begin_work(&app, "Recovery").map_err(internal)?;
    let state = app.state::<ProcessingState>();
    let admission = state
        .begin_idle_lifecycle(evidence_id, "recover artefacts")
        .map_err(|_| {
            error(
                "busy",
                "Another operation is active for this evidence. Wait for it to finish.",
            )
        })?;
    let pool = open_analysis(&app, evidence_id).await?.ok_or_else(|| {
        error(
            "no_inventory",
            "Process this evidence before retrying recovery.",
        )
    })?;
    let report = current_jobs(&pool, evidence_id, None).await?;
    let (mut session, jobs) = prepare(input, &report)?;
    let cancel = Arc::new(AtomicBool::new(false));
    let token = cancel.clone();
    let app_for_task = app.clone();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let handle = tauri::async_runtime::spawn(async move {
        let _update_work = update_work;
        let result = run_recovery(
            &app_for_task,
            evidence_id,
            &pool,
            &mut session,
            jobs,
            token.clone(),
        )
        .await
        .map(|()| RecoveryOutcome {
            cancelled: token.load(Ordering::Relaxed),
        });
        drop(session);
        pool.close().await;
        let _ = app_for_task.emit(&format!("recovery_changed_{evidence_id}"), evidence_id);
        let _ = sender.send(result);
    });
    match state.tokens.lock() {
        Ok(mut tokens) => {
            tokens.insert(
                evidence_id,
                ProcessingEntry {
                    cancel,
                    handle,
                    kind: ProcessingTaskKind::Recovery,
                },
            );
        }
        Err(_) => {
            handle.abort();
            return Err(error("internal", "Could not register the Recovery task."));
        }
    }
    drop(admission);
    let _ = app.emit(&format!("recovery_changed_{evidence_id}"), evidence_id);
    receiver.await.map_err(internal)?
}

#[tauri::command]
pub fn cancel_recovery(app: AppHandle, evidence_id: i64) -> Result<(), RecoveryError> {
    validate_scope(evidence_id, None)?;
    let state = app.state::<ProcessingState>();
    state
        .request_recovery_cancellation(evidence_id)
        .map_err(internal)
}

#[cfg(test)]
mod tests {
    use super::*;
    use exhume_indexer::recovery::{RecoveryPlatform, RecoveryStatus};

    #[tokio::test]
    async fn recovery_blocks_maintenance_and_cancellation_never_targets_the_pipeline() {
        let state = ProcessingState {
            tokens: Default::default(),
            lifecycle_operations: Default::default(),
            asset_requests: Default::default(),
        };
        let recovery = Arc::new(AtomicBool::new(false));
        let pipeline = Arc::new(AtomicBool::new(false));
        for (id, kind, token) in [
            (1, ProcessingTaskKind::Recovery, recovery.clone()),
            (2, ProcessingTaskKind::Pipeline, pipeline.clone()),
        ] {
            let worker_token = token.clone();
            let handle = tauri::async_runtime::spawn(async move {
                while !worker_token.load(Ordering::Relaxed) {
                    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                }
            });
            state.tokens.lock().unwrap().insert(
                id,
                ProcessingEntry {
                    cancel: token,
                    handle,
                    kind,
                },
            );
        }
        assert!(state.begin_idle_lifecycle(1, "reset").is_err());
        state.request_recovery_cancellation(2).unwrap();
        assert!(!pipeline.load(Ordering::Relaxed));
        state.request_recovery_cancellation(1).unwrap();
        assert!(recovery.load(Ordering::Relaxed));
        let entry = state.tokens.lock().unwrap().remove(&1).unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(1), entry.handle)
            .await
            .unwrap()
            .unwrap();
        assert!(state.begin_idle_lifecycle(1, "reset").is_ok());
        let entry = state.tokens.lock().unwrap().remove(&2).unwrap();
        entry.handle.abort();
        let _ = entry.handle.await;
    }

    fn job(profile: char, store: char, partition_id: i64) -> RecoveryJob {
        RecoveryJob {
            scope: RecoveryScope {
                evidence_id: 1,
                partition_id,
            },
            target_id: format!("recovery-target-{}", profile.to_string().repeat(64)),
            artifact_id: partition_id,
            parser: "desktop_signal".into(),
            application: "Signal Desktop".into(),
            primary_path: "Signal/sql/db.sqlite".into(),
            root_path: "Signal".into(),
            platform: RecoveryPlatform::Windows,
            inventory_run_id: Some(7),
            status: RecoveryStatus::NeedsInput,
            reason: "password_required".into(),
            credentials: vec![exhume_indexer::recovery::CredentialRequirement {
                id: format!("recovery-store-{}", store.to_string().repeat(64)),
                label: "Acquired account".into(),
                needed: true,
            }],
            inputs: vec![],
            method: Some("dpapi".into()),
            option_specs: exhume_artefacts::parsers::build_registry()
                .get("desktop_signal")
                .unwrap()
                .option_specs()
                .iter()
                .map(exhume_indexer::recovery::RecoveryOptionSpec::try_from)
                .collect::<Result<_, _>>()
                .unwrap(),
            parameters: Default::default(),
            store_validation: None,
            output_validation: None,
            sources: vec![],
            object_count: 0,
            issue_count: 0,
            attempt_id: None,
            published_attempt_id: None,
        }
    }
    fn input(jobs: &[RecoveryJob]) -> RecoveryInput {
        RecoveryInput {
            target_ids: jobs.iter().map(|job| job.target_id.clone()).collect(),
            credential_id: None,
            password: None,
            secret_option: None,
            secret: None,
            parameters: Default::default(),
        }
    }
    #[test]
    fn one_password_can_target_several_profiles_of_the_same_store() {
        let report = RecoveryReport {
            jobs: vec![job('a', 'c', 1), job('b', 'c', 2)],
        };
        let mut request = input(&report.jobs);
        request.credential_id = Some(report.jobs[0].credentials[0].id.clone());
        request.password = Some(String::new());
        let (session, jobs) = prepare(request, &report).unwrap();
        assert_eq!(jobs.len(), 2);
        assert!(!format!("{session:?}").contains("password_required"));
    }
    #[test]
    fn passwords_cannot_cross_store_or_inventory_identities() {
        let report = RecoveryReport {
            jobs: vec![job('a', 'c', 1), job('b', 'd', 2)],
        };
        let mut request = input(&report.jobs);
        request.credential_id = Some(report.jobs[0].credentials[0].id.clone());
        request.password = Some("synthetic-do-not-echo".into());
        let failure = prepare(request, &report).unwrap_err();
        assert_eq!(failure.code, "invalid_credentials");
        assert!(!serde_json::to_string(&failure)
            .unwrap()
            .contains("synthetic-do-not-echo"));
        let missing = RecoveryReport { jobs: vec![] };
        assert_eq!(
            prepare(input(&report.jobs), &missing).unwrap_err().code,
            "stale_selection"
        );
    }
    #[test]
    fn declared_secrets_are_scoped_to_one_target() {
        let report = RecoveryReport {
            jobs: vec![job('a', 'c', 1), job('b', 'd', 2)],
        };
        let mut request = input(&report.jobs);
        request.secret_option = Some("database_key".into());
        request.secret = Some("12".repeat(32));
        assert_eq!(
            prepare(request, &report).unwrap_err().code,
            "invalid_credentials"
        );
        let mut request = input(&report.jobs[..1]);
        request.secret_option = Some("database_key".into());
        request.secret = Some("not-a-database-key".into());
        assert!(prepare(request, &report).is_ok()); // Content validation belongs to the parser.
        let mut request = input(&report.jobs[..1]);
        request.secret_option = Some("database_key".into());
        request.secret = Some("12".repeat(32));
        assert!(prepare(request, &report).is_ok());
    }
    #[test]
    fn selection_limits_duplicates_and_compatibility_are_checked() {
        let report = RecoveryReport {
            jobs: vec![job('a', 'c', 1), job('b', 'd', 2)],
        };
        let mut request = input(&report.jobs);
        request.target_ids = vec![report.jobs[0].target_id.clone(); 2];
        assert_eq!(
            prepare(request, &report).unwrap_err().code,
            "invalid_selection"
        );
        let mut request = input(&report.jobs);
        request
            .parameters
            .insert("cipher_version".into(), ParserOptionValue::Integer(3));
        assert_eq!(
            prepare(request, &report).unwrap_err().code,
            "invalid_parameters"
        );
        let mut request = input(&report.jobs[..1]);
        request
            .parameters
            .insert("cipher_version".into(), ParserOptionValue::Integer(3));
        assert!(prepare(request, &report).is_ok());
        assert!(validate_scope(0, None).is_err());
        assert!(validate_scope(1, Some(-1)).is_err());
    }
    #[tokio::test]
    async fn pending_signal_is_reported_separately_from_filesystem_gaps() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql("CREATE TABLE index_inventory(evidence_id INTEGER,partition_id INTEGER,run_id INTEGER); CREATE TABLE index_runs(id INTEGER,status TEXT,report_json TEXT); INSERT INTO index_inventory VALUES(1,1,1); INSERT INTO index_runs VALUES(1,'completed_with_issues','{\"walk\":{\"issues\":0},\"phase_issues\":0,\"recovery_issues\":1}');")
            .execute(&pool).await.unwrap();
        let warning = crate::modules::th_index::coverage_warning(&pool, 1, Some(1))
            .await
            .unwrap()
            .unwrap();
        assert!(warning.contains("0 filesystem diagnostics"));
        assert!(warning.contains("1 unresolved recovery"));
        assert!(!warning.contains("coverage gaps"));
    }
}
