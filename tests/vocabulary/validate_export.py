"""Read exported artifacts independently of the app's writer."""
import csv
import json
from pathlib import Path
import re
import sys
import unicodedata
from zipfile import ZipFile
from xml.etree import ElementTree as xml


def csv_stats(path: Path) -> dict:
    assert path.read_bytes().startswith(b"\xef\xbb\xbf")
    with path.open(encoding="utf-8-sig", newline="") as file:
        header, *rows = list(csv.reader(file))
    assert header[:5] == ["英文单词", "词性", "英式音标", "美式音标", "中文释义"]
    assert all(len(row) == len(header) for row in rows)
    assert any("Princeton" in row[-1] for row in rows if row[0] == "词典授权说明")
    words = [row for row in rows if row[0] != "词典授权说明"]
    assert any(any("\u4e00" <= ch <= "\u9fff" for ch in row[4]) for row in words)
    positions = sorted({position for row in words for position in row[1].split("、")})
    return {"words": len(words), "date": len(header) == 7, "names": [row[0] for row in words[:12]], "positions": positions}


def excel_stats(path: Path) -> dict:
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with ZipFile(path) as file:
        assert file.testzip() is None
        book = xml.fromstring(file.read("xl/workbook.xml"))
        assert [sheet.attrib["name"] for sheet in book.findall(".//m:sheet", ns)] == ["生词表", "资料出处与许可"]
        sheet = xml.fromstring(file.read("xl/worksheets/sheet1.xml"))
        assert not sheet.findall(".//m:f", ns)
        assert all(cell.attrib.get("t") in ("s", "inlineStr") for cell in sheet.findall(".//m:c", ns))
        assert "中文释义" in file.read("xl/sharedStrings.xml").decode("utf-8")
        assert "Princeton" in file.read("xl/sharedStrings.xml").decode("utf-8")
        rows = sheet.findall(".//m:row", ns)
        return {"rows": len(rows) - 1}


def pdf_stats(path: Path, csv_reference: Path | None = None) -> dict:
    from pypdf import PdfReader

    reader = PdfReader(path)
    pages = len(reader.pages)
    assert pages > 1
    for index, page in enumerate(reader.pages):
        assert abs(float(page.mediabox.width) - 595.28) < 2
        assert abs(float(page.mediabox.height) - 841.89) < 2
        if index == 0:
            text = page.extract_text()
            assert "生词表" in text and "中文释义" in text, text[:300]
    notices = " ".join(page.extract_text() for page in reader.pages[max(0, pages - 5):])
    assert "Princeton" in notices or "WORDNET" in notices.upper(), notices[-300:]
    checked = 0
    if csv_reference is not None:
        with csv_reference.open(encoding="utf-8-sig", newline="") as file:
            _, *rows = list(csv.reader(file))
        if any("CMUdict" in row[3] for row in rows):
            assert "Carnegie Mellon University" in notices
        expected = [row[4] for row in rows if row[0] != "词典授权说明"]
        right_column = []
        margin = 12 / 25.4 * 72
        for page in reader.pages:
            width, height = float(page.mediabox.width), float(page.mediabox.height)
            split = margin + 0.29 * (width - 2 * margin) + 3

            def visit(fragment, ctm, text_matrix, *_):
                if not fragment.strip():
                    return
                x = text_matrix[4] * ctm[0] + text_matrix[5] * ctm[2] + ctm[4]
                y = text_matrix[4] * ctm[1] + text_matrix[5] * ctm[3] + ctm[5]
                assert 20 < x < width - 20 and 20 < y < height - 20, (x, y)
                if x >= split:
                    right_column.append(fragment)

            page.extract_text(visitor_text=visit)
        content = re.sub(r"\s+", "", "".join(right_column))
        for definition in expected:
            for sense in definition.splitlines():
                printable = "".join(
                    f"[U+{ord(char):X}]" if unicodedata.category(char) == "Co" else char
                    for char in sense
                )
                text = re.sub(r"\s+", "", printable)
                assert text in content, f"PDF omitted a sense: {sense[:150]}"
                checked += 1
    return {"pages": pages, "a4": True, "chinese": True, "checkedSenses": checked}


path = Path(sys.argv[1])
if path.suffix == ".pdf":
    result = pdf_stats(path, Path(sys.argv[2]) if len(sys.argv) > 2 else None)
else:
    result = {".csv": csv_stats, ".xlsx": excel_stats}[path.suffix](path)
print(json.dumps(result))
