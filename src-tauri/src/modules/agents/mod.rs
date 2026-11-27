pub mod auth;
pub mod manager;
pub mod models;
pub mod report;
pub mod runtime;
pub mod specialists;
pub mod supervisor;
pub mod tools;

use serde::{Deserialize, Serialize};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePool, SqlitePoolOptions};
use std::str::FromStr;
use std::time::Duration;
use tauri::{AppHandle, Manager};

fn resolve_sqlite_url(app: &AppHandle, path_or_url: &str) -> String {
    let relative_path = path_or_url.trim_start_matches("sqlite:");

    // If the path is already absolute, just use it
    let path = std::path::Path::new(relative_path);
    if path.is_absolute() {
        return format!("sqlite:{}", relative_path);
    }

    // Otherwise, resolve via app_local_data_dir
    let base_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::path::PathBuf::from("."));
    let full_path = base_dir.join(relative_path);
    format!("sqlite:{}", full_path.to_string_lossy())
}

async fn open_pool(app: &AppHandle, db_path_or_url: &str) -> Result<SqlitePool, sqlx::Error> {
    let url = resolve_sqlite_url(app, db_path_or_url);
    let opts = SqliteConnectOptions::from_str(&url)?
        .with_regexp()
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(sqlx::sqlite::SqliteSynchronous::Normal)
        .busy_timeout(Duration::from_secs(30))
        .create_if_missing(false);

    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(opts)
        .await
}

#[tauri::command]
#[expect(
    clippy::too_many_arguments,
    reason = "Preserves the existing Tauri command payload"
)]
pub async fn investigate_with_agent(
    app: AppHandle,
    evidence_db_path: String,
    instruction: String,
    history: Vec<supervisor::ChatMessage>,
    ai_provider: String,
    ai_endpoint: String,
    ai_model: String,
    ai_api_key: String,
) -> Result<supervisor::Report, String> {
    let _update_work = crate::modules::th_updater::begin_work(&app, "AI investigation")?;
    // This compatibility entry point has no investigator decision channel. Never
    // route it through the former autonomous supervisor and bypass shared policy.
    let _ = (
        evidence_db_path,
        instruction,
        history,
        ai_provider,
        ai_endpoint,
        ai_model,
        ai_api_key,
    );
    Ok(supervisor::Report {
        summary: "Investigator decision required. Open the Exhume Agent workspace for this evidence, complete the case brief, and approve an investigation step. No evidence tools or model requests were run through this legacy entry point.".into(),
        findings: Vec::new(),
    })
}

#[derive(Serialize, Deserialize, sqlx::FromRow)]
pub struct MentionFileResult {
    pub identifier: i64,
    pub partition_id: i64,
    pub name: String,
    pub absolute_path: String,
}

#[tauri::command]
pub async fn search_files_for_mention(
    app: AppHandle,
    evidence_db_path: String,
    query: String,
) -> Result<Vec<MentionFileResult>, String> {
    if query.trim().is_empty() {
        return Ok(vec![]);
    }

    let evidence_pool = open_pool(&app, &evidence_db_path)
        .await
        .map_err(|e| format!("Failed to open evidence db: {}", e))?;

    // We use LIKE '%query%' to find matching file names quickly.
    // LIMIT 10 to keep the dropdown UI responsive and clean.
    let _sql = "SELECT identifier, partition_id, name, absolute_path FROM system_files WHERE name LIKE ? OR absolute_path LIKE ? LIMIT 10";
    let filter = format!("%{}%", query);

    let rows = sqlx::query_as::<_, MentionFileResult>(
        "SELECT identifier, partition_id, name, absolute_path FROM system_files WHERE name LIKE ? OR absolute_path LIKE ? LIMIT 10"
    )
    .bind(filter.clone())
    .bind(filter)
    .fetch_all(&evidence_pool)
    .await
    .map_err(|e| format!("Failed to query system_files: {}", e))?;

    Ok(rows)
}
