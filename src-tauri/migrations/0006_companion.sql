CREATE TABLE chat_threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX chat_threads_document ON chat_threads(document_id, updated_at DESC, id DESC);

CREATE TABLE chat_turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    citations TEXT NOT NULL CHECK (json_valid(citations)),
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX chat_turns_thread ON chat_turns(thread_id, id DESC);

CREATE TABLE chat_answers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id INTEGER NOT NULL REFERENCES chat_turns(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL CHECK (state IN ('running','complete','stopped','failed')),
    error TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cost REAL,
    elapsed_ms INTEGER,
    context_ms INTEGER NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX chat_answers_turn ON chat_answers(turn_id, id DESC);
