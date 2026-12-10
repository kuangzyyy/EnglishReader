"""Original fixture and authored reading-order / segmentation truth for stage 2."""
import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw
from pypdf import PdfReader, PdfWriter
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas


def build(folder):
    folder.mkdir(parents=True, exist_ok=True)
    pdfmetrics.registerFont(TTFont("FixtureSerif", "C:/Windows/Fonts/times.ttf"))
    doc = canvas.Canvas(str(folder / "analysis-layout.pdf"), pagesize=(612, 792), invariant=True)
    doc.setTitle("Precision Layout Lab")
    doc.setAuthor("EnglishReader test fixtures")
    def put(x, y, text, size=11, face="FixtureSerif"):
        doc.setFont(face, size)
        doc.drawString(x, y, text)
    def margins(number):
        put(48, 770, "Precision Lab Running Header", 9)
        put(267, 27, "Lab running footer", 9)
        put(302, 15, str(number), 9)

    margins(1)
    put(47, 725, "Precision Layout Lab", 22, "Times-Bold")
    put(54, 682, "Dr. Reed measured e.g. a 3.14 ratio (see Fig. 1).")
    put(54, 666, 'Mr. Cruz asked, "Is version 2.1 ready?"')
    put(54, 650, "An approach improves the approach.")
    put(54, 634, "Our infor-")
    put(54, 618, "mation retrieval uses state-of-the-art tools.")
    put(54, 602, "We don't use Alice's ﬁles without evidence.")
    put(54, 586, "Values vary ... across runs [12].")
    put(54, 545, "A separate paragraph starts here.")
    put(54, 515, "Precision weights: WWW iii.")
    put(55, 450, "Second section", 15, "Times-Bold")
    put(54, 423, "The diagram has an image caption and labels.")
    picture = Image.new("RGB", (150, 65), "#dfede7")
    draw = ImageDraw.Draw(picture)
    draw.ellipse((30, 12, 57, 39), fill="#356851")
    doc.drawImage(ImageReader(picture), 110, 335, 150, 65)
    put(110, 320, "Figure 1: The laboratory diagram.")
    put(105, 280, "E = mc²")
    put(60, 244, "Table 1: Test values.")
    for index, name in enumerate(["Energy", "Mass", "Velocity"]):
        x = 60 + index * 110
        put(x, 224, name, 10)
        put(x, 208, str((index+1)*5), 10)
    put(54, 83, "1. This line is an explanatory footnote.", 8)
    doc.showPage()

    margins(2)
    put(61, 719, "Mixed Academic Layout and Reading Order", 20, "Times-Bold")
    put(48, 686, "Abstract: The full span introduces a single opening before the columns below.")
    put(48, 670, "The abstract continues across the page with independent visual evidence.")
    left = [
        "Left alpha opens this column study.", "Left beta describes the local method.",
        "Left gamma summarizes the evidence.", "Left delta finishes the left reading.",
    ]
    right = [
        "Right alpha opens the second column.", "Right beta reviews the final results.",
        "Right gamma discusses limitations.", "Right delta closes the right reading.",
    ]
    for index in reversed(range(4)):
        put(325, 617-index*16, right[index])
        put(48, 617-index*16, left[index])
    put(48, 515, "Synthesis: This full-width paragraph follows both columns and closes the discussion.")
    put(48, 79, "This cross-page sentence begins here and continues")
    doc.showPage()

    margins(3)
    put(48, 728, "on the next page using a stable location.")
    put(48, 712, "A final sample sentence ends the study.")
    put(48, 664, "References", 15, "Times-Bold")
    put(48, 638, "[1] Ada Reed. A synthetic reference. 2026.")
    doc.showPage()
    page_image = Image.new("RGB", (612, 792), "white")
    ImageDraw.Draw(page_image).text((80, 110), "Raster only test page", fill="black", font_size=32)
    doc.drawImage(ImageReader(page_image), 0, 0)
    doc.save()
    truth = {
        "order": [
            "Precision Layout Lab", "Dr. Reed", "Mr. Cruz", "An approach", "Our information retrieval",
            "Mixed Academic Layout", "Abstract:", *left, *right, "Synthesis:",
            "This cross-page sentence begins here and continues on the next page using a stable location.",
            "References",
        ],
        "sentences": [
            "Dr. Reed measured e.g. a 3.14 ratio (see Fig. 1).",
            'Mr. Cruz asked, "Is version 2.1 ready?"',
            "An approach improves the approach.", "Our information retrieval uses state-of-the-art tools.",
            "We don't use Alice's files without evidence.", "Values vary ... across runs [12].",
            "This cross-page sentence begins here and continues on the next page using a stable location.",
        ],
        "words": ["Dr", "e.g.", "3.14", "2.1", "approach", "information", "state-of-the-art", "don't", "Alice's", "files"],
        "hits": [{"page": 1, "text": "approach", "y": 650}, {"page": 1, "text": "WWW", "y": 515}, {"page": 1, "text": "iii", "y": 515}],
    }
    (folder / "analysis-truth.json").write_text(json.dumps(truth, indent=2), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--calculus-source", type=Path)
    args = parser.parse_args()
    build(args.folder)
    if args.calculus_source:
        reader = PdfReader(args.calculus_source)
        writer = PdfWriter()
        for page in reader.pages[45:48]:
            writer.add_page(page)
        writer.add_metadata({"/Title": "Calculus Volume 1 (OpenStax excerpt)", "/Author": "OpenStax"})
        writer.write(args.folder / "references" / "calculus-checked.pdf")
