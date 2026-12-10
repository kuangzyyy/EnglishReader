use std::{path::Path, time::Duration};

use rusqlite::{Connection, TransactionBehavior};

use crate::error::AppError;

const MIGRATIONS: &[&str] = &[include_str!("../../migrations/0001_app_metadata.sql")];

pub fn open(path: &Path) -> Result<Connection, AppError> {
    let mut connection = Connection::open(path)?;
    connection.busy_timeout(Duration::from_secs(5))?;
    connection.pragma_update(None, "foreign_keys", true)?;
    migrate(&mut connection, MIGRATIONS)?;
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
        assert_eq!(version(&connection).unwrap(), 1);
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
        migrate(&mut connection, MIGRATIONS).unwrap();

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
        connection.pragma_update(None, "user_version", 2).unwrap();
        assert!(matches!(
            migrate(&mut connection, MIGRATIONS),
            Err(AppError::DatabaseTooNew {
                found: 2,
                supported: 1
            })
        ));
        assert_eq!(version(&connection).unwrap(), 2);
    }
}
