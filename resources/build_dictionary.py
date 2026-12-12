"""Build an indexed, reproducible offline dictionary from attributed lexical data."""
import argparse
from collections import Counter, defaultdict
from contextlib import closing
import gzip
import io
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import tarfile
import xml.etree.ElementTree as ET


HAN = re.compile(r"[\u3400-\u9fff\U00020000-\U000323af]")
ENGLISH = re.compile(r"[A-Za-zÀ-ɏ]")
SPELLING = re.compile(r"[A-Za-zÀ-ɏ0-9'. -]{1,80}\Z")
POS = {"n": "noun", "v": "verb", "a": "adj", "s": "adj", "r": "adv"}
IPA = dict(zip(
    "AA AE AH AO AW AY B CH D DH EH ER EY F G HH IH IY JH K L M N NG OW OY P R S SH T TH UH UW V W Y Z ZH".split(),
    "ɑ æ ʌ ɔ aʊ aɪ b tʃ d ð ɛ ɝ eɪ f ɡ h ɪ i dʒ k l m n ŋ oʊ ɔɪ p ɹ s ʃ t θ ʊ u v w j z ʒ".split(),
))
ONSETS = {tuple(group.split()) for group in (
    "B L", "B R", "D R", "F L", "F R", "G L", "G R", "K L", "K R",
    "K W", "P L", "P R", "S K", "S L", "S M", "S N", "S P", "S T", "S W",
    "SH R", "T R", "TH R", "T W", "S K R", "S K W", "S P L", "S P R", "S T R",
)}


def american_ipa(phones):
    sound = []
    marks = {}
    previous_vowel = -1
    for index, phone in enumerate(phones):
        base = phone.rstrip("012")
        stress = phone[len(base):]
        if base not in IPA:
            return None
        symbol = {"AH": "ə", "ER": "ɚ"}.get(base, IPA[base]) if stress == "0" else IPA[base]
        sound.append(symbol)
        if stress:
            start = 0 if previous_vowel < 0 else index
            if previous_vowel >= 0:
                for split in range(max(previous_vowel + 1, index - 3), index):
                    onset = tuple(phones[split:index])
                    if onset in ONSETS or (len(onset) == 1 and onset[0] != "NG"):
                        start = split
                        break
            marks[start] = {"1": "ˈ", "2": "ˌ"}.get(stress, "")
            previous_vowel = index
    return "/" + "".join(marks.get(i, "") + item for i, item in enumerate(sound)) + "/"


def fill_pronunciation(cmu_path, speech, entries, pronunciation):
    american = defaultdict(set)
    with cmu_path.open(encoding="utf-8") as lines:
        for line in lines:
            if not line.strip() or line.startswith(";"):
                continue
            word, *phones = line.split("#", 1)[0].split()
            key = word.split("(", 1)[0]
            if (ipa := american_ipa(phones)) and phones:
                american[key].add(ipa)
    candidates = []
    for word in entries:
        known = {item[0] for item in pronunciation.get(word, ())}
        variants = american.get(word.lower(), ())
        if variants and "us" not in known:
            pronunciation[word].extend(("us", ipa, "cmudict") for ipa in sorted(variants))
        if len(variants) == 1 and "gb" not in known and re.fullmatch(r"[a-z]{3,24}", word):
            candidates.append(word)
    # A clause delimiter gives one phoneme line per input. Verify every block
    # before assigning phonemes to keys, and keep ambiguous dictionary entries out.
    for start in range(0, len(candidates), 500):
        group = candidates[start:start + 500]
        reply = subprocess.run(
            [speech / "espeak-ng.exe", "--path=.", "-v", "en-gb", "-q", "--ipa", "--stdin"],
            cwd=speech, input=("\n\n".join(group) + "\n\n").encode(),
            capture_output=True, check=True, creationflags=subprocess.CREATE_NO_WINDOW,
        )
        values = reply.stdout.decode("utf-8").splitlines()
        if len(values) != len(group):
            # Preserve existing data if a build produces an unexpected clause layout.
            continue
        for word, ipa in zip(group, values):
            if ipa.strip():
                pronunciation[word].append(("gb", "/" + ipa.strip() + "/", "espeak"))


def spelling(text):
    text = " ".join(text.translate(str.maketrans("‘’ʼ‐‑", "'''--")).split())
    return text if SPELLING.fullmatch(text) and ENGLISH.search(text) else ""


def lemma_form(table, form, lemma, tags):
    actual = spelling(form)
    base = spelling(lemma).lower()
    if actual and base and actual.lower() != base:
        table.add((actual.lower(), base, actual, " ".join(tags)))


def dialect(sound):
    tags = set(sound.get("tags", []))
    raw = " ".join(sound.get("raw_tags", []))
    british = bool(tags & {"UK", "Received-Pronunciation", "British", "England"})
    american = bool(tags & {"US", "General-American"})
    british |= bool(re.search(r"英國|英国|英式|標準英音|标准英音|英格蘭|英格兰", raw))
    american |= bool(re.search(r"美國|美国|美式|美音", raw))
    # Keep regional dialect qualifiers in the display field instead of calling
    # Canadian or Australian IPA the default pronunciation.
    if british:
        yield "gb"
    if american:
        yield "us"
    if not (british or american) and not raw and not tags - {"general"}:
        yield "general"


def freeze_wiki(source, target):
    """Freeze the English subset and retain only attributed textual fields."""
    opener = gzip.open if source.suffix == ".gz" else open
    with opener(source, "rt", encoding="utf-8") as records, target.open("wb") as file:
        with gzip.GzipFile(filename="", mode="wb", fileobj=file, mtime=0) as compressed:
            for line in records:
                record = json.loads(line)
                if record.get("lang_code") != "en" or not spelling(record["word"]):
                    continue
                compact = {key: record[key] for key in ("word", "pos") if key in record}
                for field, fields in {
                    "senses": ("id", "glosses", "tags", "form_of", "alt_of"),
                    "sounds": ("ipa", "tags", "raw_tags"),
                    "forms": ("form", "tags"),
                    "collocations": ("word",),
                }.items():
                    values = [
                        {key: row[key] for key in fields if key in row}
                        for row in record.get(field, [])
                        if field != "sounds" or row.get("ipa")
                    ]
                    if values:
                        compact[field] = values
                compressed.write((json.dumps(compact, ensure_ascii=False, separators=(",", ":")) + "\n").encode())


def read_wiki(snapshot, senses, pronunciation, forms, collocations):
    with gzip.open(snapshot, "rt", encoding="utf-8") as records:
        for line in records:
            record = json.loads(line)
            word = spelling(record["word"])
            pos = record["pos"]
            if not word:
                continue
            for sense in record.get("senses", []):
                texts = list(dict.fromkeys(
                    " ".join(gloss.replace("\u200b", "").replace("\ufeff", "").split())
                    for gloss in sense.get("glosses", []) if gloss.strip()
                ))
                if texts:
                    gloss = " ／ ".join(texts)
                    language = "zh" if HAN.search(gloss) else "en"
                    senses[word].append((pos, gloss, language, " ".join(sense.get("tags", [])), "wikt", "", sense.get("id", "")))
                for kind in ("form_of", "alt_of"):
                    for reference in sense.get(kind, []):
                        lemma_form(forms, word, reference["word"], sense.get("tags", []))
            for sound in record.get("sounds", []):
                ipa = sound["ipa"].strip()
                if ipa:
                    pronunciation[word].extend((accent, ipa, "wikt") for accent in dialect(sound))
            for form in record.get("forms", []):
                lemma_form(forms, form["form"], word, form.get("tags", []))
            collocations[word].extend(c["word"] for c in record.get("collocations", []) if c.get("word"))


def read_cow(archive):
    glosses = defaultdict(list)
    with tarfile.open(archive) as package:
        with package.extractfile("omw-cmn/omw-cmn.xml") as xml:
            for _, element in ET.iterparse(xml, events=["end"]):
                if element.tag != "LexicalEntry":
                    if element.tag == "Synset":
                        element.clear()
                    continue
                lemma = element.find("Lemma").attrib["writtenForm"].strip()
                for sense in element.findall("Sense"):
                    if HAN.search(lemma):
                        key = sense.attrib["synset"].removeprefix("omw-cmn-")
                        glosses[key].append(lemma)
                element.clear()
    return glosses


def member(archive, name):
    suffix = "/dict/" + name
    match = next((item for item in archive.getmembers() if item.name.endswith(suffix)), None)
    if match is None:
        raise ValueError("Missing WordNet database member " + name)
    return io.TextIOWrapper(archive.extractfile(match), encoding="utf-8")


def read_wordnet(archive, translations, senses, forms):
    with tarfile.open(archive) as package:
        for kind in ("noun", "verb", "adj", "adv"):
            with member(package, "data." + kind) as lines:
                for line in lines:
                    if not line[:1].isdigit():
                        continue
                    definition, _, gloss = line.partition("|")
                    fields = definition.split()
                    pos = fields[2]
                    key = fields[0] + "-" + pos
                    chinese = translations.get(key) or (translations.get(fields[0] + "-a") if pos == "s" else [])
                    chinese = "、".join(dict.fromkeys(chinese or []))
                    english = gloss.split('; "', 1)[0].strip()
                    if not english:
                        continue
                    word_count = int(fields[3], 16)
                    for value in fields[4:4 + 2 * word_count:2]:
                        word = spelling(value.replace("_", " ").split("(")[0])
                        if word:
                            senses[word].append((
                                POS[pos], chinese or english, "zh" if chinese else "en",
                                "", "cow" if chinese else "wordnet", english if chinese else "", key,
                            ))
            with member(package, kind + ".exc") as lines:
                for line in lines:
                    terms = line.split()
                    for base in terms[1:]:
                        lemma_form(forms, terms[0].replace("_", " "), base.replace("_", " "), ["irregular"])


def read_cedict(archive, senses):
    """Use exact reverse matches only where a keyed Chinese sense is missing."""
    bilingual = {word.lower() for word, records in senses.items() if any(row[2] == "zh" for row in records)}
    with gzip.open(archive, "rt", encoding="utf-8") as records:
        for line in records:
            if line.startswith("#"):
                continue
            prefix, _, values = line.partition("/")
            terms = prefix.split()
            if len(terms) < 3:
                continue
            traditional, simplified = terms[:2]
            for gloss in values.rstrip("/\r\n").split("/"):
                english = spelling(gloss.removeprefix("to "))
                if not english or english.lower() in bilingual or len(english) < 3:
                    continue
                senses[english].append(("unknown", simplified, "zh", "", "cedict", "", traditional))


SCHEMA = """
PRAGMA user_version=2;
PRAGMA foreign_keys=ON;
CREATE TABLE metadata(name TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
CREATE TABLE entries(id INTEGER PRIMARY KEY,key TEXT NOT NULL,headword TEXT UNIQUE NOT NULL) STRICT;
CREATE INDEX entries_key ON entries(key);
CREATE TABLE senses(
    entry_id INTEGER NOT NULL REFERENCES entries(id),ordinal INTEGER NOT NULL,
    pos TEXT NOT NULL,gloss TEXT NOT NULL,language TEXT NOT NULL,labels TEXT NOT NULL,
    source TEXT NOT NULL,english TEXT NOT NULL,reference TEXT NOT NULL,
    PRIMARY KEY(entry_id,ordinal)
) STRICT;
CREATE TABLE pronunciations(
    entry_id INTEGER NOT NULL REFERENCES entries(id),accent TEXT NOT NULL,
    ordinal INTEGER NOT NULL,ipa TEXT NOT NULL,source TEXT NOT NULL,
    PRIMARY KEY(entry_id,accent,ordinal)
) STRICT;
CREATE TABLE forms(
    form TEXT NOT NULL,lemma TEXT NOT NULL,spelling TEXT NOT NULL,tags TEXT NOT NULL,
    PRIMARY KEY(form,lemma,spelling,tags)
) STRICT;
CREATE INDEX forms_lemma ON forms(lemma,form);
CREATE TABLE collocations(
    entry_id INTEGER NOT NULL REFERENCES entries(id),ordinal INTEGER NOT NULL,phrase TEXT NOT NULL,
    PRIMARY KEY(entry_id,ordinal)
) STRICT;
"""


def build(destination, snapshot, cow, wordnet, cedict, cmu, speech):
    senses, pronunciations, collocations = (defaultdict(list) for _ in range(3))
    forms = set()
    read_wiki(snapshot, senses, pronunciations, forms, collocations)
    addenda = Path(__file__).with_name("enwiktionary-addenda.json")
    for record in json.loads(addenda.read_text(encoding="utf-8")):
        for gloss in record["glosses"]:
            senses[record["word"]].append((record["pos"], gloss, "en", "", "enwikt", "", record["url"]))
    read_wordnet(wordnet, read_cow(cow), senses, forms)
    read_cedict(cedict, senses)
    fill_pronunciation(cmu, speech, sorted(senses), pronunciations)
    phrasing = defaultdict(list)
    for phrase, records in senses.items():
        parts = phrase.split()
        if 2 <= len(parts) <= 4 and any(row[4] in {"wikt", "cow", "wordnet"} for row in records):
            for stem in {parts[0], parts[-1]}:
                phrasing[stem.lower()].append(phrase)
    output = destination.with_suffix(".build")
    output.unlink(missing_ok=True)
    counts = Counter()
    with closing(sqlite3.connect(output)) as db:
        db.executescript(SCHEMA)
        for entry, word in enumerate(sorted(senses, key=lambda word: (word.lower(), word)), 1):
            db.execute("INSERT INTO entries VALUES(?,?,?)", (entry, word.lower(), word))
            used = set()
            for ordinal, row in enumerate(senses[word]):
                sense = row[:3]
                if sense in used:
                    continue
                used.add(sense)
                db.execute("INSERT INTO senses VALUES(?,?,?,?,?,?,?,?,?)", (entry, ordinal, *row))
                counts[row[4]] += 1
            db.executemany(
                "INSERT INTO pronunciations VALUES(?,?,?,?,?)",
                ((entry, accent, i, ipa, source) for i, (accent, ipa, source) in enumerate(dict.fromkeys(pronunciations[word]))),
            )
            db.executemany(
                "INSERT INTO collocations VALUES(?,?,?)",
                ((entry, i, phrase) for i, phrase in enumerate(dict.fromkeys(
                    collocations[word] + sorted(phrasing[word.lower()], key=lambda value: (len(value.split()), value))[:16]
                ))),
            )
        keys = {word.lower() for word in senses}
        db.executemany("INSERT INTO forms VALUES(?,?,?,?)", (row for row in sorted(forms) if row[1] in keys))
        db.execute("INSERT INTO metadata VALUES(?,?)", ("source_senses", json.dumps(counts, sort_keys=True)))
        db.execute("INSERT INTO metadata VALUES(?,?)", ("sources", "zhwiktionary 2026-11-01; WordNet 3.0; OMW cmn 1.4; CC-CEDICT 2026-12-09; CMUdict; eSpeak NG"))
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        db.commit()
    output.replace(destination)
    print(f"{len(senses)} headwords / {len(keys)} case-folded keys / {destination.stat().st_size} bytes")
    print(dict(counts))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("snapshot", type=Path)
    args = parser.parse_args()
    freeze_wiki(args.source, args.snapshot)
