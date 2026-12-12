CREATE TABLE word_favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    query_key TEXT NOT NULL UNIQUE,
    display TEXT NOT NULL,
    saved_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX word_favorites_saved ON word_favorites(saved_at DESC, id DESC);
