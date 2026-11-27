// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri_plugin_sql::{Migration, MigrationKind};

fn main() {
    thanatology_lib::run(database_migrations());
}

fn database_migrations() -> Vec<Migration> {
    vec![
        // Migration 1: Create users table.
        Migration {
            version: 1,
            description: "create_users_table",
            sql: r#"
                CREATE TABLE IF NOT EXISTS users (
                    id   INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT    NOT NULL CHECK (LENGTH(name) > 2)
                );
            "#,
            kind: MigrationKind::Up,
        },
        // Migration 2: Create modules table with OS and parent-child relationship.
        Migration {
            version: 2,
            description: "create_modules_table",
            sql: r#"
                CREATE TABLE IF NOT EXISTS modules (
                    id          INTEGER PRIMARY KEY AUTOINCREMENT,
                    name        TEXT    NOT NULL,
                    category    TEXT    NOT NULL,
                    version     TEXT    NOT NULL,
                    description TEXT    NOT NULL,
                    os          TEXT    NOT NULL CHECK (os IN ('Linux', 'Windows', 'MacOs', 'Any')),
                    parent_id   INTEGER,
                    FOREIGN KEY (parent_id) REFERENCES modules(id)
                );
            "#,
            kind: MigrationKind::Up,
        },
        // Migration 3: Seed default modules (only if they do not already exist).
        Migration {
            version: 3,
            description: "seed_default_modules",
            sql: r#"
                INSERT INTO modules (name, category, version, description, os, parent_id)
                SELECT 'DFI', 'Filesystem', '1.0',
                       'Directory and File Indexing: Parse a filesystem to extract files and directories',
                       'Any', NULL
                WHERE NOT EXISTS (SELECT 1 FROM modules WHERE name = 'DFI');
            "#,
            kind: MigrationKind::Up,
        },
        // Migration 4: Create cases table and join table for collaborators (with CASCADE).
        Migration {
            version: 4,
            description: "create_cases_and_collaborators",
            sql: r#"
                CREATE TABLE IF NOT EXISTS cases (
                    id          INTEGER PRIMARY KEY AUTOINCREMENT,
                    name        TEXT    NOT NULL,
                    description TEXT    NOT NULL
                );

                CREATE TABLE IF NOT EXISTS case_collaborators (
                    case_id INTEGER NOT NULL,
                    user_id INTEGER NOT NULL,
                    PRIMARY KEY (case_id, user_id),
                    FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
            "#,
            kind: MigrationKind::Up,
        },
        // Migration 5: Create evidence table linked to cases (with CASCADE).
        Migration {
            version: 5,
            description: "create_evidence_table",
            sql: r#"
                CREATE TABLE IF NOT EXISTS evidence (
                    id          INTEGER PRIMARY KEY AUTOINCREMENT,
                    case_id     INTEGER NOT NULL,
                    name        TEXT    NOT NULL,
                    type        TEXT    NOT NULL CHECK (type IN ('Physical Disk image', 'Logical Disk image', 'Memory Image', 'Procmon dump', 'Folder')),
                    path        TEXT    NOT NULL,
                    description TEXT    NOT NULL,
                    status      INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE
                );
            "#,
            kind: MigrationKind::Up,
        },
        // Migration 6: Create partitions table referencing evidence (with CASCADE).
        Migration {
            version: 6,
            description: "create_partitions_table",
            sql: r#"
                CREATE TABLE IF NOT EXISTS partitions (
                    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                    evidence_id         INTEGER NOT NULL,
                    kind                TEXT    NOT NULL CHECK (kind IN ('mbr', 'gpt', 'logical', 'folder')),
                    first_byte_addr     INTEGER NOT NULL DEFAULT 0,
                    size_sectors        INTEGER NOT NULL DEFAULT 0,
                    sector_size         INTEGER NOT NULL DEFAULT 512,
                    size_bytes          INTEGER NOT NULL DEFAULT 0,
                    start_lba           INTEGER,
                    end_lba             INTEGER,
                    partition_guid      TEXT,
                    partition_type_guid TEXT,
                    partition_name      TEXT,
                    partition_type      INTEGER,
                    boot_indicator      INTEGER,
                    start_chs           BLOB,
                    end_chs             BLOB,
                    attributes          INTEGER,
                    description         TEXT    NOT NULL DEFAULT '',
                    fvek                TEXT,
                    FOREIGN KEY (evidence_id) REFERENCES evidence(id) ON DELETE CASCADE
                );
            "#,
            kind: MigrationKind::Up,
        },
        // Migration 7: Create evidence preprocessing metadata table (with CASCADE).
        Migration {
            version: 7,
            description: "create_evidence_preprocessing_metadata_table",
            sql: r#"
                CREATE TABLE IF NOT EXISTS evidence_preprocessing_metadata (
                    id                INTEGER PRIMARY KEY AUTOINCREMENT,
                    evidence_id       INTEGER NOT NULL,
                    disk_image_format TEXT    NOT NULL,
                    created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
                    FOREIGN KEY (evidence_id) REFERENCES evidence(id) ON DELETE CASCADE
                );
            "#,
            kind: MigrationKind::Up,
        },
        // Migration 8: Create evidence images table (with CASCADE).
        Migration {
            version: 8,
            description: "create_evidence_images_table",
            sql: r#"
                CREATE TABLE IF NOT EXISTS evidence_images (
                    id          INTEGER PRIMARY KEY AUTOINCREMENT,
                    evidence_id INTEGER NOT NULL,
                    caption     TEXT    NOT NULL CHECK (LENGTH(TRIM(caption)) > 0),
                    file_name   TEXT    NOT NULL,
                    mime_type   TEXT    NOT NULL,
                    source_kind TEXT    NOT NULL CHECK (source_kind IN ('camera', 'file')),
                    data        BLOB    NOT NULL,
                    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
                    FOREIGN KEY (evidence_id) REFERENCES evidence(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_evidence_images_evidence_id
                    ON evidence_images (evidence_id);
            "#,
            kind: MigrationKind::Up,
        },
        // Migration 9: User-configured local and remote web applications.
        Migration {
            version: 9,
            description: "create_external_applications_table",
            sql: r#"
                CREATE TABLE IF NOT EXISTS external_applications (
                    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                    name                TEXT    NOT NULL CHECK (LENGTH(TRIM(name)) BETWEEN 1 AND 64),
                    description         TEXT    NOT NULL DEFAULT '' CHECK (LENGTH(description) <= 256),
                    url                 TEXT    NOT NULL CHECK (LENGTH(url) BETWEEN 1 AND 2048),
                    open_mode           TEXT    NOT NULL DEFAULT 'managed'
                                                CHECK (open_mode IN ('managed', 'browser')),
                    allow_insecure_http INTEGER NOT NULL DEFAULT 0
                                                CHECK (allow_insecure_http IN (0, 1)),
                    enabled             INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
                    show_dashboard      INTEGER NOT NULL DEFAULT 1 CHECK (show_dashboard IN (0, 1)),
                    show_sidebar        INTEGER NOT NULL DEFAULT 1 CHECK (show_sidebar IN (0, 1)),
                    icon_data_url       TEXT CHECK (icon_data_url IS NULL OR LENGTH(icon_data_url) <= 700000),
                    sort_order          INTEGER NOT NULL DEFAULT 0,
                    created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
                    updated_at          TEXT    NOT NULL DEFAULT (datetime('now'))
                );

                CREATE INDEX IF NOT EXISTS idx_external_applications_navigation
                    ON external_applications (enabled, sort_order, name);
            "#,
            kind: MigrationKind::Up,
        },
        // Migration 10: Investigator tags and comments on files and parsed
        // artefacts. Stored here rather than in evidences/<id>.db so they
        // survive re-processing, which deletes that database and regenerates
        // its row ids. `locator` is the stable identity used to re-resolve an
        // item after re-processing; `item_ref` is the row id when annotated.
        Migration {
            version: 10,
            description: "create_investigation_annotations",
            sql: r#"
                CREATE TABLE IF NOT EXISTS investigation_tags (
                    id         INTEGER PRIMARY KEY AUTOINCREMENT,
                    case_id    INTEGER NOT NULL,
                    name       TEXT    NOT NULL CHECK (LENGTH(TRIM(name)) BETWEEN 1 AND 64),
                    color      TEXT    NOT NULL DEFAULT 'default'
                                       CHECK (color IN ('default', 'primary', 'secondary', 'error', 'warning', 'info', 'success')),
                    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                    FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE
                );

                CREATE UNIQUE INDEX IF NOT EXISTS idx_investigation_tags_case_name
                    ON investigation_tags (case_id, name COLLATE NOCASE);

                CREATE TABLE IF NOT EXISTS annotated_items (
                    id           INTEGER PRIMARY KEY AUTOINCREMENT,
                    evidence_id  INTEGER NOT NULL,
                    partition_id INTEGER NOT NULL,
                    item_kind    TEXT    NOT NULL CHECK (item_kind IN ('file', 'artifact')),
                    item_ref     INTEGER NOT NULL,
                    locator      TEXT    NOT NULL,
                    label        TEXT    NOT NULL,
                    snapshot     TEXT,
                    created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                    UNIQUE (evidence_id, partition_id, item_kind, locator),
                    FOREIGN KEY (evidence_id) REFERENCES evidence(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS annotated_item_tags (
                    item_id    INTEGER NOT NULL,
                    tag_id     INTEGER NOT NULL,
                    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                    PRIMARY KEY (item_id, tag_id),
                    FOREIGN KEY (item_id) REFERENCES annotated_items(id) ON DELETE CASCADE,
                    FOREIGN KEY (tag_id) REFERENCES investigation_tags(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_annotated_item_tags_tag
                    ON annotated_item_tags (tag_id, item_id);

                CREATE TABLE IF NOT EXISTS annotated_item_comments (
                    id         INTEGER PRIMARY KEY AUTOINCREMENT,
                    item_id    INTEGER NOT NULL,
                    body       TEXT    NOT NULL CHECK (LENGTH(TRIM(body)) BETWEEN 1 AND 10000),
                    created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
                    updated_at TEXT,
                    FOREIGN KEY (item_id) REFERENCES annotated_items(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_annotated_item_comments_item
                    ON annotated_item_comments (item_id, id);
            "#,
            kind: MigrationKind::Up,
        },
    ]
}

#[cfg(test)]
mod migration_tests {
    use super::*;
    use sha2::{Digest, Sha384};

    #[tokio::test]
    async fn upgrades_26_1_0_cases_without_changing_applied_migrations() {
        // SHA-384 checksums read from the released v26.1.0 migration source.
        let released_checksums = [
            "1c8231ef80fa8698979694bc9f3445dc23331dba5df13635cd814f665efa2d2371b6f10bc7e7b1d6e317351d01005adc",
            "deade1182fc4a2c0b58843278689e05d7d643a4f4b1769c4dedb38ab32d8c0ef6536ac1d84349cda46b02e106098ec9b",
            "d13ca1114c392d23d545715ce0f9a365577f7626479695712f39ab8b6b466d7dcce5fbe0419b54a3fed774052176e8ca",
            "2825a691a2f5b2d7708c07a600287871b79aa59fe98e3a0bea3457ba50449757abea03c3de374bc506b85fbeadf0f877",
            "cb62894344e4f8cf599c974a051b296773694df1a1086d6edb0bef1ae4c29957707825c352b95f81b0d96cd730978d67",
            "9211b66bdb62918e1a7db6c381e0c5e27787b1476fa968734f34a18a33f95658394c4dd10d42ffc3a033075949d578af",
            "282d3ab85392ed7db03273548afb84d95c4d270a8b1138d870657a55136fb8e6b4d013f572fec10c63b64615c5574230",
            "dafc671e930be07b3bb1a87dd5836352e447c0b10ef8cb36d50b9cfe0f41b146577307ca2c06a76101dae69dd6a43bbe",
            "261447b38b1fd812b9bf9c72bc6a248b87bc663ba72bdb8602bb178777808701a450166a9f102731b807f30531f6ce0f",
        ];
        let definitions = database_migrations();
        let old = tempfile::tempdir().unwrap();
        let current = tempfile::tempdir().unwrap();
        for (index, migration) in definitions.iter().enumerate() {
            let filename = format!("{}_{}.sql", migration.version, migration.description);
            std::fs::write(current.path().join(&filename), migration.sql).unwrap();
            if index < released_checksums.len() {
                assert_eq!(
                    format!("{:x}", Sha384::digest(migration.sql.as_bytes())),
                    released_checksums[index]
                );
                std::fs::write(old.path().join(filename), migration.sql).unwrap();
            }
        }
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::migrate::Migrator::new(old.path())
            .await
            .unwrap()
            .run(&pool)
            .await
            .unwrap();
        sqlx::raw_sql("INSERT INTO users(id,name) VALUES(1,'Migration QA'); INSERT INTO cases(id,name,description) VALUES(1,'Preserved case','Fixture'); INSERT INTO evidence(id,case_id,name,type,path,description) VALUES(1,1,'Preserved evidence','Physical Disk image','/fixture/image','Fixture'); INSERT INTO case_collaborators VALUES(1,1);")
            .execute(&pool).await.unwrap();
        let upgrade = sqlx::migrate::Migrator::new(current.path()).await.unwrap();
        upgrade.run(&pool).await.unwrap();
        upgrade.run(&pool).await.unwrap();
        let version: i64 =
            sqlx::query_scalar("SELECT max(version) FROM _sqlx_migrations WHERE success=1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(version, definitions.last().unwrap().version);
        let preserved: (String, String, String) = sqlx::query_as("SELECT u.name,c.name,e.name FROM case_collaborators cc JOIN users u ON u.id=cc.user_id JOIN cases c ON c.id=cc.case_id JOIN evidence e ON e.case_id=c.id")
            .fetch_one(&pool).await.unwrap();
        assert_eq!(
            preserved,
            (
                "Migration QA".into(),
                "Preserved case".into(),
                "Preserved evidence".into()
            )
        );
        let tags: i64 = sqlx::query_scalar("SELECT count(*) FROM investigation_tags")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(tags, 0);
    }
}
