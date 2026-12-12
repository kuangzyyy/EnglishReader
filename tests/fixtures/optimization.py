"""Copy licensed source PDFs into disposable optimization fixtures."""

from pathlib import Path

from pypdf import PdfReader, PdfWriter


references = Path(".tmp/pdf-stage2/references")
output = Path(".tmp/phase8/supplemental")
output.mkdir(parents=True, exist_ok=True)

samples = [
    (
        references / "acl-2024.pdf",
        "Stage 8 UniGen EMNLP 2024.pdf",
        "UniGen: Universal Domain Generalization",
        None,
    ),
    (
        references / "openstax-calculus.pdf",
        "Stage 8 OpenStax 1.3.pdf",
        "Calculus Volume 1: Trigonometric Functions",
        range(69, 85),
    ),
    (
        Path(".tmp/stage3/dense-multi-news.pdf"),
        "Stage 8 Dense Multi News.pdf",
        "Dense Multi News English benchmark",
        None,
    ),
]

for source, name, title, pages in samples:
    reader = PdfReader(source)
    writer = PdfWriter(clone_from=reader) if pages is None else PdfWriter()
    if pages is not None:
        for number in pages:
            writer.add_page(reader.pages[number])
    writer.add_metadata({
        "/Title": title,
        "/Subject": "EnglishReader Stage 8 disposable supplemental benchmark copy",
    })
    writer.write(output / name)
    print(f"{name}: {len(writer.pages)} pages")
