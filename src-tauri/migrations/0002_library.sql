CREATE TABLE documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sha256 TEXT NOT NULL UNIQUE CHECK (length(sha256) = 64),
    local_path TEXT NOT NULL UNIQUE CHECK (local_path = sha256 || '.pdf'),
    file_name TEXT NOT NULL,
    title TEXT NOT NULL,
    original_title TEXT,
    author TEXT,
    page_count INTEGER NOT NULL CHECK (page_count > 0),
    byte_size INTEGER NOT NULL CHECK (byte_size > 0),
    imported_at INTEGER NOT NULL DEFAULT (unixepoch()),
    last_read_at INTEGER,
    translation_status TEXT NOT NULL DEFAULT 'pending'
) STRICT;

CREATE TABLE reading_progress (
    document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    page INTEGER NOT NULL CHECK (page > 0),
    pdf_x REAL,
    pdf_y REAL,
    scale REAL NOT NULL CHECK (scale > 0),
    zoom_mode TEXT NOT NULL CHECK (zoom_mode IN ('custom', 'page-width', 'page-fit')),
    reading_mode TEXT NOT NULL CHECK (reading_mode IN ('continuous', 'single')),
    rotation INTEGER NOT NULL CHECK (rotation IN (0, 90, 180, 270))
) STRICT;

CREATE TABLE bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page INTEGER NOT NULL CHECK (page > 0),
    pdf_x REAL,
    pdf_y REAL,
    label TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE INDEX bookmarks_document ON bookmarks(document_id, page, id);

CREATE TABLE thumbnails (
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page INTEGER NOT NULL CHECK (page > 0),
    png BLOB NOT NULL,
    PRIMARY KEY (document_id, page)
) STRICT;
