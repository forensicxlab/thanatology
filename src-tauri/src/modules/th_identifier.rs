use exhume_filesystem::filesystem::DirectoryCommon;
use exhume_filesystem::Filesystem;
use serde::Serialize;
use sqlx::{Pool, Sqlite};
use tauri::AppHandle;

use crate::modules::utils::th_progress::{
    emit_progress_event, ProgressMessageLevel, ProgressMessageType,
};
use tokio::sync::mpsc;

#[derive(Serialize)]
struct ProgressPayload {
    current: u64,
    total: u64,
    message: String,
}

pub async fn identify_file_types<T: Filesystem>(
    fs: &mut T,
    evidence_id: i64,
    partition_id: i64,
    app: &AppHandle,
    pool: Pool<Sqlite>,
    cancel_token: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
) -> Result<(), String>
where
    T::DirectoryType: DirectoryCommon,
{
    let (tx, mut rx) = mpsc::channel::<exhume_indexer::IndexerEvent>(100);
    let app_clone = app.clone();

    // Spawn a task to listen for progress events from the headless indexer
    let monitor = tokio::spawn(async move {
        while let Some(event) = rx.recv().await {
            #[allow(unreachable_patterns)]
            match event.event_type {
                exhume_indexer::IndexerEventType::Info
                | exhume_indexer::IndexerEventType::Warning => emit_progress_event(
                    &event.evidence_id,
                    ProgressMessageLevel::Module,
                    ProgressMessageType::Info,
                    event.message,
                    &app_clone,
                ),
                exhume_indexer::IndexerEventType::Success => emit_progress_event(
                    &event.evidence_id,
                    ProgressMessageLevel::Module,
                    ProgressMessageType::Success,
                    event.message,
                    &app_clone,
                ),
                exhume_indexer::IndexerEventType::Error => emit_progress_event(
                    &event.evidence_id,
                    ProgressMessageLevel::Module,
                    ProgressMessageType::Error,
                    event.message,
                    &app_clone,
                ),
                exhume_indexer::IndexerEventType::Progress { current, total } => {
                    emit_progress_event(
                        &event.evidence_id,
                        ProgressMessageLevel::Module,
                        ProgressMessageType::Progress,
                        ProgressPayload {
                            current,
                            total,
                            message: event.message,
                        },
                        &app_clone,
                    )
                }
                exhume_indexer::IndexerEventType::ParserProgress { .. } => emit_progress_event(
                    &event.evidence_id,
                    ProgressMessageLevel::Module,
                    ProgressMessageType::Info,
                    event.message,
                    &app_clone,
                ),
                _ => emit_progress_event(
                    &event.evidence_id,
                    ProgressMessageLevel::Module,
                    ProgressMessageType::Info,
                    format!("[WARNING] {}", event.message),
                    &app_clone,
                ),
            };
        }
    });

    let operation_cancel = cancel_token.clone();
    let result = crate::modules::th_index::run_analysis_phase(
        &pool,
        evidence_id,
        partition_id,
        exhume_indexer::report::IndexPhase::FileSignature,
        tx,
        cancel_token,
        |sender| async {
            exhume_indexer::identification::identify_file_types_with_cancellation(
                fs,
                evidence_id,
                partition_id,
                &pool,
                Some(sender),
                operation_cancel.clone(),
            )
            .await;
        },
    )
    .await;
    let _ = monitor.await;
    result
}
