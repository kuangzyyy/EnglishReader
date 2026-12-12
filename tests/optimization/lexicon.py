"""Audit the same lexical inventories against two packaged dictionary databases."""
import argparse
import json
from pathlib import Path
import sqlite3


TECHNOLOGY = (
    "algorithm array attention bandwidth benchmark cache classifier compiler concurrency "
    "database debugger encryption endpoint encoding firmware gradient hardware histogram "
    "inference kernel latency lexer middleware multithreading network optimization "
    "pagination parser pipeline query recursion rendering router semaphore serialization "
    "server tensor thread tokenizer transaction transformer vector virtualization"
).split()


def inspect(path, inventory):
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        version = db.execute("PRAGMA user_version").fetchone()[0]
        def covered(word=None):
            keys = [] if word is None else [word.lower()]
            filter_sql = "" if word is None else " WHERE key=?"
            sql = f"""WITH selected AS (SELECT id FROM entries{filter_sql})
            SELECT (SELECT count(*) FROM selected),
              (SELECT count(DISTINCT entry_id) FROM senses WHERE language='zh' AND entry_id IN selected),
              (SELECT count(DISTINCT entry_id) FROM senses WHERE (language='en' OR english<>'') AND entry_id IN selected),
              (SELECT count(DISTINCT entry_id) FROM senses WHERE pos<>'unknown' AND entry_id IN selected),
              (SELECT count(DISTINCT entry_id) FROM pronunciations WHERE accent='gb' AND entry_id IN selected),
              (SELECT count(DISTINCT entry_id) FROM pronunciations WHERE accent='us' AND entry_id IN selected)"""
            return dict(zip(("entries", "chinese", "english", "pos", "gb", "us"), db.execute(sql, keys).fetchone()))
        sets = {}
        for name, words in inventory.items():
            rows = [covered(word) for word in words]
            sets[name] = {"count": len(words), **{
                field: sum(bool(row[field]) for row in rows)
                for field in ("entries", "chinese", "english", "pos", "gb", "us")
            }}
        origins = list(db.execute(
            "SELECT accent,source,count(DISTINCT entry_id) FROM pronunciations GROUP BY accent,source"
        )) if version >= 2 else list(db.execute(
            "SELECT accent,'wikt',count(DISTINCT entry_id) FROM pronunciations GROUP BY accent"
        ))
        examples = {}
        for word in ("water", "schedule", "record", "compiler", "latency", "cache", "algorithm"):
            examples[word] = list(db.execute(
                "SELECT accent,ipa," + ("source" if version >= 2 else "'wikt'") +
                " FROM pronunciations JOIN entries ON id=entry_id WHERE key=? ORDER BY accent,ordinal", [word]
            ))
        return {"version": version, "bytes": path.stat().st_size, "all": covered(),
                "sets": sets, "origins": origins, "examples": examples}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    source = json.loads(Path("tests/fixtures/dictionary-samples.json").read_text(encoding="utf-8"))
    inventory = {"common": source["common"], "academic": source["academic"], "technology": TECHNOLOGY}
    result = {"before": inspect(args.baseline, inventory), "after": inspect(args.candidate, inventory)}
    args.output.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
