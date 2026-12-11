"""Build bilingual-reader fixtures from the project's authored layout lab PDF."""
from io import BytesIO
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas


def make(destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    layout = PdfReader('.tmp/pdf-stage2/analysis-layout.pdf')
    repeat = BytesIO()
    pages = canvas.Canvas(repeat, pagesize=(612, 792), invariant=True)
    for title in ('The first repetition', 'The second repetition'):
        pages.setFont('Times-Bold', 17)
        pages.drawString(48, 727, title)
        pages.setFont('Helvetica', 12)
        pages.drawString(48, 670, 'The exact same sentence appears twice.')
        pages.drawString(48, 590, 'A separate reading anchor marks a longer discussion.')
        pages.drawString(48, 572, 'Translation length can differ from English source layout.')
        pages.drawString(48, 554, 'The result follows the equation E = mc² in the laboratory.')
        pages.showPage()
    pages.save()
    repeated = PdfReader(repeat)
    reader = PdfWriter()
    for page in [*layout.pages[:3], *repeated.pages]:
        reader.add_page(page)
    reader.add_outline_item(title='Reading order', page_number=1)
    reader.add_outline_item(title='Second occurrence', page_number=4)
    reader.add_metadata({'/Title': 'Bilingual Layout Laboratory'})
    reader.write(destination / 'bilingual-layout.pdf')


if __name__ == '__main__':
    make(Path('.tmp/phase5'))
