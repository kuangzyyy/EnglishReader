CREATE TABLE ai_profiles (
    id TEXT PRIMARY KEY,
    saved TEXT NOT NULL CHECK (json_valid(saved)),
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TABLE translation_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    document_hash TEXT NOT NULL,
    parser_version INTEGER NOT NULL,
    prompt_version INTEGER NOT NULL,
    profile_id TEXT NOT NULL REFERENCES ai_profiles(id),
    state TEXT NOT NULL,
    started_at INTEGER NOT NULL DEFAULT (unixepoch()),
    finished_at INTEGER,
    scope TEXT NOT NULL CHECK (json_valid(scope)),
    estimate TEXT NOT NULL CHECK (json_valid(estimate)),
    token_limit INTEGER,
    cost_limit REAL,
    error TEXT,
    FOREIGN KEY (document_id,parser_version) REFERENCES analysis_jobs(document_id,parser_version) ON DELETE CASCADE
) STRICT;
CREATE INDEX translation_jobs_document ON translation_jobs(document_id,parser_version,id DESC);
CREATE UNIQUE INDEX translation_jobs_active ON translation_jobs(document_id,parser_version)
WHERE state IN ('queued','running','paused','retry','budget');

CREATE TABLE translation_sources (
    job_id INTEGER NOT NULL REFERENCES translation_jobs(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('sentence','word')),
    source_hash TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    parts INTEGER NOT NULL CHECK(parts>0),
    PRIMARY KEY (job_id,id)
) STRICT;

CREATE TABLE translation_units (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL,
    target TEXT NOT NULL,
    part INTEGER NOT NULL,
    source TEXT NOT NULL CHECK (json_valid(source)),
    state TEXT NOT NULL DEFAULT 'pending',
    attempt INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0,
    answer TEXT,
    generated_at INTEGER,
    generation INTEGER,
    UNIQUE (job_id,target,part),
    FOREIGN KEY (job_id,target) REFERENCES translation_sources(job_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX translation_units_waiting ON translation_units(job_id,state,retry_at,id);
CREATE INDEX translation_units_generation ON translation_units(job_id,generation);

CREATE TABLE translation_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES translation_jobs(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    requested_at INTEGER NOT NULL DEFAULT (unixepoch()),
    finished_at INTEGER,
    inputs INTEGER,
    outputs INTEGER,
    est_input INTEGER NOT NULL,
    est_output INTEGER NOT NULL,
    count INTEGER NOT NULL,
    sentences INTEGER NOT NULL,
    retries INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER,
    error TEXT,
    provider_request TEXT
) STRICT;
CREATE INDEX translation_batches_job ON translation_batches(job_id,id);
