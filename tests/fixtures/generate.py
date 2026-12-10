"""Generate original PDFs for Windows acceptance. No third-party content."""

import argparse
from pathlib import Path
from random import Random

from PIL import Image, ImageDraw
from pypdf import PdfWriter
from reportlab.lib.colors import HexColor
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas


def create(path, title):
    canvas = Canvas(str(path), pagesize=(612, 792), invariant=True, pageCompression=True)
    canvas.setTitle(title)
    canvas.setAuthor("EnglishReader test fixtures")
    return canvas


def heading(canvas, title):
    canvas.setFillColor(HexColor("#214737"))
    canvas.setFont("Helvetica-Bold", 26)
    canvas.drawString(54, 722, title)
    canvas.setFillColor(HexColor("#161e1a"))
    canvas.setFont("Times-Roman", 13)


def build(root):
    root.mkdir(parents=True, exist_ok=True)
    notes = root / "学习资料 & notes #1.pdf"
    document = create(notes, "English Field Notes")
    for page in range(1, 5):
        name = f"Section {page}"
        document.bookmarkPage(name)
        document.addOutlineEntry(name, name)
        heading(document, f"English Field Notes - {page}")
        for index in range(21):
            sentence = "Quartz language practice." if index == 2 else f"Original sample sentence {index + 1} on page {page}."
            document.drawString(54, 675 - index * 21, sentence)
        document.showPage()
    document.save()

    document = create(root / "two-column.pdf", "Parallel Reading Study")
    heading(document, "Parallel Reading Study")
    for index in range(26):
        document.drawString(54, 670 - index * 19, f"Left column example {index + 1}.")
        document.drawString(326, 670 - index * 19, f"Right column example {index + 1}.")
    document.save()

    document = create(root / "figures.pdf", "Figures and Formulas")
    heading(document, "Figures and Formulas")
    document.drawString(54, 640, "E = mc")
    document.setFont("Times-Roman", 9)
    document.drawString(93, 648, "2")
    document.setFont("Times-Roman", 13)
    for row in range(4):
        for col in range(3):
            x, y = 54 + col * 135, 520 - row * 35
            document.rect(x, y, 135, 35)
            document.drawString(x + 12, y + 12, f"Cell {row + 1}, {col + 1}")
    drawing = Image.new("RGB", (480, 240), "#dce9df")
    brush = ImageDraw.Draw(drawing)
    brush.rectangle((43, 78, 407, 166), fill="#4e7960")
    brush.ellipse((129, 46, 279, 196), fill="#e6b263")
    document.drawImage(ImageReader(drawing), 54, 145, 396, 198)
    document.save()

    document = create(root / "scan.pdf", "Scanned Study Sheet")
    scan = Image.new("RGB", (612, 792), "#ffffff")
    brush = ImageDraw.Draw(scan)
    brush.text((60, 100), "Raster-only study sheet", fill="#141414", font_size=28)
    brush.text((60, 152), "English words drawn into the scan.", fill="#141414", font_size=16)
    document.drawImage(ImageReader(scan), 0, 0)
    document.save()

    writer = PdfWriter(clone_from=notes)
    writer.encrypt("test-password", algorithm="RC4-128")
    writer.write(root / "password.pdf")
    (root / "damaged.pdf").write_bytes(b"%PDF-1.7\n1 0 obj\n<</type /Catalog>>\n")
    (root / "not-pdf.pdf").write_bytes(b"This is an original plain text fixture.")

    document = create(root / "large-360.pdf", "Large Reading Collection")
    random = Random(17)
    for page in range(1, 361):
        heading(document, f"Large Reading Collection - {page}")
        document.drawString(54, 675, f"Page {page} cotton benchmark.")
        texture = Image.frombytes("RGB", (224, 144), random.randbytes(224 * 144 * 3))
        document.drawImage(ImageReader(texture), 64, 320, 448, 288)
        document.showPage()
    document.save()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    build(parser.parse_args().output)
