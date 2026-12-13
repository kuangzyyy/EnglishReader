use std::{collections::BTreeMap, fs, io::Write};

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, WebviewWindow};
use tempfile::NamedTempFile;

use crate::{
    error::{AppError, CommandError},
    storage::{Storage, analysis::VERSION},
    translation::{
        client::PROMPT_VERSION,
        config::Profile,
        plan::{self, Estimate},
    },
};

const PDF: &str = "The Arrow and the Song.pdf";
const TITLE: &str = "The Arrow and the Song";
const AUTHOR: &str = "Henry Wadsworth Longfellow";
const HASH: &str = "a3d2b0d197173a70b8cba5962f5edc231f43ea3765f08e96ae2ab7b0d09cc67b";
const PROFILE: &str = "local-demo-zh";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    id: Option<i64>,
    ready: bool,
}

pub fn seed(
    storage: &Storage,
    resources: &std::path::Path,
    replay: bool,
) -> Result<Status, AppError> {
    storage.with_connection(|db| {
        let existing: Option<i64> = db.query_row("SELECT id FROM documents WHERE sha256=?1", [HASH], |r| r.get(0)).optional()?;
        let visited: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM app_metadata WHERE key='demo_installed')", [], |r| r.get(0))?;
        let id = if let Some(id) = existing { id } else {
            if visited && !replay {
                return Ok(Status { id: None, ready: false });
            }
            let source_path = resources.join(PDF);
            if !source_path.is_file() {
                return Err(AppError::Ai("demo_missing"));
            }
            let bytes = fs::read(source_path)?;
            let hash: String = Sha256::digest(&bytes).into_iter().map(|b| format!("{b:02x}")).collect();
            if hash != HASH { return Err(AppError::Ai("demo_invalid")); }
            let name = format!("{HASH}.pdf");
            let blob = storage.paths.documents.join(&name);
            if !blob.exists() {
                let mut staged = NamedTempFile::new_in(&storage.paths.documents)?;
                staged.write_all(&bytes)?;
                staged.as_file().sync_all()?;
                staged.persist_noclobber(blob).map_err(|error| error.error)?;
            }
            db.execute(
                "INSERT INTO documents(sha256,local_path,file_name,title,original_title,author,page_count,byte_size)
                 VALUES(?1,?2,?3,?4,?4,?5,1,?6)",
                params![HASH,name,PDF,TITLE,AUTHOR,bytes.len() as i64],
            )?;
            db.last_insert_rowid()
        };
        db.execute("INSERT OR IGNORE INTO app_metadata VALUES ('demo_installed','yes')", [])?;
        let ready = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM translation_jobs WHERE document_id=?1 AND parser_version=?2 AND state='complete')",
            params![id,VERSION], |r| r.get(0),
        )?;
        if ready { return Ok(Status { id: Some(id), ready }); }
        let indexed: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM analysis_jobs WHERE document_id=?1 AND parser_version=?2 AND indexed=1 AND error IS NULL)",
            params![id,VERSION], |r| r.get(0),
        )?;
        if !indexed { return Ok(Status { id: Some(id), ready: false }); }
        seed_translation(db, id, resources)?;
        Ok(Status { id: Some(id), ready: true })
    })
}

fn seed_translation(
    db: &mut Connection,
    id: i64,
    resources: &std::path::Path,
) -> Result<(), AppError> {
    let translations: BTreeMap<String, String> =
        serde_json::from_slice(&fs::read(resources.join("translation.json"))?)
            .map_err(|_| AppError::Ai("demo_invalid"))?;
    let tx = db.transaction()?;
    let plan = plan::load(&tx, id)?;
    if plan.targets.len() != translations.len()
        || plan.targets.iter().any(|t| {
            t.parts.len() != 1
                || translations
                    .get(&t.parts[0].text)
                    .is_none_or(|v| v.trim().is_empty())
        })
    {
        return Err(AppError::Ai("demo_invalid"));
    }
    let profile = Profile {
        model: "随软件提供的演示译文".to_owned(),
        ..Profile::default()
    };
    let json = |result: Result<String, serde_json::Error>| {
        result.map_err(|_| AppError::Ai("demo_invalid"))
    };
    tx.execute(
        "INSERT OR IGNORE INTO ai_profiles(id,saved) VALUES(?1,?2)",
        params![PROFILE, json(serde_json::to_string(&profile))?],
    )?;
    tx.execute(
        "INSERT INTO translation_jobs(document_id,document_hash,parser_version,prompt_version,profile_id,state,scope,estimate,finished_at)
         VALUES(?1,?2,?3,?4,?5,'complete',?6,?7,unixepoch())",
        params![id,HASH,VERSION,PROMPT_VERSION,PROFILE,json(serde_json::to_string(&plan.scope))?,json(serde_json::to_string(&Estimate::default()))?],
    )?;
    let job = tx.last_insert_rowid();
    for target in &plan.targets {
        let material = &target.parts[0];
        tx.execute(
            "INSERT INTO translation_sources VALUES(?1,?2,'sentence',?3,?4,1)",
            params![job, target.key, target.hash, HASH],
        )?;
        tx.execute("INSERT INTO translation_units(job_id,target,part,source,state,answer) VALUES(?1,?2,1000000,?3,'done',?4)",
            params![job,target.key,json(serde_json::to_string(material))?,translations[&material.text]])?;
    }
    tx.commit()?;
    Ok(())
}

#[tauri::command]
pub async fn demo_document(
    app: AppHandle,
    window: WebviewWindow,
    replay: bool,
) -> Result<Status, CommandError> {
    if window.label() != "main" {
        return Err(AppError::Ai("demo_invalid").into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let path = app
            .path()
            .resource_dir()
            .map_err(|_| AppError::Ai("demo_missing"))?
            .join("offline/demo");
        seed(&app.state::<Storage>(), &path, replay)
    })
    .await
    .map_err(|_| AppError::Internal)?
    .map_err(Into::into)
}
