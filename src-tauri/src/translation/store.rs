use std::time::{SystemTime, UNIX_EPOCH};

use crate::{error::AppError, storage::analysis::VERSION};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    client::{Completion, Failure, PROMPT, PROMPT_VERSION, REPAIR, SINGLE},
    config::{self, Profile},
    fidelity, literal,
    plan::{self, Material, Scope},
};

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn json_read<T: serde::de::DeserializeOwned>(value: String) -> Result<T, AppError> {
    serde_json::from_str(&value).map_err(|_| AppError::Ai("ai_index"))
}
fn json_save<T: Serialize>(value: &T) -> Result<String, AppError> {
    serde_json::to_string(value).map_err(|_| AppError::Ai("ai_index"))
}

pub fn prepare(db: &Connection, doc: i64) -> Result<Value, AppError> {
    let (id, profile) = config::active_record(db)?.ok_or(AppError::Ai("ai_config"))?;
    let data = plan::load(db, doc)?;
    Ok(json!({"scope":data.scope,"baseUrl":profile.base_url,"model":profile.model,"profileId":id}))
}

fn pending_plan(db: &Connection, document: i64) -> Result<plan::Plan, AppError> {
    let mut data = plan::load(db, document)?;
    if !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM translation_jobs WHERE document_id=?1 AND document_hash=?2 AND parser_version=?3)",
        params![document,data.fingerprint,VERSION], |row| row.get::<_,bool>(0),
    )? {
        return Ok(data);
    }
    for target in &mut data.targets {
        if let Some(previous) = cached_with_hash(db, document, &target.key, &target.hash, true)? {
            target.preserved = Some(previous);
        }
    }
    Ok(data)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Start {
    pub document: i64,
    pub profile_id: String,
    pub confirmed: bool,
    pub replace: bool,
}

pub fn start(db: &mut Connection, request: Start) -> Result<i64, AppError> {
    if !request.confirmed {
        return Err(AppError::Ai("ai_consent"));
    }
    let tx = db.transaction()?;
    let (profile_id, profile) = config::active_record(&tx)?.ok_or(AppError::Ai("ai_config"))?;
    if request.profile_id != profile_id {
        return Err(AppError::Ai("ai_consent"));
    }
    let secret = super::credentials::read(&profile.credential_target()?)?;
    if secret.is_none() && !config::loopback(&profile.endpoint()?) {
        return Err(AppError::Ai("ai_auth"));
    }
    let existing = tx.query_row(
        "SELECT id,state FROM translation_jobs WHERE document_id=?1 AND parser_version=?2 ORDER BY id DESC LIMIT 1",
        params![request.document,VERSION], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?)),
    ).optional()?;
    if let Some((id, state)) = existing
        && (!request.replace
            || matches!(
                state.as_str(),
                "queued" | "running" | "paused" | "retry" | "complete"
            ))
    {
        return Ok(id);
    }
    let data = pending_plan(&tx, request.document)?;
    tx.execute("INSERT INTO translation_jobs(document_id,document_hash,parser_version,prompt_version,profile_id,state,scope,estimate)
        VALUES(?1,?2,?3,?4,?5,'queued',?6,'{}')", params![
        request.document,data.fingerprint,VERSION,PROMPT_VERSION,profile_id,json_save(&data.scope)?])?;
    let job = tx.last_insert_rowid();
    {
        let mut source = tx.prepare("INSERT INTO translation_sources VALUES(?1,?2,?3,?4,?5,?6)")?;
        let mut unit = tx.prepare(
            "INSERT INTO translation_units(job_id,target,part,source,state,answer,generated_at)
             VALUES(?1,?2,?3,?4,CASE WHEN ?5 IS NULL THEN 'pending' ELSE 'done' END,?5,
                    CASE WHEN ?5 IS NOT NULL THEN unixepoch() END)",
        )?;
        for target in data.targets {
            // Complete sentences are consolidated by pending_plan. If one was
            // split after truncation, carry its verified pieces and boundaries.
            let recovered = if target.preserved.is_none() {
                incomplete_parts(
                    &tx,
                    request.document,
                    &target.key,
                    &target.hash,
                    &data.fingerprint,
                )?
            } else {
                Vec::new()
            };
            source.execute(params![
                job,
                target.key,
                "sentence",
                target.hash,
                data.fingerprint,
                if recovered.is_empty() {
                    target.parts.len()
                } else {
                    recovered.len()
                } as i64
            ])?;
            if !recovered.is_empty() {
                for (part, material, answer) in recovered {
                    unit.execute(params![job, target.key, part, material, answer])?;
                }
                continue;
            }
            for (part, material) in target.parts.iter().enumerate() {
                unit.execute(params![
                    job,
                    target.key,
                    (part as i64 + 1) * 1_000_000,
                    json_save(material)?,
                    target.preserved
                ])?;
            }
        }
    }
    refresh(&tx, job)?;
    tx.commit()?;
    Ok(job)
}

type SavedPart = (i64, String, Option<String>);

fn incomplete_parts(
    db: &Connection,
    document: i64,
    target: &str,
    hash: &str,
    fingerprint: &str,
) -> Result<Vec<SavedPart>, AppError> {
    let previous = db.query_row(
        "SELECT s.job_id,s.parts FROM translation_sources s JOIN translation_jobs j ON j.id=s.job_id
         WHERE j.document_id=?1 AND j.parser_version=?2 AND j.document_hash=?3
           AND s.id=?4 AND s.source_hash=?5 AND s.fingerprint=?3 AND s.parts>1
           AND EXISTS(SELECT 1 FROM translation_units u WHERE u.job_id=s.job_id AND u.target=s.id
             AND u.state='done' AND length(trim(u.answer))>0)
         ORDER BY s.job_id DESC LIMIT 1",
        params![document,VERSION,fingerprint,target,hash], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,u32>(1)?)),
    ).optional()?;
    let Some((job, expected)) = previous else {
        return Ok(Vec::new());
    };
    let mut query = db.prepare_cached(
        "SELECT part,source,CASE WHEN state='done' AND length(trim(answer))>0 THEN answer END
         FROM translation_units WHERE job_id=?1 AND target=?2 ORDER BY part",
    )?;
    let parts = query
        .query_map(params![job, target], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(if parts.len() == expected as usize {
        parts
    } else {
        Vec::new()
    })
}

pub fn recover(db: &mut Connection) -> Result<(), AppError> {
    let tx = db.transaction()?;
    tx.execute("UPDATE translation_batches SET status='uncertain',error='ai_uncertain',finished_at=unixepoch() WHERE status='sent'", [])?;
    tx.execute("UPDATE translation_units SET state=CASE WHEN (SELECT state FROM translation_jobs WHERE id=job_id)='cancelled' THEN 'cancelled' ELSE 'pending' END,generation=NULL WHERE state='sent'", [])?;
    tx.execute(
        "UPDATE translation_jobs SET state='queued',error='ai_uncertain' WHERE state='running'",
        [],
    )?;
    tx.commit()?;
    Ok(())
}

#[derive(Clone)]
struct Unit {
    id: i64,
    key: String,
    part: i64,
    attempt: u32,
    material: Material,
}

pub struct Batch {
    pub id: i64,
    job: i64,
    pub tag: String,
    pub profile: Profile,
    pub content: String,
    pub system: String,
    pub plain: bool,
    units: Vec<Unit>,
}

fn refresh(db: &Connection, job: i64) -> Result<(), AppError> {
    db.execute(
        "UPDATE translation_jobs AS j SET state=CASE
        WHEN EXISTS(SELECT 1 FROM translation_units u WHERE u.job_id=j.id AND state='sent') THEN 'running'
        WHEN EXISTS(SELECT 1 FROM translation_units u WHERE u.job_id=j.id AND state='pending' AND retry_at<=unixepoch()) THEN 'queued'
        WHEN EXISTS(SELECT 1 FROM translation_units u WHERE u.job_id=j.id AND state='pending') THEN 'retry'
        WHEN EXISTS(SELECT 1 FROM translation_units u WHERE u.job_id=j.id AND state='failed') THEN 'failed'
        WHEN json_extract(scope,'$.sentences')<>(SELECT count(*) FROM translation_sources s WHERE s.job_id=j.id)
          OR EXISTS(SELECT 1 FROM translation_sources s WHERE s.job_id=j.id AND s.parts<>
            (SELECT count(*) FROM translation_units u WHERE u.job_id=j.id AND u.target=s.id
              AND u.state='done' AND length(trim(u.answer))>0)) THEN 'failed'
        WHEN json_array_length(scope,'$.scanPages')>0 OR json_extract(scope,'$.unreadable')>0 THEN 'partial'
        ELSE 'complete' END WHERE id=?1 AND state IN('running','queued','retry')", [job],
    )?;
    db.execute("UPDATE translation_jobs SET finished_at=unixepoch(),error=CASE WHEN state IN ('complete','partial') THEN NULL ELSE error END
        WHERE id=?1 AND state IN ('complete','partial','failed') AND finished_at IS NULL", [job])?;
    Ok(())
}

pub fn claim(db: &mut Connection) -> Result<Option<Batch>, AppError> {
    let cap = config::active(db)?.map_or(3, |p| p.parallel);
    let tx = db.transaction()?;
    if tx.query_row(
        "SELECT count(*) FROM translation_batches WHERE status='sent'",
        [],
        |r| r.get::<_, u32>(0),
    )? >= cap
    {
        return Ok(None);
    }
    let selected = tx.query_row(
        "SELECT j.id,d.title,p.saved FROM translation_jobs j
        JOIN documents d ON d.id=j.document_id AND d.sha256=j.document_hash JOIN ai_profiles p ON p.id=j.profile_id
        WHERE j.parser_version=?1 AND j.prompt_version=?2 AND j.state IN ('queued','running','retry')
        AND EXISTS(SELECT 1 FROM translation_units u WHERE u.job_id=j.id AND u.state='pending' AND retry_at<=unixepoch())
        AND NOT EXISTS(SELECT 1 FROM translation_batches b JOIN translation_jobs old ON old.id=b.job_id
          WHERE old.document_id=j.document_id AND old.id<>j.id AND b.status='sent')
        AND (SELECT count(*) FROM translation_batches b WHERE b.job_id=j.id AND b.status='sent')<json_extract(p.saved,'$.parallel')
        ORDER BY coalesce((SELECT max(b.id) FROM translation_batches b WHERE b.job_id=j.id),0),j.id LIMIT 1",
        params![VERSION,PROMPT_VERSION], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,
            r.get::<_,String>(2)?)),
    ).optional()?;
    let Some((job, title, raw_profile)) = selected else {
        return Ok(None);
    };
    let profile: Profile = json_read(raw_profile)?;
    let mut units: Vec<Unit> = Vec::new();
    let mut correction = false;
    let mut local = Vec::new();
    let id: i64 = tx.query_row(
        "SELECT max(coalesce(max(id),0),coalesce(
           (SELECT seq FROM sqlite_sequence WHERE name='translation_batches'),0))+1
         FROM translation_batches",
        [],
        |r| r.get(0),
    )?;
    let tag = format!("b{id}");
    {
        let mut q = tx.prepare("SELECT u.id,u.target,u.part,u.attempt,u.source,target.parts FROM translation_units u
            JOIN translation_sources target ON target.job_id=u.job_id AND target.id=u.target
            JOIN analysis_sentences s ON s.id=u.target JOIN analysis_paragraphs p ON p.id=s.paragraph_id
            WHERE u.job_id=?1 AND u.state='pending' AND u.retry_at<=unixepoch()
            ORDER BY p.ordinal,s.ordinal,u.part LIMIT ?2")?;
        for row in q.query_map(params![job, plan::MAX_TARGETS as i64], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, u32>(5)?,
            ))
        })? {
            let (id, key, part, attempt, material, parts) = row?;
            let unit = Unit {
                id,
                key,
                part,
                attempt,
                material: json_read(material)?,
            };
            if parts == 1
                && (literal::preserve(&unit.material.text, &unit.material.section)
                    || (unit.attempt > 0 && known_abbreviations(&tx, job, &unit.material.text)?))
            {
                local.push((unit.id, unit.material.text));
                continue;
            }
            let retry = units
                .first()
                .map_or(unit.attempt, |first| first.attempt.max(unit.attempt));
            let limit = if retry >= 2 {
                1
            } else {
                plan::MAX_TARGETS / 4_usize.pow(retry)
            };
            if units.len() >= limit {
                break;
            }
            units.push(unit);
            if plan::payload(&tag, &title, &rows(&units)).len() > plan::MAX_REQUEST_TEXT_BYTES {
                let unit = units.pop().ok_or(AppError::Internal)?;
                if units.is_empty() && !split_unit(&tx, job, &unit)? {
                    tx.execute(
                        "UPDATE translation_units SET state='failed' WHERE id=?1",
                        [unit.id],
                    )?;
                    tx.execute(
                        "UPDATE translation_jobs SET state='failed',error='ai_context' WHERE id=?1",
                        [job],
                    )?;
                }
                break;
            }
            correction = retry > 0;
        }
    }
    if !local.is_empty() {
        for (id, text) in &local {
            tx.execute(
                "UPDATE translation_units SET answer=?2,state='done',generated_at=unixepoch() WHERE id=?1",
                params![id,text],
            )?;
        }
        tx.execute("UPDATE translation_jobs SET scope=json_set(scope,'$.preservedData',coalesce(json_extract(scope,'$.preservedData'),0)+?2) WHERE id=?1", params![job,local.len() as i64])?;
        refresh(&tx, job)?;
    }
    if units.is_empty() {
        tx.commit()?;
        return Ok(None);
    }
    let plain = units.len() == 1 && units[0].attempt >= 2;
    let system = if plain {
        SINGLE.to_owned()
    } else if correction {
        format!("{PROMPT}{REPAIR}")
    } else {
        PROMPT.to_owned()
    };
    let first = &units[0];
    let mut content = if plain {
        plan::single_payload(&title, &first.material, None)
    } else {
        plan::payload(&tag, &title, &rows(&units))
    };
    if let Some((source, translated)) = terminology_anchor(&tx, job, first)? {
        let candidate = if plain {
            plan::single_payload(&title, &first.material, Some((&source, &translated)))
        } else {
            let mut with_anchor: Value = json_read(content.clone())?;
            with_anchor["reference"] = json!([source, translated]);
            json_save(&with_anchor)?
        };
        if candidate.len() <= plan::MAX_REQUEST_TEXT_BYTES {
            content = candidate;
        }
    }
    let id = tx.query_row("INSERT INTO translation_batches(job_id,status,est_input,est_output,count,sentences,retries)
        VALUES(?1,'sent',0,0,?2,?2,?3) RETURNING id",params![job,units.len() as i64,
        units.iter().any(|u|u.attempt>0)], |r| r.get::<_,i64>(0))?;
    for unit in &units {
        tx.execute(
            "UPDATE translation_units SET state='sent',generation=?2,attempt=attempt+1 WHERE id=?1",
            params![unit.id, id],
        )?;
    }
    tx.execute(
        "UPDATE translation_jobs SET state='running' WHERE id=?1 AND state<>'running'",
        [job],
    )?;
    let tag = format!("b{id}");
    tx.commit()?;
    Ok(Some(Batch {
        id,
        job,
        tag,
        profile,
        content,
        system,
        plain,
        units,
    }))
}

fn known_abbreviations(db: &Connection, job: i64, text: &str) -> Result<bool, AppError> {
    let Some(terms) = literal::abbreviation_pair(text) else {
        return Ok(false);
    };
    let mut evidence = db.prepare_cached(
        "SELECT json_extract(source,'$.text'),answer FROM translation_units
         WHERE job_id=?1 AND state='done' AND generation IS NOT NULL
           AND json_extract(source,'$.text')<>?2
           AND instr(json_extract(source,'$.text'),?3)>0 AND instr(answer,?3)>0 LIMIT 24",
    )?;
    for term in terms {
        let contains = |value: &str| {
            value
                .split(|c: char| !c.is_ascii_alphanumeric())
                .any(|word| word == term)
        };
        let mut found = false;
        for row in evidence.query_map(params![job, text, term], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })? {
            let (source, answer) = row?;
            if contains(&source) && contains(&answer) {
                found = true;
                break;
            }
        }
        if !found {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(test)]
mod abbreviation_tests {
    use super::*;

    #[test]
    fn keeps_a_pair_only_with_exact_terms_in_completed_contextual_translations() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE translation_units(job_id INTEGER,source TEXT,state TEXT,generation INTEGER,answer TEXT);
             INSERT INTO translation_units VALUES(1,'{\"text\":\"TRACE and SCL\"}','done',2,'比较 TRACE 与 SCL');
             INSERT INTO translation_units VALUES(1,'{\"text\":\"See CE\"}','done',NULL,'参见 CE');",
        ).unwrap();
        assert!(!known_abbreviations(&db, 1, "CE SCL").unwrap());
        db.execute_batch(
            "INSERT INTO translation_units VALUES(1,'{\"text\":\"The CE method\"}','done',3,'CE 方法');",
        ).unwrap();
        assert!(known_abbreviations(&db, 1, "CE SCL").unwrap());
        assert!(!known_abbreviations(&db, 2, "CE SCL").unwrap());
        assert!(!known_abbreviations(&db, 1, "Read this").unwrap());
    }
}

fn terminology_anchor(
    db: &Connection,
    job: i64,
    first: &Unit,
) -> Result<Option<(String, String)>, AppError> {
    Ok(db.prepare_cached(
        "SELECT json_extract(u.source,'$.text'),u.answer FROM translation_units u
         JOIN analysis_sentences s ON s.id=u.target
         JOIN analysis_paragraphs p ON p.id=s.paragraph_id
         JOIN analysis_sentences first ON first.id=?2
         JOIN analysis_paragraphs current ON current.id=first.paragraph_id
         WHERE u.job_id=?1 AND u.state='done' AND u.target<>?2
           AND json_extract(u.source,'$.chapter')=?3
           AND (p.ordinal<current.ordinal OR (p.ordinal=current.ordinal AND s.ordinal<first.ordinal))
           AND length(json_extract(u.source,'$.text')) BETWEEN 16 AND 165
           AND length(u.answer) BETWEEN 4 AND 165
         ORDER BY p.ordinal DESC,s.ordinal DESC,u.part DESC LIMIT 1"
    )?.query_row(params![job,first.key,first.material.chapter], |row| Ok((row.get(0)?,row.get(1)?))).optional()?)
}

fn rows(units: &[Unit]) -> Vec<&Material> {
    units.iter().map(|u| &u.material).collect()
}

fn split_unit(db: &Connection, job: i64, unit: &Unit) -> Result<bool, AppError> {
    let Some((first, later)) = plan::split(&unit.material) else {
        return Ok(false);
    };
    let next: Option<i64> = db.query_row(
        "SELECT min(part) FROM translation_units WHERE job_id=?1 AND target=?2 AND part>?3",
        params![job, unit.key, unit.part],
        |r| r.get(0),
    )?;
    let position = unit.part + (next.unwrap_or(unit.part + 1_000_000) - unit.part) / 2;
    if position <= unit.part {
        return Ok(false);
    }
    db.execute("UPDATE translation_units SET source=?2,state='pending',generation=NULL,attempt=0,retry_at=0 WHERE id=?1",
        params![unit.id,json_save(&first)?])?;
    db.execute(
        "INSERT INTO translation_units(job_id,target,part,source) VALUES(?1,?2,?3,?4)",
        params![job, unit.key, position, json_save(&later)?],
    )?;
    db.execute(
        "UPDATE translation_sources SET parts=parts+1 WHERE job_id=?1 AND id=?2",
        params![job, unit.key],
    )?;
    Ok(true)
}

pub fn finish(
    db: &mut Connection,
    batch: &Batch,
    result: &Result<Completion, Failure>,
    elapsed_ms: u64,
) -> Result<(), AppError> {
    let tx = db.transaction()?;
    let state = tx
        .query_row(
            "SELECT state FROM translation_jobs WHERE id=?1",
            [batch.job],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    let Some(state) = state else {
        return Ok(());
    };
    let completion = result.as_ref().ok();
    let truncated = completion.is_some_and(|c| c.truncated);
    let (mut answers, structure_valid) = completion
        .and_then(|c| c.content.as_ref())
        .map(|content| {
            if batch.plain {
                plan::validate_single(content, &batch.tag, truncated)
            } else {
                plan::validate(content, &batch.tag, batch.units.len(), truncated)
            }
        })
        .unwrap_or_default();
    answers.retain(|index, answer| {
        fidelity::preserves_identifiers(&batch.units[*index - 1].material.text, answer)
    });
    let flawless = structure_valid && answers.len() == batch.units.len();
    let error = result
        .as_ref()
        .err()
        .map(|e| e.code)
        .or_else(|| (!flawless || truncated).then_some("ai_structure"));
    let status = if state == "cancelled" {
        "cancelled"
    } else if error.is_none() {
        "ok"
    } else if matches!(error, Some("ai_timeout" | "ai_network")) {
        "uncertain"
    } else if !answers.is_empty() {
        "partial"
    } else {
        "failed"
    };
    tx.execute(
        "UPDATE translation_batches SET status=?2,finished_at=unixepoch(),error=?3,
        latency_ms=?4,provider_request=?5 WHERE id=?1 AND status='sent'",
        params![
            batch.id,
            status,
            error,
            elapsed_ms as i64,
            completion.and_then(|c| c.request_id.as_deref())
        ],
    )?;
    if state == "cancelled" {
        tx.execute("UPDATE translation_units SET state='cancelled',generation=NULL WHERE job_id=?1 AND generation=?2",
            params![batch.job,batch.id])?;
    } else {
        let retryable = result.as_ref().err().is_none_or(Failure::retryable);
        let provider_delay = result
            .as_ref()
            .err()
            .and_then(|e| e.delay)
            .unwrap_or(0)
            .min(3600);
        let retry_pause = matches!(
            error,
            Some("ai_rate" | "ai_timeout" | "ai_network" | "ai_server")
        );
        let mut minimum_delay = None;
        for (index, unit) in batch.units.iter().enumerate() {
            if let Some(answer) = answers.get(&(index + 1)) {
                tx.execute("UPDATE translation_units SET answer=?3,state='done',generated_at=unixepoch() WHERE id=?1 AND generation=?2",
                    params![unit.id,batch.id,answer])?;
                continue;
            }
            if (truncated || error == Some("ai_context"))
                && batch.units.len() == 1
                && split_unit(&tx, batch.job, unit)?
            {
                continue;
            }
            if retryable && unit.attempt < batch.profile.retries {
                let jitter = (batch.id as u64 ^ unit.id as u64 ^ now() as u64) % 4;
                let delay = if truncated {
                    0
                } else {
                    ((1_u64 << unit.attempt.min(8)) + jitter).max(provider_delay)
                };
                minimum_delay = Some(minimum_delay.map_or(delay, |old: u64| old.max(delay)));
                tx.execute("UPDATE translation_units SET state='pending',retry_at=?3,generation=NULL WHERE id=?1 AND generation=?2",
                    params![unit.id,batch.id,now()+delay as i64])?;
            } else {
                tx.execute("UPDATE translation_units SET state='failed',generation=NULL WHERE id=?1 AND generation=?2",
                    params![unit.id,batch.id])?;
            }
        }
        if retry_pause && let Some(delay) = minimum_delay {
            tx.execute("UPDATE translation_units SET retry_at=max(retry_at,?2) WHERE job_id=?1 AND state='pending'",
                params![batch.job,now()+delay as i64])?;
        }
        if let Some(error) = error {
            tx.execute(
                "UPDATE translation_jobs SET error=?2 WHERE id=?1",
                params![batch.job, error],
            )?;
            if !retryable && state != "paused" {
                tx.execute("UPDATE translation_jobs SET state='failed',finished_at=unixepoch() WHERE id=?1",[batch.job])?;
            }
        }
        refresh(&tx, batch.job)?;
    }
    tx.commit()?;
    if let Some(code) = error {
        tracing::warn!(
            request = batch.id,
            code,
            "AI batch ended with a validation or transport issue"
        );
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Pause,
    Resume,
    Cancel,
    Retry,
}

pub fn control(db: &mut Connection, job: i64, action: Action) -> Result<(), AppError> {
    let tx = db.transaction()?;
    let changed = match action {
        Action::Pause => tx.execute("UPDATE translation_jobs SET state='paused' WHERE id=?1 AND state IN ('queued','running','retry')",[job])?,
        Action::Resume => tx.execute("UPDATE translation_jobs SET state='queued' WHERE id=?1 AND state='paused'",[job])?,
        Action::Cancel => {
            let n=tx.execute("UPDATE translation_jobs SET state='cancelled',finished_at=unixepoch() WHERE id=?1 AND state IN ('queued','running','retry','paused','failed')",[job])?;
            if n>0 { tx.execute("UPDATE translation_units SET state='cancelled' WHERE job_id=?1 AND state='pending'",[job])?; }
            n
        },
        Action::Retry => {
            let n=tx.execute("UPDATE translation_jobs SET state='queued',error=NULL,finished_at=NULL WHERE id=?1 AND state IN ('failed','retry')",[job])?;
            if n>0 { tx.execute("UPDATE translation_units SET state='pending',attempt=0,retry_at=0 WHERE job_id=?1 AND state IN ('failed','pending')",[job])?; }
            n
        },
    };
    if changed == 0 {
        return Err(AppError::Ai("ai_state"));
    }
    refresh(&tx, job)?;
    tx.commit()?;
    Ok(())
}

pub fn statuses(db: &Connection) -> Result<Value, AppError> {
    let mut query = db.prepare("SELECT j.id,j.document_id,j.state,j.scope,j.error,p.saved,
        EXISTS(SELECT 1 FROM translation_jobs old WHERE old.document_id=j.document_id AND old.parser_version=j.parser_version AND old.document_hash=j.document_hash AND old.state='complete')
        FROM translation_jobs j JOIN ai_profiles p ON p.id=j.profile_id
        JOIN documents d ON d.id=j.document_id AND d.sha256=j.document_hash
        WHERE j.parser_version=?1 AND j.id=(SELECT max(old.id) FROM translation_jobs old
          WHERE old.document_id=j.document_id AND old.parser_version=j.parser_version) ORDER BY j.id DESC")?;
    let mut result = Vec::new();
    for row in query.query_map([VERSION], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, Option<String>>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, bool>(6)?,
        ))
    })? {
        let (id, doc, state, scope, error, profile, readable) = row?;
        let sentences: i64 = db.query_row(
            "SELECT count(*)
             FROM (SELECT target,count(*) AS completed FROM translation_units
                   WHERE job_id=?1 AND state='done' GROUP BY target) u
             JOIN translation_sources s ON s.job_id=?1 AND s.id=u.target AND s.parts=u.completed",
            [id],
            |r| r.get(0),
        )?;
        let batches = db.query_row("SELECT count(*),coalesce(sum(status='sent'),0),coalesce(sum(status='uncertain'),0),
            coalesce(sum(status IN ('uncertain','failed','partial')),0),max(CASE WHEN status='sent' THEN id END),coalesce(sum(retries),0)
            FROM translation_batches WHERE job_id=?1",[id],|r|Ok((r.get::<_,u32>(0)?,r.get::<_,u32>(1)?,
                r.get::<_,u32>(2)?,r.get::<_,u32>(3)?,r.get::<_,Option<i64>>(4)?,r.get::<_,u32>(5)?)))?;
        let profile: Profile = json_read(profile)?;
        let scope: Scope = json_read(scope)?;
        result.push(json!({"id":id,"document":doc,"state":state,"scope":scope,
            "readable":readable,"error":error,"model":profile.model,
            "sentencesDone":sentences,"requests":batches.0,"active":batches.1,
            "uncertain":batches.2,"failedRequests":batches.3,"currentBatch":batches.4,"retries":batches.5}));
    }
    Ok(json!(result))
}

pub(crate) fn sentence_with_source(
    db: &Connection,
    doc: i64,
    id: &str,
    source: &str,
) -> Result<Option<String>, AppError> {
    cached_with_hash(db, doc, id, &config::hash(source), false)
}

fn cached_with_hash(
    db: &Connection,
    doc: i64,
    id: &str,
    fingerprint: &str,
    reuse: bool,
) -> Result<Option<String>, AppError> {
    let job = db.prepare_cached(
        "SELECT j.id FROM translation_jobs j JOIN documents d ON d.id=j.document_id AND d.sha256=j.document_hash
         JOIN translation_sources s ON s.job_id=j.id AND s.id=?3 AND s.kind='sentence' AND s.fingerprint=d.sha256
         WHERE j.document_id=?1 AND j.parser_version=?2 AND (?5 OR j.state IN('complete','partial'))
         AND s.source_hash=?4 AND s.parts=(SELECT count(*) FROM translation_units u WHERE u.job_id=j.id AND u.target=s.id
           AND u.state='done' AND length(trim(u.answer))>0)
         ORDER BY (j.state='complete') DESC,j.id DESC LIMIT 1")?
        .query_row(params![doc,VERSION,id,fingerprint,reuse], |r|r.get::<_,i64>(0)).optional()?;
    let Some(job) = job else {
        return Ok(None);
    };
    let mut q=db.prepare_cached("SELECT answer FROM translation_units WHERE job_id=?1 AND target=?2 AND state='done' ORDER BY part")?;
    let parts = q
        .query_map(params![job, id], |r| r.get::<_, Option<String>>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(parts
        .into_iter()
        .collect::<Option<Vec<_>>>()
        .map(|parts| parts.join(""))
        .filter(|answer| !answer.trim().is_empty()))
}
