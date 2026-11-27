use super::*;
use exhume_body::BodyOpenOptions;
use std::io::{Cursor, Write};

fn put32(bytes: &mut [u8], at: usize, value: u32) {
    bytes[at..at + 4].copy_from_slice(&value.to_le_bytes());
}
fn put64(bytes: &mut [u8], at: usize, value: u64) {
    bytes[at..at + 8].copy_from_slice(&value.to_le_bytes());
}
fn crc(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 0 {
                crc >> 1
            } else {
                (crc >> 1) ^ 0xedb8_8320
            };
        }
    }
    !crc
}
fn entry(bytes: &mut [u8], sector: usize, slot: usize, start: u64, end: u64, guid: u8) {
    let at = sector * 2 + slot * 128;
    bytes[at..at + 128].fill(0);
    bytes[at..at + 16].copy_from_slice(&[
        0xa2, 0xa0, 0xd0, 0xeb, 0xe5, 0xb9, 0x33, 0x44, 0x87, 0xc0, 0x68, 0xb6, 0xb7, 0x26, 0x99,
        0xc7,
    ]);
    bytes[at + 16..at + 32].fill(guid);
    put64(bytes, at + 32, start);
    put64(bytes, at + 40, end);
}
fn refresh_header(bytes: &mut [u8], at: usize) {
    put32(bytes, at + 16, 0);
    put32(bytes, at + 16, crc(&bytes[at..at + 92]));
}
fn sync(bytes: &mut [u8], sector: usize) {
    let backup = sector * 511 - 2048_usize.div_ceil(sector) * sector;
    bytes.copy_within(sector * 2..sector * 2 + 2048, backup);
    for (header, table) in [(sector, sector * 2), (sector * 511, backup)] {
        put32(bytes, header + 88, crc(&bytes[table..table + 2048]));
        refresh_header(bytes, header);
    }
}
fn fixture(sector: usize) -> Vec<u8> {
    let mut bytes = vec![0; sector * 512];
    bytes[510..512].copy_from_slice(&[0x55, 0xaa]);
    bytes[450] = 0xee;
    put32(&mut bytes, 454, 1);
    put32(&mut bytes, 458, 511);
    for (header_lba, other, table) in [(1, 511, 2), (511, 1, 511 - 2048_usize.div_ceil(sector))] {
        let at = header_lba * sector;
        bytes[at..at + 8].copy_from_slice(b"EFI PART");
        put32(&mut bytes, at + 8, 0x10000);
        put32(&mut bytes, at + 12, 92);
        put64(&mut bytes, at + 24, header_lba as u64);
        put64(&mut bytes, at + 32, other);
        put64(&mut bytes, at + 40, 2 + 2048_usize.div_ceil(sector) as u64);
        put64(
            &mut bytes,
            at + 48,
            510 - 2048_usize.div_ceil(sector) as u64,
        );
        bytes[at + 56..at + 72].fill(42);
        put64(&mut bytes, at + 72, table as u64);
        put32(&mut bytes, at + 80, 16);
        put32(&mut bytes, at + 84, 128);
    }
    entry(&mut bytes, sector, 0, 0, 1, 1); // Observed metadata overlap, not a volume.
    entry(&mut bytes, sector, 3, 40, 167, 3); // Sparse original slot, contains ext2.
    entry(&mut bytes, sector, 7, 200, 207, 7); // Eligible geometry, unsupported content.
    sync(&mut bytes, sector);
    bytes
}
struct TestReader {
    cursor: Cursor<Vec<u8>>,
    sector: u32,
}
impl Read for TestReader {
    fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
        self.cursor.read(b)
    }
}
impl Seek for TestReader {
    fn seek(&mut self, p: SeekFrom) -> io::Result<u64> {
        self.cursor.seek(p)
    }
}
impl VolumeReader for TestReader {
    fn volume_len(&self) -> u64 {
        self.cursor.get_ref().len() as u64
    }
    fn sector_size(&self) -> u32 {
        self.sector
    }
}
fn report(bytes: Vec<u8>, sector: u32) -> GptInspection {
    inspect_gpt(&mut TestReader {
        cursor: Cursor::new(bytes),
        sector,
    })
    .unwrap()
}
fn select(report: &GptInspection, slot: u32) -> Selection {
    let table = report.selected_table().unwrap();
    Selection {
        source: table.source.into(),
        slot,
        partition_guid: table
            .entries
            .iter()
            .find(|e| e.slot == slot)
            .unwrap()
            .partition_guid
            .clone(),
        fvek: None,
    }
}
fn readable_image() -> tempfile::NamedTempFile {
    let mut ewf = tempfile::Builder::new().suffix(".E01").tempfile().unwrap();
    ewf.write_all(include_bytes!("../../tests/fixtures/encrypted-ext2.E01"))
        .unwrap();
    let mut body = Body::open(
        ewf.path().to_string_lossy().into_owned(),
        "auto",
        &BodyOpenOptions::default().with_password(b" fixture password "),
    )
    .unwrap();
    let mut fs = vec![0; 65536];
    body.read_exact(&mut fs).unwrap();
    let mut disk = fixture(512);
    disk[40 * 512..168 * 512].copy_from_slice(&fs);
    let mut file = tempfile::NamedTempFile::new().unwrap();
    file.write_all(&disk).unwrap();
    file
}
async fn pool() -> SqlitePool {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    exhume_indexer::ensure_tables(&pool).await.unwrap();
    sqlx::query("CREATE TABLE evidence_preprocessing_metadata (id INTEGER PRIMARY KEY, evidence_id INTEGER, disk_image_format TEXT)").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO evidence (id, case_id, name, type, path, status) VALUES (1, 1, 'synthetic', 'Physical Disk image', 'source', 0)").execute(&pool).await.unwrap();
    pool
}

#[test]
fn sparse_slots_and_excluded_entries_are_not_renumbered_or_promoted() {
    let report = report(fixture(512), 512);
    assert!(resolve_selections(&report, vec![select(&report, 0)]).is_err());
    let candidates = resolve_selections(&report, vec![select(&report, 3)]).unwrap();
    assert_eq!(candidates[0].extent.id, 3);
    assert_eq!(candidates[0].extent.start_bytes, 40 * 512);
    let mut wrong = select(&report, 3);
    wrong.source = CopySource::Backup;
    assert!(resolve_selections(&report, vec![wrong]).is_err());
    let mut wrong = select(&report, 3);
    wrong.partition_guid = "mismatched".into();
    assert!(resolve_selections(&report, vec![wrong]).is_err());
    assert!(resolve_selections(&report, vec![select(&report, 3), select(&report, 3)]).is_err());
}

#[test]
fn backup_selection_conflicts_overlaps_and_checksums_follow_library_policy() {
    let mut bytes = fixture(512);
    bytes[512 + 16] ^= 1;
    let backup = report(bytes, 512);
    assert_eq!(backup.selected_source, Some(GptCopy::Backup));
    assert_eq!(
        resolve_selections(&backup, vec![select(&backup, 3)]).unwrap()[0]
            .extent
            .id,
        3
    );
    let mut bytes = fixture(512);
    let at = 511 * 512;
    bytes[at + 56] ^= 1;
    refresh_header(&mut bytes, at);
    let conflict = report(bytes, 512);
    assert!(resolve_selections(&conflict, vec![select(&backup, 3)]).is_err());
    let mut bytes = fixture(512);
    entry(&mut bytes, 512, 7, 100, 220, 7);
    sync(&mut bytes, 512);
    let overlap = report(bytes, 512);
    assert!(resolve_selections(&overlap, vec![select(&overlap, 3)]).is_err());
    let mut bytes = fixture(512);
    entry(&mut bytes, 512, 7, 200, 207, 3);
    sync(&mut bytes, 512);
    let duplicates = report(bytes, 512);
    assert!(resolve_selections(&duplicates, vec![select(&duplicates, 3)]).is_err());
    let mut bytes = fixture(512);
    bytes[1024] ^= 1;
    bytes[511 * 512 - 2048] ^= 1;
    assert!(report(bytes, 512).selected_source.is_none());
    assert!(report(vec![0; 262144], 512).selected_source.is_none());
}

#[test]
fn wide_observations_and_headers_serialize_exactly_and_storage_limits_are_explicit() {
    let mut bytes = fixture(512);
    entry(&mut bytes, 512, 9, u64::MAX - 1, u64::MAX, 9);
    put64(&mut bytes, 1024 + 9 * 128 + 48, u64::MAX);
    sync(&mut bytes, 512);
    let report = report(bytes, 512);
    let mut candidate = resolve_selections(&report, vec![select(&report, 3)])
        .unwrap()
        .remove(0);
    candidate.extent.start_bytes = MAX_SAFE_INTEGER + 1;
    assert!(storage_geometry(&candidate).is_err());
    candidate.extent.start_bytes = 40 * 512;
    candidate.entry.attributes = u64::MAX;
    assert!(storage_geometry(&candidate).is_err());
    let view = inspection_view(report, "test".into()).unwrap();
    assert_eq!(
        view.copies[0].entries.last().unwrap().ending_lba,
        u64::MAX.to_string()
    );
    assert_eq!(
        view.copies[0].entries.last().unwrap().attributes,
        u64::MAX.to_string()
    );
    assert_eq!(view.copies[0].header["current_lba"], "1");
}

#[test]
fn fingerprints_bind_observations_and_source_identity_and_ipc_refuses_ranges() {
    let report = report(fixture(512), 512);
    assert_ne!(
        fingerprint(&report, "source-a").unwrap(),
        fingerprint(&report, "source-b").unwrap()
    );
    let mut changed = fixture(512);
    entry(&mut changed, 512, 3, 41, 168, 3);
    sync(&mut changed, 512);
    let changed = inspect_gpt(&mut TestReader {
        cursor: Cursor::new(changed),
        sector: 512,
    })
    .unwrap();
    assert_ne!(
        fingerprint(&report, "source-a").unwrap(),
        fingerprint(&changed, "source-a").unwrap()
    );
    assert!(serde_json::from_value::<Selection>(serde_json::json!({ "source": "primary", "slot": 3, "partition_guid": "guid", "start_bytes": 0 })).is_err());
}

#[test]
fn cancellation_is_scoped_and_stops_reads_and_probes() {
    let state = ForensicState::default();
    let operation = state.begin(1, "test-request".into()).unwrap();
    assert!(!state.cancel(1, "wrong-request").unwrap());
    assert!(state.begin(1, "duplicate".into()).is_err());
    assert!(state.cancel(1, "test-request").unwrap());
    let image = readable_image();
    let mut body = Body::try_new(image.path().to_string_lossy().into_owned(), "raw").unwrap();
    assert!(inspect_gpt(&mut CancellableReader {
        body: &mut body,
        cancel: &operation.cancelled
    })
    .is_err());
    let report = report(fixture(512), 512);
    assert!(probe_candidates(
        &body,
        resolve_selections(&report, vec![select(&report, 3)]).unwrap(),
        &operation.cancelled
    )
    .is_err());
    drop(operation);
    assert!(state.begin(1, "next-request".into()).is_ok());
}

#[tokio::test]
async fn readable_selections_persist_as_ordinary_rows_and_index_successfully() {
    let image = readable_image();
    let original = std::fs::read(image.path()).unwrap();
    let mut body = Body::try_new(image.path().to_string_lossy().into_owned(), "raw").unwrap();
    let report = inspect_gpt(&mut body).unwrap();
    let cancel = AtomicBool::new(false);
    let (readable, results) = probe_candidates(
        &body,
        resolve_selections(&report, vec![select(&report, 3), select(&report, 7)]).unwrap(),
        &cancel,
    )
    .unwrap();
    assert_eq!(readable.len(), 1);
    assert!(results[0].filesystem.is_some());
    assert!(results[1].error.is_some());
    let pool = pool().await;
    let ids = persist_selections(&pool, 1, "source", "Raw image format", &readable, &cancel)
        .await
        .unwrap();
    let row = sqlx::query("SELECT kind, first_byte_addr, sector_size, size_bytes FROM partitions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row.get::<String, _>("kind"), "gpt");
    assert_eq!(row.get::<i64, _>("first_byte_addr"), 40 * 512);
    assert_eq!(row.get::<i64, _>("sector_size"), 512);
    assert_eq!(row.get::<i64, _>("size_bytes"), 65536);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT status FROM evidence WHERE id = 1")
            .fetch_one(&pool)
            .await
            .unwrap(),
        1
    );
    exhume_indexer::index_partition_with_options(
        1,
        ids[0],
        128,
        40 * 512,
        image.path().to_string_lossy().into_owned(),
        "auto",
        &BodyOpenOptions::default(),
        &pool,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM system_files WHERE name = 'note.txt' AND partition_id = ?"
        )
        .bind(ids[0])
        .fetch_one(&pool)
        .await
        .unwrap(),
        1
    );
    assert_eq!(std::fs::read(image.path()).unwrap(), original);
}

#[tokio::test]
async fn unreadable_cancelled_failed_and_stale_saves_leave_existing_state_unchanged() {
    let report = report(fixture(512), 512);
    let candidates = resolve_selections(&report, vec![select(&report, 3)]).unwrap();
    let pool = pool().await;
    sqlx::query("INSERT INTO partitions (evidence_id, kind) VALUES (1, 'logical')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO evidence_preprocessing_metadata (evidence_id, disk_image_format) VALUES (1, 'old')").execute(&pool).await.unwrap();
    assert!(
        persist_selections(&pool, 1, "source", "raw", &[], &AtomicBool::new(false))
            .await
            .is_err()
    );
    assert!(persist_selections(
        &pool,
        1,
        "source",
        "raw",
        &candidates,
        &AtomicBool::new(true)
    )
    .await
    .is_err());
    assert!(persist_selections(
        &pool,
        1,
        "changed",
        "raw",
        &candidates,
        &AtomicBool::new(false)
    )
    .await
    .is_err());
    sqlx::query("CREATE TRIGGER refuse_gpt BEFORE INSERT ON partitions WHEN NEW.kind = 'gpt' BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END").execute(&pool).await.unwrap();
    assert!(persist_selections(
        &pool,
        1,
        "source",
        "raw",
        &candidates,
        &AtomicBool::new(false)
    )
    .await
    .is_err());
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT kind FROM partitions")
            .fetch_one(&pool)
            .await
            .unwrap(),
        "logical"
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            "SELECT disk_image_format FROM evidence_preprocessing_metadata"
        )
        .fetch_one(&pool)
        .await
        .unwrap(),
        "old"
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT status FROM evidence WHERE id = 1")
            .fetch_one(&pool)
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn actual_sector_size_is_persisted_without_assuming_512() {
    let report = report(fixture(4096), 4096);
    let candidates = resolve_selections(&report, vec![select(&report, 3)]).unwrap();
    let pool = pool().await;
    persist_selections(
        &pool,
        1,
        "source",
        "test-4k-reader",
        &candidates,
        &AtomicBool::new(false),
    )
    .await
    .unwrap();
    let row = sqlx::query("SELECT sector_size, first_byte_addr, size_bytes FROM partitions")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(row.get::<i64, _>("sector_size"), 4096);
    assert_eq!(row.get::<i64, _>("first_byte_addr"), 40 * 4096);
    assert_eq!(row.get::<i64, _>("size_bytes"), 128 * 4096);
}

#[test]
fn bitlocker_errors_allow_key_retry_without_promoting_a_failed_read() {
    let mut bytes = fixture(512);
    bytes[200 * 512 + 3..200 * 512 + 11].copy_from_slice(b"-FVE-FS-");
    let mut image = tempfile::NamedTempFile::new().unwrap();
    image.write_all(&bytes).unwrap();
    let mut body = Body::try_new(image.path().to_string_lossy().into_owned(), "raw").unwrap();
    let report = inspect_gpt(&mut body).unwrap();
    let (readable, results) = probe_candidates(
        &body,
        resolve_selections(&report, vec![select(&report, 7)]).unwrap(),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert!(readable.is_empty());
    assert!(results[0].needs_fvek);
    assert!(results[0].error.as_ref().unwrap().contains("BitLocker"));
    let mut retry = select(&report, 7);
    retry.fvek = Some("not-a-hex-key".into());
    let (readable, results) = probe_candidates(
        &body,
        resolve_selections(&report, vec![retry]).unwrap(),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert!(readable.is_empty());
    assert!(results[0].needs_fvek);
    assert_eq!(
        results[0].error.as_deref(),
        Some("BitLocker FVEK must be hexadecimal.")
    );
}
