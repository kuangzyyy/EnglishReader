"""Create original reader fixtures; benchmark vocabulary comes from the shipped dictionary."""
from pathlib import Path
import json
import sqlite3
import sys


def pdfs(root: Path) -> None:
    from reportlab.pdfgen.canvas import Canvas

    for number in (1, 2):
        canvas = Canvas(str(root / f"Vocabulary Stage 7 Reader {number}.pdf"), invariant=True)
        canvas.setTitle(f"Stage 7 Vocabulary Sample {number}")
        canvas.setFont("Helvetica", 14)
        canvas.drawString(58, 751, "The children went running through the leaves.")
        canvas.drawString(58, 728, "A reader studies the history of this quiet place.")
        canvas.save()


def seed(path: Path, amount: int) -> None:
    reference = Path("resources/runtime/dictionary.sqlite3").resolve()
    with sqlite3.connect(path.as_uri() + "?mode=rw", uri=True) as database:
        database.execute("ATTACH DATABASE ? AS lexicon", (reference.as_uri() + "?mode=ro",))
        # Stable sample with real Chinese senses, including common and uncommon headwords.
        rows = database.execute("""
            SELECT e.key, min(e.headword)
            FROM lexicon.entries e
            WHERE e.key NOT GLOB '*[^a-z]*' AND length(e.key) BETWEEN 3 AND 32
              AND EXISTS(SELECT 1 FROM lexicon.senses s WHERE s.entry_id=e.id AND s.language='zh')
              AND NOT EXISTS(SELECT 1 FROM word_favorites v WHERE v.query_key=e.key)
            GROUP BY e.key ORDER BY ((e.id * 37699) % 104729), e.key LIMIT ?
        """, (amount,)).fetchall()
        assert len(rows) == amount
        ids = [
            database.execute("INSERT INTO word_favorites(query_key,display) VALUES(?,?)", row).lastrowid
            for row in rows
        ]
        # Measure an isolated install of the same schema and the persisted benchmark rows,
        # so existing book, translation and reading tables do not affect the result.
        with sqlite3.connect(":memory:") as isolated:
            isolated.executescript(Path("src-tauri/migrations/0007_vocabulary.sql").read_text(encoding="utf-8"))
            isolated.executemany(
                "INSERT INTO word_favorites(id,query_key,display,saved_at) VALUES(?,?,?,?)",
                database.execute(
                    "SELECT id,query_key,display,saved_at FROM word_favorites WHERE id>=? ORDER BY id",
                    (ids[0],),
                ),
            )
            pages = isolated.execute("PRAGMA page_count").fetchone()[0]
            size = isolated.execute("PRAGMA page_size").fetchone()[0]
    print(json.dumps({"ids": ids, "bytes": pages * size, "pages": pages}))


if sys.argv[1] == "pdfs":
    pdfs(Path(sys.argv[2]))
elif sys.argv[1] == "seed":
    seed(Path(sys.argv[2]), int(sys.argv[3]))
