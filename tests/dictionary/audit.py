"""Compare representative SQLite entries with the independently sourced lexical records."""
from collections import defaultdict
import gzip
import json
from pathlib import Path
import sqlite3
import sys
import tarfile
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".tmp/stage3"
TRUTH = json.loads((ROOT / "tests/fixtures/dictionary-samples.json").read_text(encoding="utf-8"))
OUTPUT = ROOT / "test-results/phase-3/source-audit.json"


def source_records():
    # The complete publisher-provided snapshot is used when it is available.
    # The checked-in field-preserving snapshot is equivalent for definitions and IPA.
    raw = CACHE / "zhwikt-english.jsonl"
    wik = defaultdict(set)
    stream = raw.open(encoding="utf-8") if raw.exists() else gzip.open(
        ROOT / "resources/zhwiktionary-en-20261101.jsonl.gz", "rt", encoding="utf-8"
    )
    with stream:
        for line in stream:
            entry = json.loads(line)
            for sense in entry.get("senses", []):
                glosses = [" ".join(value.split()) for value in sense.get("glosses", []) if value.strip()]
                if glosses:
                    wik[(entry["word"], entry["pos"])].add((" ／ ".join(glosses), sense.get("id", "")))
    with tarfile.open(CACHE / "omw-cmn-1.4.tar.xz") as archive:
        tree = ET.parse(archive.extractfile("omw-cmn/omw-cmn.xml"))
        chinese = defaultdict(set)
        for entry in tree.findall(".//LexicalEntry"):
            word = entry.find("Lemma").get("writtenForm")
            for sense in entry.findall("Sense"):
                chinese[sense.get("synset").removeprefix("omw-cmn-")].add(word)
    english = {}
    with tarfile.open(CACHE / "wordnet-full-3.0.tar.gz") as archive:
        for part in ("noun", "verb", "adj", "adv"):
            for row in archive.extractfile("WordNet-3.0/dict/data." + part):
                if not row[:1].isdigit():
                    continue
                prefix, data = row.decode("utf-8").split("|", 1)
                header = prefix.split()
                english[header[0] + "-" + header[2]] = data.split('; "')[0].strip()
    cedict = defaultdict(set)
    with gzip.open(ROOT / "resources/cedict-20261209.txt.gz", "rt", encoding="utf-8") as raw:
        for line in raw:
            if line.startswith("#"):
                continue
            words, *translations = line.rstrip().split("/")
            tokens = words.split()
            if len(tokens) >= 3:
                for value in translations:
                    cedict[value.removeprefix("to ").strip().casefold()].add(tokens[1])
    addenda = {
        it["word"]: (set(it["glosses"]), it["url"])
        for it in json.loads((ROOT / "resources/enwiktionary-addenda.json").read_text(encoding="utf-8"))
    }
    return wik, chinese, english, cedict, addenda


def audit(file):
    wik, chinese, english, cedict, addenda = source_records()
    conn = sqlite3.connect(file.resolve().as_uri() + "?mode=ro", uri=True)
    assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    sample_results = {}
    for subset in ("common", "academic"):
        rows_checked = 0
        bilingual = 0
        for word in TRUTH[subset]:
            rows = list(conn.execute(
                "SELECT headword,pos,gloss,language,source,english,reference FROM entries JOIN senses "
                "ON id=entry_id WHERE key=? ORDER BY headword,ordinal", (word.casefold(),)
            ))
            assert rows, word
            bilingual += any(row[3] == "zh" for row in rows)
            for headword, pos, gloss, _, source, translation, reference in rows:
                if source == "wikt":
                    assert (gloss, reference) in wik[(headword, pos)], (headword, gloss)
                elif source == "enwikt":
                    assert gloss in addenda[headword][0] and reference == addenda[headword][1]
                elif source == "wordnet":
                    assert english[reference] == gloss, (headword, gloss)
                elif source == "cow":
                    words = chinese[reference]
                    if not words and reference.endswith("-s"):
                        words = chinese[reference[:-1] + "a"]
                    assert english[reference] == translation
                    assert gloss in words or all(term in words for term in gloss.split("、")), (headword, gloss)
                elif source == "cedict":
                    assert gloss in cedict[headword.casefold()], (headword, gloss)
                else:
                    raise AssertionError(f"Unexpected source {source}")
                rows_checked += 1
        sample_results[subset] = {"tested": len(TRUTH[subset]), "withChinese": bilingual, "checkedSenses": rows_checked}
    table = dict(conn.execute(
        "SELECT 'headwords', count(*) FROM entries UNION ALL "
        "SELECT 'foldedKeys', count(DISTINCT key) FROM entries UNION ALL "
        "SELECT 'chinese', count(DISTINCT entry_id) FROM senses WHERE language='zh' UNION ALL "
        "SELECT 'english', count(DISTINCT entry_id) FROM senses WHERE language='en' OR english<>'' UNION ALL "
        "SELECT 'partOfSpeech', count(DISTINCT entry_id) FROM senses WHERE pos<>'unknown' UNION ALL "
        "SELECT 'bothIpa', count(*) FROM (SELECT entry_id FROM pronunciations WHERE accent IN ('gb','us') GROUP BY entry_id HAVING count(DISTINCT accent)=2) UNION ALL "
        "SELECT 'forms', count(*) FROM entries WHERE key IN (SELECT lemma FROM forms) UNION ALL "
        "SELECT 'collocations', count(DISTINCT entry_id) FROM collocations"
    ))
    accents = dict(conn.execute("SELECT accent,count(DISTINCT entry_id) FROM pronunciations GROUP BY accent"))
    examples = {word: conn.execute(
        "SELECT pos,gloss,source FROM entries JOIN senses ON id=entry_id WHERE key=? "
        "AND language='zh' AND instr(gloss,?)>0 ORDER BY ordinal LIMIT 3", (word, phrase)
    ).fetchall() for word, phrase in TRUTH["meanings"].items()}
    assert all(examples.values()), examples
    assert conn.execute("SELECT count(*) FROM senses WHERE entry_id IN (SELECT id FROM entries WHERE key='bank')").fetchone()[0] > 2
    data = {
        "samples": sample_results, "counts": table, "accentCounts": accents,
        "sourceSenseCounts": dict(conn.execute("SELECT source,count(*) FROM senses GROUP BY source")),
        "manualAnchors": examples, "databaseBytes": file.stat().st_size,
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(data["samples"], ensure_ascii=False))
    print(json.dumps(data["counts"] | data["accentCounts"], ensure_ascii=False))


if __name__ == "__main__":
    audit(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "resources/runtime/dictionary.sqlite3")
