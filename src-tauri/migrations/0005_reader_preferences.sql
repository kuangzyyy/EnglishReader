CREATE TABLE reader_preferences (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    settings TEXT NOT NULL CHECK (json_valid(settings))
) STRICT;
