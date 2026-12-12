use std::{path::Path, time::Duration};

use rusqlite::{Connection, TransactionBehavior};

use crate::error::AppError;

pub const MIGRATIONS: &[&str] = &[
    include_str!("../../migrations/0001_app_metadata.sql"),
    include_str!("../../migrations/0002_library.sql"),
    include_str!("../../migrations/0003_analysis.sql"),
    include_str!("../../migrations/0004_translation.sql"),
    include_str!("../../migrations/0005_reader_preferences.sql"),
    include_str!("../../migrations/0006_companion.sql"),
    include_str!("../../migrations/0007_vocabulary.sql"),
];

pub fn open(path: &Path) -> Result<Connection, AppError> {
    let mut connection = Connection::open(path)?;
    connection.busy_timeout(Duration::from_secs(5))?;
    connection.pragma_update(None, "foreign_keys", true)?;
    migrate(&mut connection, MIGRATIONS)?;
    connection.execute(
        "UPDATE chat_answers SET state='failed',error='ai_uncertain' WHERE state='running'",
        [],
    )?;
    Ok(connection)
}

pub fn version(connection: &Connection) -> rusqlite::Result<u32> {
    connection.pragma_query_value(None, "user_version", |row| row.get(0))
}

fn migrate(connection: &mut Connection, migrations: &[&str]) -> Result<(), AppError> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let found = version(&transaction)?;
    let supported = u32::try_from(migrations.len()).map_err(|_| AppError::Internal)?;
    if found > supported {
        return Err(AppError::DatabaseTooNew { found, supported });
    }

    for current in found..supported {
        transaction.execute_batch(migrations[current as usize])?;
        transaction.pragma_update(None, "user_version", current + 1)?;
    }

    transaction.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_and_reads_persistent_test_data_after_reopening() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("test.sqlite3");
        let connection = open(&path).unwrap();
        connection
            .execute(
                "INSERT INTO app_metadata (key, value) VALUES (?1, ?2)",
                ["probe", "持久化测试"],
            )
            .unwrap();
        drop(connection);

        let connection = open(&path).unwrap();
        assert_eq!(version(&connection).unwrap(), 7);
        let value: String = connection
            .query_row(
                "SELECT value FROM app_metadata WHERE key = ?1",
                ["probe"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(value, "持久化测试");
    }

    #[test]
    fn upgrades_existing_versions_and_rolls_back_a_failed_batch() {
        let mut connection = Connection::open_in_memory().unwrap();
        migrate(&mut connection, &MIGRATIONS[..1]).unwrap();

        let second = "CREATE TABLE example (id INTEGER PRIMARY KEY);";
        assert!(migrate(&mut connection, &[MIGRATIONS[0], second, "invalid sql"]).is_err());
        assert_eq!(version(&connection).unwrap(), 1);
        let table_count: i32 = connection
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE name = 'example'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(table_count, 0);

        migrate(&mut connection, &[MIGRATIONS[0], second]).unwrap();
        assert_eq!(version(&connection).unwrap(), 2);
    }

    #[test]
    fn rejects_newer_schemas_without_resetting_version() {
        let mut connection = Connection::open_in_memory().unwrap();
        connection.pragma_update(None, "user_version", 8).unwrap();
        assert!(matches!(
            migrate(&mut connection, MIGRATIONS),
            Err(AppError::DatabaseTooNew {
                found: 8,
                supported: 7
            })
        ));
        assert_eq!(version(&connection).unwrap(), 8);
    }

    #[test]
    fn vocabulary_upgrade_preserves_documents_and_favorites_outlive_documents() {
        let mut db = Connection::open_in_memory().unwrap();
        db.pragma_update(None, "foreign_keys", true).unwrap();
        migrate(&mut db, &MIGRATIONS[..6]).unwrap();
        let hash = "d".repeat(64);
        db.execute(
            "INSERT INTO documents(id,sha256,local_path,file_name,title,page_count,byte_size)
             VALUES(1,?1,?1||'.pdf','example.pdf','Example',1,512)",
            [&hash],
        )
        .unwrap();
        migrate(&mut db, MIGRATIONS).unwrap();
        let title: String = db
            .query_row("SELECT title FROM documents WHERE id=1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(title, "Example");
        db.execute(
            "INSERT INTO word_favorites(query_key,display) VALUES('run','run')",
            [],
        )
        .unwrap();
        assert!(
            db.execute(
                "INSERT INTO word_favorites(query_key,display) VALUES('run','run')",
                []
            )
            .is_err()
        );
        db.execute("DELETE FROM documents WHERE id=1", []).unwrap();
        let favorites: u32 = db
            .query_row("SELECT count(*) FROM word_favorites", [], |row| row.get(0))
            .unwrap();
        assert_eq!(favorites, 1);
    }

    #[test]
    fn installs_library_over_stage_zero_without_discarding_metadata() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("upgrade.sqlite3");
        let mut db = Connection::open(&path).unwrap();
        migrate(&mut db, &MIGRATIONS[..1]).unwrap();
        db.execute(
            "INSERT INTO app_metadata VALUES ('legacy_probe', 'kept')",
            [],
        )
        .unwrap();
        drop(db);
        let db = open(&path).unwrap();
        assert_eq!(version(&db).unwrap(), 7);
        assert_eq!(
            db.query_row(
                "SELECT value FROM app_metadata WHERE key='legacy_probe'",
                [],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            "kept"
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM documents", [], |row| row
                .get::<_, u32>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn stage_five_preserves_stage_four_documents_and_progress() {
        let mut db = Connection::open_in_memory().unwrap();
        db.pragma_update(None, "foreign_keys", true).unwrap();
        migrate(&mut db, &MIGRATIONS[..4]).unwrap();
        let hash = "a".repeat(64);
        db.execute(
            "INSERT INTO documents(id,sha256,local_path,file_name,title,page_count,byte_size)
                    VALUES(1,?1,?1||'.pdf','demo.pdf','Demo',8,512)",
            [&hash],
        )
        .unwrap();
        db.execute(
            "INSERT INTO reading_progress VALUES(1,4,42,84,1.5,'custom','single',90)",
            [],
        )
        .unwrap();
        migrate(&mut db, MIGRATIONS).unwrap();
        assert_eq!(version(&db).unwrap(), 7);
        let existing: (u32, f64, u32) = db
            .query_row(
                "SELECT page,scale,rotation FROM reading_progress WHERE document_id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(existing, (4, 1.5, 90));
        db.execute("INSERT INTO reader_preferences VALUES(1,'{}')", [])
            .unwrap();
        db.execute("DELETE FROM documents WHERE id=1", []).unwrap();
        let count: u32 = db
            .query_row("SELECT count(*) FROM reader_preferences", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn companion_migration_recovers_interrupted_attempts_and_cascades_on_document_delete() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("companion.sqlite3");
        let mut db = Connection::open(&path).unwrap();
        migrate(&mut db, &MIGRATIONS[..5]).unwrap();
        let hash = "a".repeat(64);
        db.execute(
            "INSERT INTO documents(id,sha256,local_path,file_name,title,page_count,byte_size)
             VALUES(1,?1,?1||'.pdf','lab.pdf','Lab',2,512)",
            [&hash],
        )
        .unwrap();
        db.execute("INSERT INTO reader_preferences VALUES(1,'{}')", [])
            .unwrap();
        drop(db);
        let db = open(&path).unwrap();
        assert_eq!(version(&db).unwrap(), 7);
        db.execute(
            "INSERT INTO chat_threads(id,document_id,title) VALUES(1,1,'chat')",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO chat_turns(id,thread_id,question,citations) VALUES(1,1,'question','[]')",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO chat_answers(turn_id,model,content,state,context_ms)
            VALUES(1,'first','answer','complete',0),(1,'second','partial','running',1)",
            [],
        )
        .unwrap();
        drop(db);
        let db = open(&path).unwrap();
        let count: u32 = db
            .query_row("SELECT count(*) FROM reader_preferences", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
        let states = db
            .prepare("SELECT state,content FROM chat_answers ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(
            states,
            vec![
                ("complete".into(), "answer".into()),
                ("failed".into(), "partial".into())
            ]
        );
        db.execute("DELETE FROM documents WHERE id=1", []).unwrap();
        let count: u32 = db
            .query_row("SELECT count(*) FROM chat_answers", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }
}
