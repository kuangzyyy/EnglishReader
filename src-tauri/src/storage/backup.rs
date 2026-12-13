use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::Path,
    time::Duration,
};

use rusqlite::{Connection, OpenFlags, backup::Backup};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

use super::{Storage, database};
use crate::error::{AppError, CommandError};

const MAGIC: &[u8] = b"EnglishReader Backup 1\n";
const MAX_MANIFEST: usize = 32 * 1024 * 1024;
const INVALID: AppError = AppError::Ai("backup_invalid");

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Part {
    sha256: String,
    bytes: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    schema: u32,
    database: Part,
    documents: Vec<Part>,
}

#[derive(Clone, Serialize)]
struct Progress {
    completed: usize,
    total: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    Export,
    Restore,
}

#[tauri::command]
pub async fn library_backup(
    app: AppHandle,
    window: WebviewWindow,
    operation: Operation,
    confirmed: bool,
) -> Result<bool, CommandError> {
    if window.label() != "main" || matches!(operation, Operation::Restore) && !confirmed {
        return Err(AppError::Ai("backup_confirm").into());
    }
    tauri::async_runtime::spawn_blocking(move || -> Result<bool, AppError> {
        let picker = app
            .dialog()
            .file()
            .add_filter("EnglishReader 备份", &["erbackup"]);
        let path = match operation {
            Operation::Export => picker
                .set_file_name("EnglishReader.erbackup")
                .blocking_save_file(),
            Operation::Restore => picker.blocking_pick_file(),
        };
        let Some(path) = path.and_then(|p| p.into_path().ok()) else {
            return Ok(false);
        };
        let storage = app.state::<Storage>();
        let progress = |completed, total| {
            let _ = window.emit("backup-progress", Progress { completed, total });
        };
        match operation {
            Operation::Export => export(&storage, &path, progress)?,
            Operation::Restore => restore(&storage, &path, progress)?,
        }
        Ok(true)
    })
    .await
    .map_err(|_| AppError::Internal)?
    .map_err(Into::into)
}

fn copy_checked(
    input: &mut impl Read,
    output: &mut impl Write,
    part: &Part,
) -> Result<(), AppError> {
    let mut hash = Sha256::new();
    let mut remaining = part.bytes;
    let mut buffer = [0u8; 65_536];
    while remaining != 0 {
        let count = buffer.len().min(remaining.try_into().unwrap_or(usize::MAX));
        input.read_exact(&mut buffer[..count]).map_err(|error| {
            if error.kind() == io::ErrorKind::UnexpectedEof {
                INVALID
            } else {
                error.into()
            }
        })?;
        hash.update(&buffer[..count]);
        output.write_all(&buffer[..count])?;
        remaining -= count as u64;
    }
    if digest(hash) != part.sha256 {
        return Err(INVALID);
    }
    Ok(())
}

fn digest(hash: Sha256) -> String {
    hash.finalize()
        .into_iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn parts(db: &Connection) -> Result<Vec<Part>, AppError> {
    let mut query =
        db.prepare("SELECT sha256,byte_size,local_path FROM documents ORDER BY sha256")?;
    let mut parts = Vec::new();
    for row in query.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, String>(2)?,
        ))
    })? {
        let (sha256, bytes, name) = row?;
        if !valid_hash(&sha256) || name != format!("{sha256}.pdf") || bytes <= 0 {
            return Err(INVALID);
        }
        parts.push(Part {
            sha256,
            bytes: bytes as u64,
        });
    }
    Ok(parts)
}

fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn backup_db(from: &Connection, to: &mut Connection) -> Result<(), AppError> {
    Backup::new(from, to)?.run_to_completion(256, Duration::from_millis(5), None)?;
    Ok(())
}

fn integrity(conn: &Connection) -> Result<(), AppError> {
    if conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? != "ok"
        || conn.prepare("PRAGMA foreign_key_check")?.exists([])?
    {
        return Err(INVALID);
    }
    Ok(())
}

fn export(storage: &Storage, path: &Path, progress: impl Fn(usize, usize)) -> Result<(), AppError> {
    let parent = path.parent().ok_or(INVALID)?.canonicalize()?;
    if parent.starts_with(storage.paths.root.canonicalize()?) {
        return Err(INVALID);
    }
    storage.with_connection(|db| {
        let snapshot = NamedTempFile::new_in(&storage.paths.root)?;
        let mut snap = Connection::open(snapshot.path())?;
        backup_db(db, &mut snap)?;
        snap.execute_batch(
            "UPDATE translation_batches SET status='uncertain',error='ai_uncertain',finished_at=unixepoch() WHERE status='sent';
             UPDATE translation_units SET state=CASE WHEN (SELECT state FROM translation_jobs WHERE id=job_id)='cancelled' THEN 'cancelled' ELSE 'pending' END,generation=NULL WHERE state='sent';
             UPDATE translation_jobs SET state='paused' WHERE state IN ('queued','running','retry');
             UPDATE chat_answers SET state='failed',error='ai_uncertain' WHERE state='running';
             DELETE FROM thumbnails;
             VACUUM;",
        )?;
        integrity(&snap)?;
        let documents = parts(&snap)?;
        let schema = database::version(&snap)?;
        drop(snap);
        let mut input = File::open(snapshot.path())?;
        let mut hash = Sha256::new();
        let bytes = input.metadata()?.len();
        let mut buffer = [0u8; 65_536];
        loop {
            let count = input.read(&mut buffer)?;
            if count == 0 { break; }
            hash.update(&buffer[..count]);
        }
        let manifest = Manifest { schema, database: Part { sha256: digest(hash), bytes }, documents };
        let metadata = serde_json::to_vec(&manifest).map_err(|_| INVALID)?;
        if metadata.len() > MAX_MANIFEST { return Err(INVALID); }
        let mut result = NamedTempFile::new_in(parent)?;
        result.write_all(MAGIC)?;
        result.write_all(&(metadata.len() as u32).to_le_bytes())?;
        result.write_all(&metadata)?;
        copy_checked(&mut File::open(snapshot.path())?, &mut result, &manifest.database)?;
        for (index, part) in manifest.documents.iter().enumerate() {
            progress(index, manifest.documents.len());
            let file = storage.paths.documents.join(format!("{}.pdf", part.sha256));
            if !fs::symlink_metadata(&file)?.is_file() || fs::metadata(&file)?.len() != part.bytes { return Err(INVALID); }
            copy_checked(&mut File::open(file)?, &mut result, part)?;
        }
        result.as_file().sync_all()?;
        result.persist(path).map_err(|error| error.error)?;
        progress(manifest.documents.len(), manifest.documents.len());
        Ok(())
    })
}

fn schema(db: &Connection) -> Result<Vec<(String, String, String)>, AppError> {
    let mut q =
        db.prepare("SELECT type,name,coalesce(sql,'') FROM sqlite_schema ORDER BY type,name")?;
    Ok(q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

fn restore(
    storage: &Storage,
    path: &Path,
    progress: impl Fn(usize, usize),
) -> Result<(), AppError> {
    let mut source = File::open(path)?;
    let mut header = vec![0; MAGIC.len()];
    source.read_exact(&mut header).map_err(|_| INVALID)?;
    let mut length = [0u8; 4];
    source.read_exact(&mut length).map_err(|_| INVALID)?;
    let length = u32::from_le_bytes(length) as usize;
    if header != MAGIC || length > MAX_MANIFEST {
        return Err(INVALID);
    }
    let mut metadata = vec![0; length];
    source.read_exact(&mut metadata).map_err(|_| INVALID)?;
    let manifest: Manifest = serde_json::from_slice(&metadata).map_err(|_| INVALID)?;
    let schema_version = manifest.schema as usize;
    if !(9..=database::MIGRATIONS.len()).contains(&schema_version) {
        return Err(AppError::Ai("backup_version"));
    }
    let expected = std::iter::once(&manifest.database)
        .chain(&manifest.documents)
        .try_fold((MAGIC.len() + 4 + length) as u64, |size, part| {
            if !valid_hash(&part.sha256) || part.bytes == 0 {
                return Err(INVALID);
            }
            size.checked_add(part.bytes).ok_or(INVALID)
        })?;
    if expected != source.metadata()?.len() {
        return Err(INVALID);
    }
    storage.with_connection(|db| {
        let busy: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM translation_jobs WHERE state IN ('queued','running','retry'))
              OR EXISTS(SELECT 1 FROM translation_batches WHERE status='sent')
              OR EXISTS(SELECT 1 FROM chat_answers WHERE state='running')
              OR EXISTS(SELECT 1 FROM analysis_jobs j JOIN documents d ON d.id=j.document_id
                WHERE j.parser_version=?1 AND j.error IS NULL AND j.indexed<d.page_count)",
            [super::analysis::VERSION], |r| r.get(0),
        )?;
        if busy { return Err(AppError::Ai("backup_busy")); }
        let temporary = tempfile::tempdir_in(&storage.paths.root)?;
        let database = temporary.path().join("database");
        copy_checked(&mut source, &mut File::create(&database)?, &manifest.database)?;
        let mut incoming = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        incoming.pragma_update(None, "trusted_schema", false)?;
        incoming.pragma_update(None, "foreign_keys", true)?;
        let mut reference = Connection::open_in_memory()?;
        database::migrate(&mut reference, &database::MIGRATIONS[..schema_version])?;
        if database::version(&incoming)? != manifest.schema || schema(&reference)? != schema(&incoming)? { return Err(INVALID); }
        integrity(&incoming)?;
        database::migrate(&mut incoming, database::MIGRATIONS)?;
        integrity(&incoming)?;
        let rows = parts(&incoming)?;
        if !rows.iter().map(|p| (&p.sha256,p.bytes)).eq(manifest.documents.iter().map(|p| (&p.sha256,p.bytes))) { return Err(INVALID); }
        let mut added = Vec::new();
        let install = (|| {
            for (index, part) in rows.iter().enumerate() {
                progress(index, rows.len());
                let target = storage.paths.documents.join(format!("{}.pdf", part.sha256));
                let mut staged = NamedTempFile::new_in(&storage.paths.documents)?;
                copy_checked(&mut source, &mut staged, part)?;
                match fs::symlink_metadata(&target) {
                    Ok(meta) if meta.is_file() && meta.len() == part.bytes => {
                        copy_checked(&mut File::open(&target)?, &mut io::sink(), part)?;
                    }
                    Ok(_) => return Err(INVALID),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        staged.as_file().sync_all()?;
                        staged.persist_noclobber(&target).map_err(|error| error.error)?;
                        added.push(target);
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            backup_db(&incoming, db)?;
            Ok(())
        })();
        if install.is_err() {
            for path in added { super::library::remove_managed(&path); }
        }
        install?;
        super::library::reconcile_files(&storage.paths, db);
        progress(rows.len(), rows.len());
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::AppPaths;
    use rusqlite::params;

    #[test]
    fn restores_a_release_backup_and_migrates_its_settings_before_installing() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("release.sqlite3");
        let mut old = Connection::open(&source).unwrap();
        database::migrate(&mut old, &database::MIGRATIONS[..9]).unwrap();
        old.execute_batch(r#"
            INSERT INTO ai_profiles(id,saved) VALUES('legacy','{"model":"existing","contextTokens":4096}');
            INSERT INTO app_metadata VALUES('ai_profile','legacy');
            INSERT INTO word_favorites(query_key,display) VALUES('keep','keep');
        "#).unwrap();
        drop(old);
        let bytes = fs::read(source).unwrap();
        let mut hash = Sha256::new();
        hash.update(&bytes);
        let manifest = Manifest {
            schema: 9,
            database: Part {
                sha256: digest(hash),
                bytes: bytes.len() as u64,
            },
            documents: Vec::new(),
        };
        let manifest = serde_json::to_vec(&manifest).unwrap();
        let archive = root.path().join("release.erbackup");
        let mut output = File::create(&archive).unwrap();
        output.write_all(MAGIC).unwrap();
        output
            .write_all(&(manifest.len() as u32).to_le_bytes())
            .unwrap();
        output.write_all(&manifest).unwrap();
        output.write_all(&bytes).unwrap();
        drop(output);

        let storage = Storage::new(AppPaths::new(root.path().join("data")));
        restore(&storage, &archive, |_, _| {}).unwrap();
        storage
            .with_connection(|db| {
                assert_eq!(database::version(db)?, database::MIGRATIONS.len() as u32);
                assert_eq!(
                    db.query_row("SELECT saved FROM ai_profiles WHERE id='legacy'", [], |r| r
                        .get::<_, String>(0))?,
                    r#"{"model":"existing"}"#
                );
                assert_eq!(
                    db.query_row("SELECT display FROM word_favorites", [], |r| r
                        .get::<_, String>(0))?,
                    "keep"
                );
                integrity(db)
            })
            .unwrap();
    }

    #[test]
    fn restore_checks_payload_then_recovers_book_and_settings() {
        let root = tempfile::tempdir().unwrap();
        let paths = AppPaths::new(root.path().join("data"));
        let storage = Storage::new(paths);
        let file = b"%PDF-1.7\nbackup test";
        let mut hash = Sha256::new();
        hash.update(file);
        let hash = digest(hash);
        let filename = format!("{hash}.pdf");
        storage.with_connection(|db| {
            fs::write(storage.paths.documents.join(&filename), file)?;
            db.execute(
                "INSERT INTO documents(sha256,local_path,file_name,title,page_count,byte_size) VALUES(?1,?2,'fixture.pdf','fixture',1,?3)",
                params![hash,filename,file.len() as i64],
            )?;
            db.execute("INSERT INTO app_metadata VALUES('ui_theme','\"dark\"')", [])?;
            db.execute("INSERT INTO word_favorites(query_key,display) VALUES('arrow','arrow')", [])?;
            db.execute("INSERT INTO thumbnails VALUES(1,1,X'1234')", [])?;
            Ok(())
        }).unwrap();
        let archive = root.path().join("saved.erbackup");
        export(&storage, &archive, |_, _| {}).unwrap();
        storage
            .with_connection(|db| {
                db.execute("DELETE FROM documents", [])?;
                db.execute("DELETE FROM word_favorites", [])?;
                db.execute(
                    "UPDATE app_metadata SET value='\"light\"' WHERE key='ui_theme'",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        fs::remove_file(storage.paths.documents.join(&filename)).unwrap();
        let mut corrupted = fs::read(&archive).unwrap();
        let last = corrupted.last_mut().unwrap();
        *last ^= 0xff;
        let damaged = root.path().join("damaged.erbackup");
        fs::write(&damaged, corrupted).unwrap();
        assert!(restore(&storage, &damaged, |_, _| {}).is_err());
        storage
            .with_connection(|db| {
                assert_eq!(
                    db.query_row("SELECT count(*) FROM documents", [], |r| r.get::<_, u32>(0))?,
                    0
                );
                assert_eq!(
                    db.query_row(
                        "SELECT value FROM app_metadata WHERE key='ui_theme'",
                        [],
                        |r| r.get::<_, String>(0)
                    )?,
                    "\"light\""
                );
                Ok(())
            })
            .unwrap();
        restore(&storage, &archive, |_, _| {}).unwrap();
        assert_eq!(
            fs::read(storage.paths.documents.join(filename)).unwrap(),
            file
        );
        storage
            .with_connection(|db| {
                integrity(db)?;
                assert!(!db.prepare("SELECT 1 FROM thumbnails")?.exists([])?);
                assert_eq!(
                    db.query_row(
                        "SELECT value FROM app_metadata WHERE key='ui_theme'",
                        [],
                        |r| r.get::<_, String>(0)
                    )?,
                    "\"dark\""
                );
                assert_eq!(
                    db.query_row("SELECT display FROM word_favorites", [], |r| r
                        .get::<_, String>(0))?,
                    "arrow"
                );
                Ok(())
            })
            .unwrap();
    }
}
