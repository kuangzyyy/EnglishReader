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
    include_str!("../../migrations/0008_sentence_translation.sql"),
    include_str!("../../migrations/0009_release_preferences.sql"),
    include_str!("../../migrations/0010_simplify_ai_settings.sql"),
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

pub(super) fn migrate(connection: &mut Connection, migrations: &[&str]) -> Result<(), AppError> {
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
    fn phase_nine_keeps_stage_eight_user_rows_and_migrates_citations() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("stage-eight.sqlite3");
        let mut db = Connection::open(&path).unwrap();
        db.pragma_update(None, "foreign_keys", true).unwrap();
        migrate(&mut db, &MIGRATIONS[..8]).unwrap();
        db.execute_batch(
            r#"INSERT INTO documents(id,sha256,local_path,file_name,title,page_count,byte_size)
              VALUES(1,printf('%064d',1),printf('%064d.pdf',1),'example.pdf','Example',2,512);
             INSERT INTO reading_progress VALUES(1,2,10,20,1.5,'custom','single',90);
             INSERT INTO bookmarks(document_id,page,label) VALUES(1,2,'End');
             INSERT INTO word_favorites(query_key,display) VALUES('run','run');
             INSERT INTO ai_profiles(id,saved) VALUES('legacy','{}');
             INSERT INTO app_metadata VALUES('ai_profile','legacy');
             INSERT INTO analysis_jobs(document_id,parser_version) VALUES(1,2);
             INSERT INTO chat_threads(id,document_id,title) VALUES(1,1,'Old chat');
             INSERT INTO chat_turns(id,thread_id,question,citations)
                VALUES(1,1,'Old question','[{"text":"Old citation"}]');
             INSERT INTO chat_answers(turn_id,model,content,state,context_ms,input_tokens,output_tokens)
                VALUES(1,'legacy-model','Old answer','complete',10,100,25);
             INSERT INTO translation_jobs(id,document_id,document_hash,parser_version,prompt_version,profile_id,state,scope,estimate)
                SELECT 1,1,sha256,2,1,'legacy','complete','{}','{}' FROM documents;
             INSERT INTO translation_sources VALUES(1,'s','sentence','hash',printf('%064d',1),1);
             INSERT INTO translation_batches(id,job_id,status,inputs,outputs,est_input,est_output,count,sentences)
                VALUES(1,1,'ok',80,20,100,25,1,1);
             INSERT INTO translation_units(job_id,target,part,source,state,answer,generation)
                VALUES(1,'s',1,'{}','done','旧译文。',1);"#,
        )
        .unwrap();
        drop(db);
        let db = open(&path).unwrap();
        assert_eq!(version(&db).unwrap(), MIGRATIONS.len() as u32);
        let preserved = db
            .query_row(
                "SELECT json_array((SELECT file_name FROM documents),(SELECT page FROM reading_progress),
                  (SELECT label FROM bookmarks),(SELECT display FROM word_favorites),
                  (SELECT value FROM app_metadata WHERE key='ai_profile'),(SELECT answer FROM translation_units),
                  (SELECT inputs+outputs FROM translation_batches),(SELECT content FROM chat_answers),
                  (SELECT input_tokens+output_tokens FROM chat_answers),
                  (SELECT reference_mode FROM chat_turns),(SELECT json_extract(citations,'$[0].text') FROM chat_turns))",
                [],
                |r| r.get::<_, String>(0),
            )
            .unwrap();
        assert_eq!(
            preserved,
            r#"["example.pdf",2,"End","run","legacy","旧译文。",100,"Old answer",125,"selected","Old citation"]"#
        );
        assert_eq!(
            db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        assert!(
            !db.prepare("PRAGMA foreign_key_check")
                .unwrap()
                .exists([])
                .unwrap()
        );
    }

    #[test]
    fn pauses_budget_jobs_and_preserves_their_profile_and_cached_translation() {
        let mut db = Connection::open_in_memory().unwrap();
        db.pragma_update(None, "foreign_keys", true).unwrap();
        migrate(&mut db, &MIGRATIONS[..9]).unwrap();
        db.execute_batch(
            r#"INSERT INTO documents(id,sha256,local_path,file_name,title,page_count,byte_size)
                 VALUES(1,printf('%064d',1),printf('%064d.pdf',1),'test.pdf','Test',1,100);
               INSERT INTO analysis_jobs(document_id,parser_version) VALUES(1,2);
               INSERT INTO ai_profiles(id,saved) VALUES('legacy',
                 '{"baseUrl":"https://example.com/v1","model":"legacy-model","localHttp":false,"parallel":3,"timeoutSeconds":90,"retries":3,"contextTokens":2048,
                   "outputTokens":512,"inputPrice":1,"outputPrice":2,"chatInputTokens":1024,
                   "chatHistoryTokens":128,"chatSessionTokens":3000,"chatSessionCost":0.4}');
               INSERT INTO app_metadata VALUES('ai_profile','legacy');
               INSERT INTO translation_jobs(id,document_id,document_hash,parser_version,prompt_version,profile_id,state,scope,estimate,token_limit,cost_limit,error)
                 SELECT 1,1,sha256,2,2,'legacy','budget','{}','{}',5000,1.0,'ai_budget' FROM documents;
               INSERT INTO translation_sources VALUES(1,'s','sentence','hash',printf('%064d',1),1);
               INSERT INTO translation_units(job_id,target,part,source,state,answer,generation)
                 VALUES(1,'s',1,'{}','done','已保存的译文。',1);"#,
        )
        .unwrap();

        migrate(&mut db, MIGRATIONS).unwrap();
        let status: String = db
            .query_row(
                "SELECT json_array(translation_jobs.state,token_limit,cost_limit,error,profile_id,answer)
                 FROM translation_jobs JOIN translation_units ON job_id=translation_jobs.id",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            status,
            r#"["paused",null,null,null,"legacy","已保存的译文。"]"#
        );
        let (id, profile) = crate::translation::config::active_record(&db)
            .unwrap()
            .unwrap();
        assert_eq!(id, "legacy");
        assert_eq!(profile.model, "legacy-model");
        let saved: String = db
            .query_row("SELECT saved FROM ai_profiles WHERE id='legacy'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&saved).unwrap(),
            serde_json::json!({"baseUrl":"https://example.com/v1","model":"legacy-model","localHttp":false,"parallel":3,"timeoutSeconds":90,"retries":3})
        );
        assert!(
            !db.prepare("PRAGMA foreign_key_check")
                .unwrap()
                .exists([])
                .unwrap()
        );
    }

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
        assert_eq!(version(&connection).unwrap(), MIGRATIONS.len() as u32);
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
    fn failed_full_database_migration_preserves_the_previous_schema_and_data() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("limited.sqlite3");
        let mut db = Connection::open(&file).unwrap();
        migrate(&mut db, &MIGRATIONS[..1]).unwrap();
        db.execute("INSERT INTO app_metadata VALUES ('existing', 'saved')", [])
            .unwrap();
        let occupied: u32 = db
            .pragma_query_value(None, "page_count", |row| row.get(0))
            .unwrap();
        db.pragma_update(None, "max_page_count", occupied).unwrap();
        let migrations = [
            MIGRATIONS[0],
            "CREATE TABLE large (data BLOB); INSERT INTO large VALUES(zeroblob(131072));",
        ];

        assert!(
            matches!(migrate(&mut db, &migrations), Err(AppError::Database(error))
            if error.sqlite_error_code() == Some(rusqlite::ErrorCode::DiskFull))
        );
        assert_eq!(version(&db).unwrap(), 1);
        let value: String = db
            .query_row(
                "SELECT value FROM app_metadata WHERE key='existing'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(value, "saved");
        db.pragma_update(None, "max_page_count", occupied + 512)
            .unwrap();
        migrate(&mut db, &migrations).unwrap();
        assert_eq!(version(&db).unwrap(), 2);
    }

    #[test]
    fn rejects_newer_schemas_without_resetting_version() {
        let mut connection = Connection::open_in_memory().unwrap();
        let supported = MIGRATIONS.len() as u32;
        let future = supported + 1;
        connection
            .pragma_update(None, "user_version", future)
            .unwrap();
        assert!(matches!(
            migrate(&mut connection, MIGRATIONS),
            Err(AppError::DatabaseTooNew {
                found,
                supported: max
            }) if found == future && max == supported
        ));
        assert_eq!(version(&connection).unwrap(), future);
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
    fn upgrades_sentence_cache_without_reissuing_word_work_or_discarding_usage() {
        let mut db = Connection::open_in_memory().unwrap();
        db.pragma_update(None, "foreign_keys", true).unwrap();
        migrate(&mut db, &MIGRATIONS[..7]).unwrap();
        db.execute_batch(
            r#"INSERT INTO documents(id,sha256,local_path,file_name,title,page_count,byte_size)
                VALUES(1,printf('%064d',1),printf('%064d.pdf',1),'a.pdf','A',1,512),
                      (2,printf('%064d',2),printf('%064d.pdf',2),'b.pdf','B',1,512);
             INSERT INTO analysis_jobs(document_id,parser_version) VALUES(1,2),(2,2);
             INSERT INTO ai_profiles(id,saved) VALUES('old','{}');
             INSERT INTO app_metadata VALUES('ai_profile','old');
             INSERT INTO word_favorites(query_key,display) VALUES('run','run');
             INSERT INTO chat_threads(id,document_id,title) VALUES(1,1,'Preserved');
             INSERT INTO translation_jobs(id,document_id,document_hash,parser_version,prompt_version,profile_id,state,scope,estimate)
                SELECT id,id,sha256,2,1,'old','running','{"sentences":1,"words":1,"scanPages":[],"unreadable":0}','{}' FROM documents;
             INSERT INTO translation_sources(job_id,id,kind,source_hash,fingerprint,parts)
                SELECT id,'s','sentence','source-hash',sha256,1 FROM documents
                UNION ALL SELECT id,'w','word','word-hash',sha256,1 FROM documents;
             INSERT INTO translation_batches(id,job_id,status,inputs,outputs,est_input,est_output,count,sentences)
                VALUES(1,1,'ok',80,20,100,25,1,1),(2,1,'sent',NULL,NULL,100,25,1,0);
             INSERT INTO translation_units(job_id,target,part,source,state,answer,generation)
                VALUES(1,'s',1,'{}','done','保留原译文。',1),
                      (1,'w',1,'{}','sent',NULL,2),
                      (2,'s',1,'{}','pending',NULL,NULL),
                      (2,'w',1,'{}','failed',NULL,NULL);"#,
        ).unwrap();
        migrate(&mut db, MIGRATIONS).unwrap();
        let states = db
            .prepare("SELECT state FROM translation_jobs ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(states, ["complete", "queued"]);
        let (value, usage, uncertain, word_count, favorite, history, settings): (
            String,
            u32,
            u32,
            u32,
            u32,
            u32,
            String,
        ) = db
            .query_row(
                "SELECT (SELECT answer FROM translation_units WHERE job_id=1),
             (SELECT sum(coalesce(inputs,0)+coalesce(outputs,0)) FROM translation_batches),
             (SELECT count(*) FROM translation_batches WHERE status='uncertain'),
             (SELECT count(*) FROM translation_sources WHERE kind='word'),
             (SELECT count(*) FROM word_favorites),
             (SELECT count(*) FROM chat_threads),
             (SELECT value FROM app_metadata WHERE key='ai_profile')",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                    ))
                },
            )
            .unwrap();
        assert_eq!(value, "保留原译文。");
        assert_eq!(
            (usage, uncertain, word_count, favorite, history),
            (100, 1, 0, 1, 1)
        );
        assert_eq!(settings, "old");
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
        assert_eq!(version(&db).unwrap(), MIGRATIONS.len() as u32);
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
        assert_eq!(version(&db).unwrap(), MIGRATIONS.len() as u32);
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
        assert_eq!(version(&db).unwrap(), MIGRATIONS.len() as u32);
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
