CREATE TABLE analysis_jobs (
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    parser_version INTEGER NOT NULL,
    extracted INTEGER NOT NULL DEFAULT 0,
    indexed INTEGER NOT NULL DEFAULT 0,
    characters INTEGER NOT NULL DEFAULT 0,
    paragraphs INTEGER NOT NULL DEFAULT 0,
    sentences INTEGER NOT NULL DEFAULT 0,
    words INTEGER NOT NULL DEFAULT 0,
    elapsed_ms INTEGER NOT NULL DEFAULT 0,
    carry TEXT,
    references_started INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    PRIMARY KEY (document_id, parser_version)
) STRICT;

CREATE TABLE analysis_pages (
    document_id INTEGER NOT NULL,
    parser_version INTEGER NOT NULL,
    page INTEGER NOT NULL CHECK (page > 0),
    raw TEXT NOT NULL CHECK (json_valid(raw)),
    evidence TEXT NOT NULL CHECK (json_valid(evidence)),
    PRIMARY KEY (document_id, parser_version, page),
    FOREIGN KEY (document_id, parser_version)
        REFERENCES analysis_jobs(document_id, parser_version) ON DELETE CASCADE
) STRICT;

CREATE TABLE analysis_paragraphs (
    id TEXT PRIMARY KEY,
    document_id INTEGER NOT NULL,
    parser_version INTEGER NOT NULL,
    ordinal INTEGER NOT NULL,
    page_from INTEGER NOT NULL,
    page_to INTEGER NOT NULL,
    data TEXT NOT NULL CHECK (json_valid(data)),
    UNIQUE (document_id, parser_version, ordinal),
    FOREIGN KEY (document_id, parser_version)
        REFERENCES analysis_jobs(document_id, parser_version) ON DELETE CASCADE
) STRICT;

CREATE TABLE analysis_page_index (
    document_id INTEGER NOT NULL,
    parser_version INTEGER NOT NULL,
    page INTEGER NOT NULL,
    paragraph_id TEXT NOT NULL REFERENCES analysis_paragraphs(id) ON DELETE CASCADE,
    PRIMARY KEY (document_id, parser_version, page, paragraph_id)
) STRICT;
CREATE INDEX analysis_page_index_paragraph ON analysis_page_index(paragraph_id);

CREATE TABLE analysis_sentences (
    id TEXT PRIMARY KEY,
    paragraph_id TEXT NOT NULL REFERENCES analysis_paragraphs(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    offset_from INTEGER NOT NULL,
    offset_to INTEGER NOT NULL,
    page_from INTEGER NOT NULL,
    page_to INTEGER NOT NULL
) STRICT;
CREATE INDEX analysis_sentences_paragraph ON analysis_sentences(paragraph_id, ordinal);

CREATE TABLE analysis_words (
    id TEXT PRIMARY KEY,
    sentence_id TEXT NOT NULL REFERENCES analysis_sentences(id) ON DELETE CASCADE,
    offset_from INTEGER NOT NULL,
    offset_to INTEGER NOT NULL,
    page_from INTEGER NOT NULL,
    page_to INTEGER NOT NULL
) STRICT;
CREATE INDEX analysis_words_sentence ON analysis_words(sentence_id, offset_from);
