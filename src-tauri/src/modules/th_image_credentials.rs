//! Session-only container credentials. Partition keys (for example BitLocker
//! FVEKs) remain independent. Neither credentials nor open options are serialized.

use exhume_body::{Body, BodyOpenError, BodyOpenErrorKind, BodyOpenOptions, CredentialKind};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use tauri::{AppHandle, Manager};
use zeroize::Zeroizing;

const MAX_PASSWORD_BYTES: usize = 65_536;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAccessError {
    code: &'static str,
    message: String,
}

impl ImageAccessError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl From<BodyOpenError> for ImageAccessError {
    fn from(error: BodyOpenError) -> Self {
        let code = match error.kind() {
            BodyOpenErrorKind::CredentialRequired => "credentialRequired",
            BodyOpenErrorKind::CredentialVerificationFailed => "credentialVerificationFailed",
            BodyOpenErrorKind::UnsupportedEncryption => "unsupportedEncryption",
            BodyOpenErrorKind::Io => "sourceUnavailable",
            _ => "invalidImage",
        };
        Self::new(code, error.to_string())
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAccessStatus {
    path: String,
    encrypted: bool,
    unlocked: bool,
    password_supported: bool,
    format: Option<&'static str>,
    scheme: Option<&'static str>,
}

// This detects a replaced source; it is not an evidence-integrity hash. Segment
// validation and decryption remain the responsibility of exhume_body on open.
#[derive(PartialEq, Eq)]
struct SourceIdentity {
    canonical_path: PathBuf,
    length: u64,
    modified: SystemTime,
    #[cfg(unix)]
    device: u64,
    #[cfg(unix)]
    inode: u64,
}

impl SourceIdentity {
    fn read(path: &str) -> Result<Self, ImageAccessError> {
        let read = || -> std::io::Result<Self> {
            let canonical_path = std::fs::canonicalize(path)?;
            let metadata = std::fs::metadata(&canonical_path)?;
            #[cfg(unix)]
            use std::os::unix::fs::MetadataExt;
            Ok(Self {
                canonical_path,
                length: metadata.len(),
                modified: metadata.modified()?,
                #[cfg(unix)]
                device: metadata.dev(),
                #[cfg(unix)]
                inode: metadata.ino(),
            })
        };
        read().map_err(|error| ImageAccessError::new("sourceUnavailable", error.to_string()))
    }
}

struct ValidatedCredential {
    identity: SourceIdentity,
    options: Arc<BodyOpenOptions>,
}

#[derive(Default)]
pub struct ImageCredentials {
    entries: Mutex<HashMap<PathBuf, ValidatedCredential>>,
}

impl ImageCredentials {
    fn cached(&self, path: &str) -> Result<Option<Arc<BodyOpenOptions>>, ImageAccessError> {
        let identity = SourceIdentity::read(path);
        let mut entries = self
            .entries
            .lock()
            .map_err(|_| ImageAccessError::new("internal", "Cannot access image credentials."))?;
        if let (Ok(identity), Some(entry)) = (&identity, entries.get(Path::new(path))) {
            if identity == &entry.identity {
                return Ok(Some(entry.options.clone()));
            }
        }
        entries.remove(Path::new(path));
        identity?;
        Ok(None)
    }

    pub fn forget(&self, path: &str) {
        if let Ok(mut entries) = self.entries.lock() {
            entries.remove(Path::new(path));
        }
    }

    pub async fn forget_if_unshared(&self, pool: &sqlx::SqlitePool, path: &str, evidence_id: i64) {
        // Two evidence records may reference the same image. Resetting/deleting
        // one must not strand another record's processing workers without keys.
        match sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM evidence WHERE path = ? AND id != ?)",
        )
        .bind(path)
        .bind(evidence_id)
        .fetch_one(pool)
        .await
        {
            Ok(false) => self.forget(path),
            Ok(true) => (),
            Err(error) => {
                log::warn!("Could not check shared image credentials during cleanup: {error}")
            }
        }
    }

    fn status(&self, path: &str) -> Result<ImageAccessStatus, ImageAccessError> {
        let cached = self.cached(path)?;
        // Folders have no container header. Other formats are probed by the
        // framework so recognized unsupported encryption never falls back to RAW.
        let encryption = if Path::new(path).is_dir() {
            None
        } else {
            Body::probe_encryption(path, "auto")?
        };
        Ok(ImageAccessStatus {
            path: path.to_owned(),
            encrypted: encryption.is_some(),
            unlocked: encryption.is_none() || cached.is_some(),
            password_supported: encryption.as_ref().is_some_and(|info| {
                info.supported && info.credential_kind == CredentialKind::Password
            }),
            format: encryption.as_ref().map(|info| info.format),
            scheme: encryption.as_ref().map(|info| info.scheme),
        })
    }

    fn options(&self, path: &str) -> Result<Arc<BodyOpenOptions>, ImageAccessError> {
        if let Some(options) = self.cached(path)? {
            return Ok(options);
        }
        let status = self.status(path)?;
        if status.encrypted {
            return Err(if status.password_supported {
                ImageAccessError::new(
                    "credentialRequired",
                    "Unlock the evidence image with its container password first.",
                )
            } else {
                ImageAccessError::new(
                    "unsupportedEncryption",
                    "This image uses encryption that Exhume does not support.",
                )
            });
        }
        Ok(Arc::new(BodyOpenOptions::default()))
    }

    fn validate(
        path: &str,
        password: Zeroizing<String>,
    ) -> Result<ValidatedCredential, ImageAccessError> {
        if password.len() > MAX_PASSWORD_BYTES {
            return Err(ImageAccessError::new(
                "invalidPassword",
                "Image passwords must not exceed 64 KiB.",
            ));
        }
        let identity = SourceIdentity::read(path)?;
        let encryption = Body::probe_encryption(path, "auto")?.ok_or_else(|| {
            ImageAccessError::new(
                "notEncrypted",
                "This image does not require a container password.",
            )
        })?;
        if !encryption.supported || encryption.credential_kind != CredentialKind::Password {
            return Err(ImageAccessError::new(
                "unsupportedEncryption",
                "This image uses encryption that Exhume does not support.",
            ));
        }
        // Preserve every UTF-8 byte, including leading/trailing spaces and an
        // explicitly empty password. Exhume owns zeroizing credential storage.
        let options = Arc::new(BodyOpenOptions::default().with_password(password.as_bytes()));
        drop(password);
        let _body = Body::open(path.to_owned(), "auto", &options)?;
        if identity != SourceIdentity::read(path)? {
            return Err(ImageAccessError::new(
                "sourceChanged",
                "The evidence source changed while unlocking. Retry with the current source.",
            ));
        }
        Ok(ValidatedCredential { identity, options })
    }

    fn remember(
        &self,
        path: &str,
        credential: ValidatedCredential,
    ) -> Result<(), ImageAccessError> {
        if credential.identity != SourceIdentity::read(path)? {
            return Err(ImageAccessError::new(
                "sourceChanged",
                "The evidence source changed while unlocking.",
            ));
        }
        self.entries
            .lock()
            .map_err(|_| ImageAccessError::new("internal", "Cannot retain image credentials."))?
            .insert(PathBuf::from(path), credential);
        Ok(())
    }
}

pub fn body_open_options(app: &AppHandle, path: &str) -> Result<Arc<BodyOpenOptions>, String> {
    app.state::<ImageCredentials>()
        .options(path)
        .map_err(|error| error.message)
}

pub fn open_image(app: &AppHandle, path: &str) -> Result<Body, String> {
    let options = body_open_options(app, path)?;
    Body::open(path.to_owned(), "auto", &options).map_err(|error| error.to_string())
}

async fn registered_source(app: &AppHandle, evidence_id: i64) -> Result<String, ImageAccessError> {
    let load = async {
        let (main_db, _) = crate::app_evidence_paths(app, evidence_id)?;
        let pool = crate::open_existing_main_pool(&main_db).await?;
        let source = crate::fetch_evidence_source(&pool, evidence_id).await;
        pool.close().await;
        let source = source?;
        crate::validate_evidence_source(Path::new(&source.path), &source.evidence_type)?;
        Ok::<_, String>(source.path)
    };
    load.await
        .map_err(|error| ImageAccessError::new("sourceUnavailable", error))
}

#[tauri::command]
pub async fn get_evidence_container_status(
    app: AppHandle,
    evidence_id: i64,
) -> Result<ImageAccessStatus, ImageAccessError> {
    let path = registered_source(&app, evidence_id).await?;
    tauri::async_runtime::spawn_blocking(move || app.state::<ImageCredentials>().status(&path))
        .await
        .map_err(|_| ImageAccessError::new("internal", "Image inspection failed."))?
}

#[tauri::command]
pub async fn unlock_evidence_container(
    app: AppHandle,
    evidence_id: i64,
    password: String,
) -> Result<ImageAccessStatus, ImageAccessError> {
    let password = Zeroizing::new(password);
    let _work = crate::modules::th_updater::begin_work(&app, "Unlock evidence image")
        .map_err(|error| ImageAccessError::new("busy", error))?;
    let processing = app.state::<crate::ProcessingState>();
    let _guard = processing
        .begin_idle_lifecycle(evidence_id, "unlock")
        .map_err(|error| ImageAccessError::new("busy", error))?;
    let path = registered_source(&app, evidence_id).await?;
    let validation_path = path.clone();
    let credential = tauri::async_runtime::spawn_blocking(move || {
        ImageCredentials::validate(&validation_path, password)
    })
    .await
    .map_err(|_| ImageAccessError::new("internal", "Image unlock failed."))??;
    // Commit only after validation is awaited, while the lifecycle reservation
    // still excludes reset/relink/delete. Cancelled command futures never cache.
    let credentials = app.state::<ImageCredentials>();
    credentials.remember(&path, credential)?;
    credentials.status(&path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    const PASSWORD: &str = " fixture password ";

    fn fixture(directory: &Path) -> String {
        for (name, data) in [
            (
                "encrypted.E01",
                include_bytes!("../../tests/fixtures/encrypted.E01").as_slice(),
            ),
            (
                "encrypted.E02",
                include_bytes!("../../tests/fixtures/encrypted.E02").as_slice(),
            ),
        ] {
            std::fs::write(directory.join(name), data).unwrap();
        }
        directory
            .join("encrypted.E01")
            .to_string_lossy()
            .into_owned()
    }

    fn unlock(credentials: &ImageCredentials, path: &str) {
        let validated =
            ImageCredentials::validate(path, Zeroizing::new(PASSWORD.to_string())).unwrap();
        credentials.remember(path, validated).unwrap();
    }

    #[test]
    fn encrypted_images_require_validation_and_preserve_password_spaces() {
        let directory = tempfile::tempdir().unwrap();
        let path = fixture(directory.path());
        let credentials = ImageCredentials::default();
        let status = credentials.status(&path).unwrap();
        assert!(status.encrypted && status.password_supported && !status.unlocked);
        assert_eq!(
            credentials.options(&path).unwrap_err().code,
            "credentialRequired"
        );
        for password in ["wrong", "", PASSWORD.trim()] {
            let error = ImageCredentials::validate(&path, Zeroizing::new(password.to_string()))
                .err()
                .unwrap();
            assert_eq!(error.code, "credentialVerificationFailed");
            assert!(!credentials.status(&path).unwrap().unlocked);
        }
        unlock(&credentials, &path);
        assert!(credentials.status(&path).unwrap().unlocked);
        let options = credentials.options(&path).unwrap();
        for segment in [path.clone(), path.replace(".E01", ".E02")] {
            let mut body = Body::open(segment, "auto", &options).unwrap();
            assert_eq!(body.get_image_size(), 1024);
            let mut bytes = Vec::new();
            body.read_to_end(&mut bytes).unwrap();
            assert_eq!(&bytes[510..512], b"\x55\xaa");
            assert!(bytes[512..].starts_with(b"Encrypted EWF release fixture.\n"));
        }
        assert_eq!(
            std::fs::read(&path).unwrap(),
            include_bytes!("../../tests/fixtures/encrypted.E01")
        );
        assert!(!ImageCredentials::default().status(&path).unwrap().unlocked);
    }

    #[test]
    fn forgetting_credentials_requires_another_unlock() {
        let directory = tempfile::tempdir().unwrap();
        let path = fixture(directory.path());
        let credentials = ImageCredentials::default();
        unlock(&credentials, &path);
        // Running workers retain their validated options until they finish.
        let worker_options = credentials.options(&path).unwrap();
        credentials.forget(&path);
        assert_eq!(
            credentials.options(&path).unwrap_err().code,
            "credentialRequired"
        );
        assert!(Body::open(path, "auto", &worker_options).is_ok());
    }

    #[tokio::test]
    async fn cleanup_preserves_credentials_used_by_another_evidence_record() {
        let directory = tempfile::tempdir().unwrap();
        let path = fixture(directory.path());
        let credentials = ImageCredentials::default();
        unlock(&credentials, &path);
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query("CREATE TABLE evidence (id INTEGER, path TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO evidence VALUES (1, ?), (2, ?)")
            .bind(&path)
            .bind(&path)
            .execute(&pool)
            .await
            .unwrap();
        credentials.forget_if_unshared(&pool, &path, 1).await;
        assert!(credentials.status(&path).unwrap().unlocked);
        sqlx::query("DELETE FROM evidence WHERE id = 2")
            .execute(&pool)
            .await
            .unwrap();
        credentials.forget_if_unshared(&pool, &path, 1).await;
        assert!(!credentials.status(&path).unwrap().unlocked);
        pool.close().await;
    }

    #[test]
    fn replaced_or_missing_source_evicts_cached_password() {
        let directory = tempfile::tempdir().unwrap();
        let path = fixture(directory.path());
        let credentials = ImageCredentials::default();
        unlock(&credentials, &path);
        std::fs::rename(&path, directory.path().join("original.E01")).unwrap();
        std::fs::write(&path, include_bytes!("../../tests/fixtures/encrypted.E01")).unwrap();
        assert!(!credentials.status(&path).unwrap().unlocked);
        unlock(&credentials, &path);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(
            credentials.status(&path).unwrap_err().code,
            "sourceUnavailable"
        );
        assert!(credentials.entries.lock().unwrap().is_empty());
    }

    #[test]
    fn failed_validation_does_not_replace_a_working_credential_or_expose_secrets() {
        let directory = tempfile::tempdir().unwrap();
        let path = fixture(directory.path());
        let credentials = ImageCredentials::default();
        unlock(&credentials, &path);
        let secret = "never disclose this submitted password";
        let error = ImageCredentials::validate(&path, Zeroizing::new(secret.to_string()))
            .err()
            .unwrap();
        assert!(!serde_json::to_string(&error).unwrap().contains(secret));
        assert!(!format!("{error:?}").contains(secret));
        let status = credentials.status(&path).unwrap();
        assert!(status.unlocked);
        assert!(!serde_json::to_string(&status).unwrap().contains(PASSWORD));
        assert!(!format!("{:?}", credentials.options(&path).unwrap()).contains(PASSWORD));
    }

    #[test]
    fn source_cannot_be_replaced_between_validation_and_commit() {
        let directory = tempfile::tempdir().unwrap();
        let path = fixture(directory.path());
        let validated =
            ImageCredentials::validate(&path, Zeroizing::new(PASSWORD.to_string())).unwrap();
        std::fs::rename(&path, directory.path().join("original.E01")).unwrap();
        std::fs::write(&path, include_bytes!("../../tests/fixtures/encrypted.E01")).unwrap();
        let credentials = ImageCredentials::default();
        assert_eq!(
            credentials.remember(&path, validated).unwrap_err().code,
            "sourceChanged"
        );
        assert!(credentials.entries.lock().unwrap().is_empty());
    }

    #[test]
    fn plaintext_and_folders_need_no_password_and_do_not_cache_one() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory
            .path()
            .join("disk.raw")
            .to_string_lossy()
            .into_owned();
        std::fs::write(&path, [0u8; 1024]).unwrap();
        let credentials = ImageCredentials::default();
        for source in [&path, directory.path().to_str().unwrap()] {
            let status = credentials.status(source).unwrap();
            assert!(!status.encrypted && status.unlocked);
            assert!(credentials.options(source).is_ok());
        }
        assert!(Body::open(path.clone(), "auto", &credentials.options(&path).unwrap()).is_ok());
        let error = ImageCredentials::validate(&path, Zeroizing::new(PASSWORD.to_string()))
            .err()
            .unwrap();
        assert_eq!(error.code, "notEncrypted");
        assert!(credentials.entries.lock().unwrap().is_empty());
    }

    #[test]
    fn oversized_password_is_rejected_before_opening_source() {
        let error = ImageCredentials::validate(
            "missing",
            Zeroizing::new("x".repeat(MAX_PASSWORD_BYTES + 1)),
        )
        .err()
        .unwrap();
        assert_eq!(error.code, "invalidPassword");
    }

    #[test]
    fn unsupported_and_damaged_encryption_do_not_become_plaintext() {
        let directory = tempfile::tempdir().unwrap();
        let path = fixture(directory.path());
        let mut bytes = std::fs::read(&path).unwrap();
        bytes[8..12].copy_from_slice(&99u32.to_le_bytes());
        std::fs::write(&path, &bytes).unwrap();
        let credentials = ImageCredentials::default();
        assert_eq!(
            credentials.options(&path).unwrap_err().code,
            "unsupportedEncryption"
        );
        let error = ImageCredentials::validate(&path, Zeroizing::new(PASSWORD.to_string()))
            .err()
            .unwrap();
        assert_eq!(error.code, "unsupportedEncryption");
        std::fs::write(&path, b"ADCRYPT\0").unwrap();
        assert!(credentials.status(&path).is_err());
        assert!(credentials.options(&path).is_err());
        assert!(credentials.entries.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn encrypted_filesystem_can_be_reopened_for_indexing_and_agent_extraction() {
        use exhume_filesystem::{detected_fs::detect_filesystem, Filesystem};
        let directory = tempfile::tempdir().unwrap();
        let path = directory
            .path()
            .join("filesystem.E01")
            .to_string_lossy()
            .into_owned();
        std::fs::write(
            &path,
            include_bytes!("../../tests/fixtures/encrypted-ext2.E01"),
        )
        .unwrap();
        let credentials = ImageCredentials::default();
        unlock(&credentials, &path);
        let options = credentials.options(&path).unwrap();
        let body = Body::open(path.clone(), "auto", &options).unwrap();
        assert_eq!(body.get_image_size(), 65_536);
        assert!(std::fs::metadata(&path).unwrap().len() < body.get_image_size());
        let mut fs = detect_filesystem(&body, 0, body.get_image_size(), None).unwrap();
        let file = fs.get_file(11).unwrap();
        let expected = b"Thanatology encrypted EWF filesystem fixture.\n";
        assert_eq!(fs.read_file_content(&file).unwrap(), expected);

        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        exhume_indexer::ensure_tables(&pool).await.unwrap();
        sqlx::query("INSERT INTO partitions (id, evidence_id, kind, size_sectors, size_bytes) VALUES (1, 1, 'logical', 128, 65536)")
            .execute(&pool).await.unwrap();
        exhume_indexer::index_partition_with_options(
            1,
            1,
            128,
            0,
            path.clone(),
            "auto",
            &options,
            &pool,
            None,
            None,
        )
        .await
        .unwrap();
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM system_files WHERE identifier = 11 AND name = 'note.txt'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(count, 1);
        let extracted = exhume_agent::evidence_io::extract_file_bytes_with_options(
            &pool,
            &path,
            11,
            1,
            directory.path(),
            &options,
        )
        .await
        .unwrap();
        assert_eq!(extracted.content, expected);
        assert_eq!(std::fs::read(extracted.dump_path).unwrap(), expected);
        pool.close().await;
    }
}
