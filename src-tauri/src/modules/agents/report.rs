//! Read only the persisted report selected by an authorized agent session.
use exhume_agent::investigation::InvestigationSnapshot;
use serde::Serialize;
use std::{fs::OpenOptions, io::Read};

const MAX_REPORT_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReport {
    pub session_id: String,
    pub revision: i64,
    pub markdown: String,
}

pub(super) fn check_revision(
    snapshot: &InvestigationSnapshot,
    expected_revision: i64,
) -> Result<(), String> {
    if snapshot.revision != snapshot.exported_revision {
        return Err("The current report has not been fully saved. Wait for the export to finish or repair the reported export error.".into());
    }
    if snapshot.revision != expected_revision {
        return Err("The report changed since this workspace snapshot. Refresh the report to load the current revision.".into());
    }
    Ok(())
}

/// Call on a blocking worker after session/window authorization. No path comes from IPC.
pub(super) fn read_saved_report(
    snapshot: &InvestigationSnapshot,
    expected_revision: i64,
) -> Result<AgentReport, String> {
    check_revision(snapshot, expected_revision)?;
    let metadata = std::fs::symlink_metadata(&snapshot.report_path)
        .map_err(|error| format!("Cannot inspect the saved Markdown report: {error}"))?;
    if !metadata.file_type().is_file() {
        return Err(
            "The saved report must be a regular file, not a symbolic link or directory.".into(),
        );
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options
        .open(&snapshot.report_path)
        .map_err(|error| format!("Cannot open the saved Markdown report: {error}"))?;
    let metadata = file
        .metadata()
        .map_err(|error| format!("Cannot inspect the opened Markdown report: {error}"))?;
    if !metadata.is_file() {
        return Err(
            "The saved report is no longer a regular file. Refresh before retrying.".into(),
        );
    }
    if metadata.len() > MAX_REPORT_BYTES {
        return Err("The report exceeds the 4 MiB preview limit. Open the Markdown report externally to read it in full.".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_REPORT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Cannot read the saved Markdown report: {error}"))?;
    if bytes.len() as u64 > MAX_REPORT_BYTES {
        return Err("The report exceeds the 4 MiB preview limit. Open the Markdown report externally to read it in full.".into());
    }
    let markdown = String::from_utf8(bytes).map_err(|_| {
        "The saved report is not valid UTF-8; its contents cannot be displayed reliably."
            .to_string()
    })?;
    let expected_header = format!(
        "# Investigation working report\n\nSession: `{}` · revision: {}\n",
        snapshot.session_id, expected_revision,
    );
    if !markdown.starts_with(&expected_header) {
        return Err("The saved report does not match this session and revision. Refresh the workspace; if this persists, repair the report export.".into());
    }
    Ok(AgentReport {
        session_id: snapshot.session_id.clone(),
        revision: expected_revision,
        markdown,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, InvestigationSnapshot, String) {
        let directory = tempfile::tempdir().unwrap();
        let snapshot = InvestigationSnapshot {
            session_id: "test-session".into(),
            revision: 7,
            exported_revision: 7,
            report_path: directory.path().join("report.md"),
            ..Default::default()
        };
        let markdown = "# Investigation working report\n\nSession: `test-session` · revision: 7\n\n## Observations\n\n- Saved **verbatim**.\n".to_string();
        std::fs::write(&snapshot.report_path, &markdown).unwrap();
        (directory, snapshot, markdown)
    }

    #[test]
    fn returns_persisted_markdown_and_rejects_stale_or_incomplete_revisions() {
        let (_directory, mut snapshot, markdown) = fixture();
        let report = read_saved_report(&snapshot, 7).unwrap();
        assert_eq!(report.markdown, markdown);
        assert_eq!(report.session_id, "test-session");
        assert_eq!(report.revision, 7);
        assert!(read_saved_report(&snapshot, 6)
            .unwrap_err()
            .contains("changed"));
        snapshot.exported_revision = 6;
        assert!(read_saved_report(&snapshot, 7)
            .unwrap_err()
            .contains("fully saved"));
        snapshot.exported_revision = 7;
        std::fs::write(
            &snapshot.report_path,
            markdown.replace("revision: 7", "revision: 8"),
        )
        .unwrap();
        assert!(read_saved_report(&snapshot, 7)
            .unwrap_err()
            .contains("does not match"));
        std::fs::write(
            &snapshot.report_path,
            markdown.replace("test-session", "other-session"),
        )
        .unwrap();
        assert!(read_saved_report(&snapshot, 7)
            .unwrap_err()
            .contains("does not match"));
    }

    #[test]
    fn rejects_oversized_invalid_utf8_and_missing_reports() {
        let (_directory, snapshot, _) = fixture();
        OpenOptions::new()
            .write(true)
            .open(&snapshot.report_path)
            .unwrap()
            .set_len(MAX_REPORT_BYTES + 1)
            .unwrap();
        assert!(read_saved_report(&snapshot, 7)
            .unwrap_err()
            .contains("4 MiB"));
        std::fs::write(&snapshot.report_path, [0xff]).unwrap();
        assert!(read_saved_report(&snapshot, 7)
            .unwrap_err()
            .contains("UTF-8"));
        std::fs::remove_file(&snapshot.report_path).unwrap();
        assert!(read_saved_report(&snapshot, 7)
            .unwrap_err()
            .contains("Cannot inspect"));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlinks_instead_of_reading_unrelated_files() {
        let (_directory, snapshot, _) = fixture();
        let other = snapshot.report_path.with_extension("other");
        std::fs::rename(&snapshot.report_path, &other).unwrap();
        std::os::unix::fs::symlink(other, &snapshot.report_path).unwrap();
        assert!(read_saved_report(&snapshot, 7)
            .unwrap_err()
            .contains("symbolic link"));
    }
}
