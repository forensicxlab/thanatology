use crate::modules::utils::th_progress::{
    emit_progress_event, ProgressMessageLevel, ProgressMessageType,
};
use exhume_indexer::{
    index_folder as inner_index_folder, index_partition_with_options as inner_index_partition,
    IndexerEvent, IndexerEventType,
};
use log::{error, info};
use serde::Serialize;
use sqlx::sqlite::SqlitePool;
use sqlx::Row;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tauri::AppHandle;
use tokio::sync::mpsc;

#[derive(Serialize)]
struct ProgressPayload {
    current: u64,
    total: u64,
    message: String,
}

fn pump_progress_blocking(mut rx: mpsc::Receiver<IndexerEvent>, app: AppHandle) {
    while let Some(event) = rx.blocking_recv() {
        #[allow(unreachable_patterns)]
        match event.event_type {
            IndexerEventType::Info | IndexerEventType::Warning => emit_progress_event(
                &event.evidence_id,
                ProgressMessageLevel::Module,
                ProgressMessageType::Info,
                event.message,
                &app,
            ),
            IndexerEventType::Success => emit_progress_event(
                &event.evidence_id,
                ProgressMessageLevel::Module,
                ProgressMessageType::Success,
                event.message,
                &app,
            ),
            IndexerEventType::Error => emit_progress_event(
                &event.evidence_id,
                ProgressMessageLevel::Module,
                ProgressMessageType::Error,
                event.message,
                &app,
            ),
            IndexerEventType::Progress { current, total } => emit_progress_event(
                &event.evidence_id,
                ProgressMessageLevel::Module,
                ProgressMessageType::Progress,
                ProgressPayload {
                    current,
                    total,
                    message: event.message,
                },
                &app,
            ),
            IndexerEventType::ParserProgress { .. } => emit_progress_event(
                &event.evidence_id,
                ProgressMessageLevel::Module,
                ProgressMessageType::Info,
                event.message,
                &app,
            ),
            _ => emit_progress_event(
                &event.evidence_id,
                ProgressMessageLevel::Module,
                ProgressMessageType::Info,
                format!("[WARNING] {}", event.message),
                &app,
            ),
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "Keeps the existing partition adapter contract explicit"
)]
pub async fn index_partition(
    evidence_id: i64,
    partition_id: i64,
    size_sectors: u64,
    first_byte_addr: u64,
    disk_image_path: String,
    pool: &SqlitePool,
    app: &AppHandle,
    cancel_token: Option<Arc<AtomicBool>>,
) -> Result<(), String> {
    let options = crate::modules::th_image_credentials::body_open_options(app, &disk_image_path)?;
    info!("Starting internal index_partition via exhume_indexer");
    let (tx, rx) = mpsc::channel(100);

    // Spawn task to handle the GUI progress bars via channel events
    let app_handle = app.clone();
    let progress_thread = std::thread::spawn(move || {
        pump_progress_blocking(rx, app_handle);
    });

    let result = inner_index_partition(
        evidence_id,
        partition_id,
        size_sectors,
        first_byte_addr,
        disk_image_path,
        "auto",
        &options,
        pool,
        Some(tx),
        cancel_token,
    )
    .await
    .map_err(|error| error.to_string());

    let _ = progress_thread.join();

    if let Err(err) = result {
        error!("Index partition failed: {}", err);
        emit_progress_event(
            &evidence_id,
            ProgressMessageLevel::Module,
            ProgressMessageType::Error,
            format!("Indexation failed: {}", err),
            app,
        );
        return Err(err.to_string());
    }

    if let Some(message) = coverage_warning(pool, evidence_id, Some(partition_id)).await? {
        emit_progress_event(
            &evidence_id,
            ProgressMessageLevel::Module,
            ProgressMessageType::Info,
            message,
            app,
        );
    }
    Ok(())
}

pub async fn index_folder(
    evidence_id: i64,
    partition_id: i64,
    folder_path: String,
    pool: &SqlitePool,
    app: &AppHandle,
    cancel_token: Option<Arc<AtomicBool>>,
) -> Result<(), String> {
    info!("Starting internal index_folder via exhume_indexer");
    let (tx, rx) = mpsc::channel(100);

    let app_handle = app.clone();
    let progress_thread = std::thread::spawn(move || {
        pump_progress_blocking(rx, app_handle);
    });

    let result = inner_index_folder(
        evidence_id,
        partition_id,
        folder_path,
        pool,
        Some(tx),
        cancel_token,
    )
    .await;
    let _ = progress_thread.join();
    result.map_err(|error| error.to_string())?;
    if let Some(message) = coverage_warning(pool, evidence_id, Some(partition_id)).await? {
        emit_progress_event(
            &evidence_id,
            ProgressMessageLevel::Module,
            ProgressMessageType::Info,
            message,
            app,
        );
    }
    Ok(())
}

/// Coverage is separate from the evidence's workflow stage. This query also
/// supports evidence databases created before indexing reports were introduced.
pub async fn coverage_warning(
    pool: &SqlitePool,
    evidence_id: i64,
    partition_id: Option<i64>,
) -> Result<Option<String>, String> {
    exhume_indexer::recovery::ensure_schema(pool)
        .await
        .map_err(|error| error.to_string())?;
    let present: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='index_inventory'",
    )
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;
    if present == 0 {
        return Ok(Some("[WARNING] Index coverage is unreported for this legacy inventory. Re-index to record coverage diagnostics.".into()));
    }
    let rows=sqlx::query("SELECT r.status,r.report_json FROM index_inventory i JOIN index_runs r ON r.id=i.run_id WHERE i.evidence_id=? AND (? IS NULL OR i.partition_id=?)")
        .bind(evidence_id).bind(partition_id).bind(partition_id).fetch_all(pool).await.map_err(|e|e.to_string())?;
    if rows.is_empty() {
        return Ok(Some(
            "[WARNING] Index coverage is unreported; no inventory run is available.".into(),
        ));
    }
    let mut filesystem_issues = 0u64;
    let mut analysis_issues = 0u64;
    let mut recovery_issues = 0u64;
    let mut affected = 0u64;
    for row in rows {
        let status: String = row.get("status");
        if status != "complete" {
            affected += 1;
            let report: serde_json::Value =
                serde_json::from_str(&row.get::<String, _>("report_json"))
                    .map_err(|e| e.to_string())?;
            filesystem_issues = filesystem_issues.saturating_add(
                report
                    .pointer("/walk/issues")
                    .and_then(serde_json::Value::as_u64)
                    .unwrap_or(0),
            );
            analysis_issues =
                analysis_issues.saturating_add(report["phase_issues"].as_u64().unwrap_or(0));
            recovery_issues =
                recovery_issues.saturating_add(report["recovery_issues"].as_u64().unwrap_or(0));
        }
    }
    Ok((affected>0).then(||format!("[WARNING] Analysis remains incomplete across {affected} partition(s): {filesystem_issues} filesystem diagnostics, {analysis_issues} analysis diagnostics, {recovery_issues} unresolved recovery jobs or diagnostics. Review index_runs, index_issues and the recovery panel.")))
}

/// Keep phase diagnostics in the same durable run as its published inventory.
pub async fn run_analysis_phase<F, Fut>(
    pool: &SqlitePool,
    evidence_id: i64,
    partition_id: i64,
    phase: exhume_indexer::report::IndexPhase,
    progress: mpsc::Sender<IndexerEvent>,
    cancel: Option<Arc<AtomicBool>>,
    operation: F,
) -> Result<(), String>
where
    F: FnOnce(mpsc::Sender<IndexerEvent>) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let present: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='index_inventory'",
    )
    .fetch_one(pool)
    .await
    .map_err(|error| error.to_string())?;
    let report = if present == 0 {
        None
    } else {
        exhume_indexer::latest_inventory_report(pool, evidence_id, partition_id)
            .await
            .map_err(|error| error.to_string())?
    };
    if let Some(mut report) = report {
        exhume_indexer::report::run_reported_phase_cooperatively(
            pool,
            &mut report,
            phase,
            Some(progress),
            cancel,
            operation,
        )
        .await
        .map_err(|error| error.to_string())?;
        if report.status == exhume_indexer::IndexStatus::Cancelled {
            return Err("Analysis cancelled; the published inventory was retained.".into());
        }
    } else {
        // Older inventories have no discovery report. Their existing workflow
        // stays available, with coverage explicitly described as unreported.
        operation(progress).await;
    }
    Ok(())
}

/// Load published coverage and finalize reports abandoned by an earlier process.
#[tauri::command]
pub async fn get_processing_coverage(
    app: AppHandle,
    evidence_id: i64,
    partition_id: Option<i64>,
    offset: Option<i64>,
) -> Result<serde_json::Value, String> {
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use tauri::Manager;
    if evidence_id <= 0 || partition_id.is_some_and(|id| id <= 0) || offset.unwrap_or(0) < 0 {
        return Err("Invalid coverage scope.".into());
    }
    let (main_path, path) = crate::app_evidence_paths(&app, evidence_id)?;
    if !path.is_file() {
        return Ok(serde_json::json!({"state":"unknown","issueCount":0,"diagnostics":[]}));
    }
    let state = app.state::<crate::ProcessingState>();
    // The reservation excludes processing/recovery/reset while reconciling.
    let reservation = state
        .begin_idle_lifecycle(evidence_id, "load coverage")
        .ok();
    let main = crate::open_existing_main_pool(&main_path).await?;
    let lifecycle = sqlx::query_scalar::<_, i64>("SELECT status FROM evidence WHERE id=?")
        .bind(evidence_id)
        .fetch_optional(&main)
        .await;
    main.close().await;
    let lifecycle = lifecycle
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "This evidence is no longer registered.".to_string())?;
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(path)
                .read_only(reservation.is_none())
                .create_if_missing(false),
        )
        .await
        .map_err(|e| e.to_string())?;
    let result = async {
        let present: i64 = sqlx::query_scalar("SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('index_inventory','index_runs')").fetch_one(&pool).await.map_err(|e| e.to_string())?;
        if reservation.is_some() && present == 2 {
            finalize_interrupted_reports(&pool, evidence_id, partition_id).await?;
        }
        let mut coverage = read_coverage(&pool, evidence_id, partition_id, offset.unwrap_or(0)).await?;
        apply_lifecycle_assessment(&mut coverage, lifecycle, reservation.is_none());
        Ok(coverage)
    }.await;
    pool.close().await;
    result
}

fn apply_lifecycle_assessment(coverage: &mut serde_json::Value, lifecycle: i64, busy: bool) {
    coverage["lifecycleStatus"] = lifecycle.into();
    // An index run may have completed just before the next phase started.
    // Keep that report intact, but do not call the interrupted pipeline complete.
    if matches!(
        coverage["state"].as_str(),
        Some("complete" | "completed_with_issues")
    ) {
        if lifecycle < 0 && lifecycle != -2 {
            coverage["indexState"] = coverage["state"].clone();
            coverage["state"] = "stopped".into();
        } else if busy && matches!(lifecycle, -2 | 2 | 3 | 4) {
            coverage["state"] = "running".into();
        }
    }
}

pub(crate) async fn finalize_interrupted_reports(
    pool: &SqlitePool,
    evidence_id: i64,
    partition_id: Option<i64>,
) -> Result<(), String> {
    sqlx::query("UPDATE index_runs SET status='aborted',report_json=CASE WHEN json_valid(report_json) THEN json_set(report_json,'$.status','aborted') ELSE report_json END,error='Processing was interrupted before report finalization',finished_at=CAST(strftime('%s','now') AS INTEGER) WHERE status='running' AND evidence_id=? AND (? IS NULL OR partition_id=?)")
        .bind(evidence_id).bind(partition_id).bind(partition_id).execute(pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

async fn read_coverage(
    pool: &SqlitePool,
    evidence_id: i64,
    partition_id: Option<i64>,
    offset: i64,
) -> Result<serde_json::Value, String> {
    let present: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('index_inventory','index_runs','index_issues')"
    ).fetch_one(pool).await.map_err(|e| e.to_string())?;
    if present != 3 {
        return Ok(serde_json::json!({"state":"unknown","issueCount":0,"diagnostics":[]}));
    }
    let rows = sqlx::query(
        "SELECT r.id,p.id AS partition_id,r.status,r.report_json,r.error FROM partitions p LEFT JOIN index_runs r ON r.id=(SELECT max(n.id) FROM index_runs n WHERE n.evidence_id=p.evidence_id AND n.partition_id=p.id) WHERE p.evidence_id=? AND (? IS NULL OR p.id=?) ORDER BY p.id"
    ).bind(evidence_id).bind(partition_id).bind(partition_id)
        .fetch_all(pool).await.map_err(|e| e.to_string())?;
    let mut issues = 0u64;
    let mut state = "complete";
    let mut partitions = Vec::new();
    for row in &rows {
        let status: Option<String> = row.get("status");
        let (report, report_error) = match row.get::<Option<&str>, _>("report_json") {
            Some(json) => match serde_json::from_str::<exhume_indexer::IndexReport>(json) {
                Ok(report) => (Some(report), None),
                Err(error) => (
                    None,
                    Some(format!("Stored coverage details are unavailable: {error}")),
                ),
            },
            None => (None, None),
        };
        let count = if let Some(report) = &report {
            report.issue_count()
        } else {
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM index_issues WHERE run_id=?")
                .bind(row.get::<Option<i64>, _>("id"))
                .fetch_one(pool)
                .await
                .map_err(|e| e.to_string())? as u64
        };
        issues = issues.saturating_add(count);
        let assessment = match status.as_deref() {
            Some("failed" | "aborted") => "failed",
            Some("running") => "running",
            Some("cancelled") => "cancelled",
            Some("complete" | "completed_with_issues") if report.is_none() => "unknown",
            Some("complete") if count == 0 => "complete",
            Some("complete" | "completed_with_issues") => "completed_with_issues",
            _ => "unknown",
        };
        if coverage_priority(assessment) > coverage_priority(state) {
            state = assessment;
        }
        let reason = match (row.get::<Option<String>, _>("error"), report_error) {
            (Some(cause), Some(detail)) => Some(format!("{cause}. {detail}")),
            (cause, detail) => cause.or(detail),
        };
        partitions.push(serde_json::json!({
            "partitionId":row.get::<i64,_>("partition_id"),
            "runId":row.get::<Option<i64>,_>("id"),
            "status":status.as_deref().unwrap_or("unknown"),
            "issueCount":count,"reason":reason
        }));
    }
    if rows.is_empty() {
        state = "unknown";
    }
    let diagnostics = sqlx::query(
        "SELECT d.partition_id,d.phase,d.code,d.path,d.message FROM index_issues d WHERE d.evidence_id=? AND (? IS NULL OR d.partition_id=?) AND d.run_id=(SELECT max(r.id) FROM index_runs r WHERE r.evidence_id=d.evidence_id AND r.partition_id=d.partition_id) ORDER BY d.id LIMIT 101 OFFSET ?"
    ).bind(evidence_id).bind(partition_id).bind(partition_id).bind(offset)
        .fetch_all(pool).await.map_err(|e| e.to_string())?;
    let next = (diagnostics.len() > 100).then_some(offset.saturating_add(100));
    let diagnostics: Vec<_> = diagnostics.into_iter().take(100).map(|r| serde_json::json!({
        "partitionId":r.get::<i64,_>("partition_id"),"phase":r.get::<String,_>("phase"),
        "code":r.get::<String,_>("code"),"path":r.get::<Option<String>,_>("path"),"message":r.get::<String,_>("message")
    })).collect();
    Ok(
        serde_json::json!({"state":state,"issueCount":issues,"partitions":partitions,
        "diagnostics":diagnostics,"nextOffset":next}),
    )
}

// A cancelled/failed partition must remain visible regardless of query order.
fn coverage_priority(state: &str) -> u8 {
    match state {
        "failed" => 5,
        "running" => 4,
        "cancelled" => 3,
        "unknown" => 2,
        "completed_with_issues" => 1,
        _ => 0,
    }
}

#[cfg(test)]
mod coverage_tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    #[test]
    fn pipeline_context_does_not_promote_stopped_or_active_work_to_completion() {
        let mut summary = serde_json::json!({"state":"completed_with_issues","issueCount":7});
        apply_lifecycle_assessment(&mut summary, -1, false);
        assert_eq!(summary["state"], "stopped");
        assert_eq!(summary["issueCount"], 7);
        assert_eq!(summary["indexState"], "completed_with_issues");
        let mut active = serde_json::json!({"state":"complete"});
        apply_lifecycle_assessment(&mut active, 4, true);
        assert_eq!(active["state"], "running");
        let mut legacy = serde_json::json!({"state":"complete"});
        apply_lifecycle_assessment(&mut legacy, 5, false);
        assert_eq!(legacy["state"], "complete");
        let mut failed = serde_json::json!({"state":"failed"});
        apply_lifecycle_assessment(&mut failed, -1, false);
        assert_eq!(failed["state"], "failed");
    }

    #[tokio::test]
    async fn cancelled_phase_persists_diagnostics_and_remains_visible_after_reload() {
        let root = tempfile::tempdir().unwrap();
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        exhume_indexer::ensure_tables(&pool).await.unwrap();
        exhume_indexer::ensure_evidence_row(&pool, 1, root.path().to_str().unwrap(), true)
            .await
            .unwrap();
        let partition = exhume_indexer::insert_partition(
            &pool,
            1,
            exhume_indexer::PartitionKind::Folder,
            0,
            0,
            0,
            0,
            None,
        )
        .await
        .unwrap();
        exhume_indexer::index_folder_with_report(
            1,
            partition,
            root.path().display().to_string(),
            &pool,
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(
            read_coverage(&pool, 1, Some(partition), 0).await.unwrap()["state"],
            "complete"
        );
        let token = Arc::new(AtomicBool::new(false));
        let operation_token = token.clone();
        let (progress, _receiver) = mpsc::channel(100);
        let result = run_analysis_phase(
            &pool,
            1,
            partition,
            exhume_indexer::report::IndexPhase::ArtifactExtraction,
            progress,
            Some(token),
            |sender| async move {
                sender
                    .send(IndexerEvent {
                        evidence_id: 1,
                        event_type: IndexerEventType::Issue {
                            phase: exhume_indexer::report::IndexPhase::ArtifactExtraction,
                            code: exhume_indexer::report::IndexIssueCode::ParserFailed,
                            path: Some("/damaged".into()),
                            record_id: Some(7),
                            fatal: false,
                        },
                        message: "Synthetic parser issue before cancellation".into(),
                    })
                    .await
                    .unwrap();
                operation_token.store(true, Ordering::Relaxed);
            },
        )
        .await;
        assert!(result.is_err());
        let report = read_coverage(&pool, 1, Some(partition), 0).await.unwrap();
        assert_eq!(report["state"], "cancelled");
        assert_eq!(report["diagnostics"][0]["path"], "/damaged");
        assert_eq!(report["issueCount"], 1);
        assert_eq!(
            read_coverage(&pool, 99, None, 0).await.unwrap()["state"],
            "unknown"
        );
        sqlx::query("UPDATE index_runs SET status='running',report_json=json_set(report_json,'$.status','running'),finished_at=NULL")
            .execute(&pool).await.unwrap();
        finalize_interrupted_reports(&pool, 1, Some(partition))
            .await
            .unwrap();
        let interrupted = read_coverage(&pool, 1, Some(partition), 0).await.unwrap();
        assert_eq!(interrupted["state"], "failed");
        assert_eq!(interrupted["partitions"][0]["status"], "aborted");
        assert_eq!(interrupted["diagnostics"][0]["path"], "/damaged");
        let seconds: bool = sqlx::query_scalar("SELECT finished_at BETWEEN CAST(strftime('%s','now') AS INTEGER)-10 AND CAST(strftime('%s','now') AS INTEGER) FROM index_runs LIMIT 1").fetch_one(&pool).await.unwrap();
        assert!(seconds);
    }
    #[tokio::test]
    async fn mixed_partition_coverage_keeps_cancellation_unknown_runs_and_paged_diagnostics() {
        let root = tempfile::tempdir().unwrap();
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        exhume_indexer::ensure_tables(&pool).await.unwrap();
        exhume_indexer::ensure_evidence_row(&pool, 1, root.path().to_str().unwrap(), true)
            .await
            .unwrap();
        let mut partitions = Vec::new();
        for _ in 0..2 {
            let partition = exhume_indexer::insert_partition(
                &pool,
                1,
                exhume_indexer::PartitionKind::Folder,
                0,
                0,
                0,
                0,
                None,
            )
            .await
            .unwrap();
            exhume_indexer::index_folder_with_report(
                1,
                partition,
                root.path().display().to_string(),
                &pool,
                None,
                None,
            )
            .await
            .unwrap();
            partitions.push(partition);
        }
        for reversed in [false, true] {
            for (index, partition) in partitions.iter().enumerate() {
                let status = if (index == 0) == reversed {
                    "cancelled"
                } else {
                    "completed_with_issues"
                };
                sqlx::query("UPDATE index_runs SET status=?,report_json=json_set(report_json,'$.status',?) WHERE partition_id=?")
                    .bind(status).bind(status).bind(partition).execute(&pool).await.unwrap();
            }
            assert_eq!(
                read_coverage(&pool, 1, None, 0).await.unwrap()["state"],
                "cancelled"
            );
        }
        let unreported = exhume_indexer::insert_partition(
            &pool,
            1,
            exhume_indexer::PartitionKind::Folder,
            0,
            0,
            0,
            0,
            None,
        )
        .await
        .unwrap();
        let unknown = read_coverage(&pool, 1, Some(unreported), 0).await.unwrap();
        assert_eq!(unknown["state"], "unknown");
        assert!(unknown["partitions"][0]["runId"].is_null());
        let run: i64 = sqlx::query_scalar("SELECT max(id) FROM index_runs")
            .fetch_one(&pool)
            .await
            .unwrap();
        for number in 0..101 {
            sqlx::query("INSERT INTO index_issues(run_id,evidence_id,partition_id,phase,code,path,action,message,details_json) VALUES(?,1,?,'artifact_extraction','parser_failed',?,'skipped','Synthetic paged diagnostic','{}')")
                .bind(run).bind(partitions[1]).bind(format!("/fixture/{number}")).execute(&pool).await.unwrap();
        }
        let first = read_coverage(&pool, 1, Some(partitions[1]), 0)
            .await
            .unwrap();
        let second = read_coverage(&pool, 1, Some(partitions[1]), 100)
            .await
            .unwrap();
        assert_eq!(first["diagnostics"].as_array().unwrap().len(), 100);
        assert_eq!(first["nextOffset"], 100);
        assert_eq!(second["diagnostics"].as_array().unwrap().len(), 1);
        assert_eq!(second["diagnostics"][0]["path"], "/fixture/100");
        assert!(second["nextOffset"].is_null());
        assert_eq!(
            read_coverage(&pool, 1, Some(partitions[0]), 0)
                .await
                .unwrap()["diagnostics"],
            serde_json::json!([])
        );
    }
    #[tokio::test]
    async fn interrupted_unpublished_reports_keep_their_failure_and_explain_missing_details() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        exhume_indexer::ensure_tables(&pool).await.unwrap();
        exhume_indexer::ensure_evidence_row(&pool, 1, "/fixture", true)
            .await
            .unwrap();
        let partition = exhume_indexer::insert_partition(
            &pool,
            1,
            exhume_indexer::PartitionKind::Folder,
            0,
            0,
            0,
            0,
            None,
        )
        .await
        .unwrap();
        sqlx::query("INSERT INTO index_runs(evidence_id,partition_id,status,report_json) VALUES(1,?,'running','{}')")
            .bind(partition).execute(&pool).await.unwrap();
        finalize_interrupted_reports(&pool, 1, None).await.unwrap();
        let result = read_coverage(&pool, 1, Some(partition), 0).await.unwrap();
        assert_eq!(result["state"], "failed");
        assert_eq!(result["partitions"][0]["status"], "aborted");
        assert!(result["partitions"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("interrupted"));
        assert!(result["partitions"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("details are unavailable"));
        sqlx::query("UPDATE index_runs SET status='complete'")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            read_coverage(&pool, 1, Some(partition), 0).await.unwrap()["state"],
            "unknown"
        );
        sqlx::query("UPDATE index_runs SET status='running',report_json='{bad'")
            .execute(&pool)
            .await
            .unwrap();
        finalize_interrupted_reports(&pool, 1, None).await.unwrap();
        assert_eq!(
            read_coverage(&pool, 1, Some(partition), 0).await.unwrap()["state"],
            "failed"
        );
        let raw: String = sqlx::query_scalar("SELECT report_json FROM index_runs LIMIT 1")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(raw, "{bad");
    }
}
