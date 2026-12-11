import { OPS, TextLayer } from "pdfjs-dist";
import type { PDFPageProxy } from "pdfjs-dist";
import { screenToPdf } from "../reader/coordinates";
import { union } from "./geometry";
import type { Box, Glyph, RawItem, RawPage } from "./types";
import "pdfjs-dist/web/pdf_viewer.css";

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
const rounded = (value: number) => Math.round(value * 100) / 100;

export async function extractPage(page: PDFPageProxy): Promise<RawPage> {
  const content = await page.getTextContent({
    disableNormalization: true,
    includeMarkedContent: false,
  });
  const viewport = page.getViewport({ scale: 1, rotation: 0 });
  const layer = document.createElement("div");
  layer.className = "textLayer analysis-measure";
  layer.setAttribute("aria-hidden", "true");
  layer.style.setProperty("--total-scale-factor", String(viewport.scale));
  layer.style.setProperty("--scale-round-x", "1px");
  layer.style.setProperty("--scale-round-y", "1px");
  const textLayer = new TextLayer({
    textContentSource: content,
    container: layer,
    viewport,
  });
  document.body.append(layer);
  try {
    await textLayer.render();
    const bounds = layer.getBoundingClientRect();
    const range = document.createRange();
    const elements = textLayer.textDivs;
    const notes = new Set<string>();
    try {
      const operators = await page.getOperatorList();
      const images = new Set([
        OPS.paintImageMaskXObject,
        OPS.paintImageMaskXObjectGroup,
        OPS.paintImageXObject,
        OPS.paintInlineImageXObject,
        OPS.paintInlineImageXObjectGroup,
        OPS.paintImageXObjectRepeat,
      ]);
      if (operators.fnArray.some((operation) => images.has(operation)))
        notes.add("page-images");
    } catch {
      notes.add("graphics-uninspected");
    }
    const items: RawItem[] = [];
    let measuredCount = 0;
    for (const entry of content.items) {
      if (!("str" in entry)) continue;
      const span = elements[items.length];
      const node = span?.firstChild;
      const glyphs: Glyph[] = [];
      let measured: Box | undefined;
      if (
        node?.nodeType === Node.TEXT_NODE &&
        node.nodeValue === entry.str &&
        bounds.width > 0
      ) {
        for (const unit of graphemes.segment(entry.str)) {
          if (!unit.segment.trim()) continue;
          if (++measuredCount % 1024 === 0) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
          range.setStart(node, unit.index);
          range.setEnd(node, unit.index + unit.segment.length);
          const rect = range.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          const a = screenToPdf(
            { x: rect.left, y: rect.top },
            bounds,
            viewport,
          );
          const b = screenToPdf(
            { x: rect.right, y: rect.bottom },
            bounds,
            viewport,
          );
          const box: Box = [
            rounded(Math.min(a.x, b.x)),
            rounded(Math.min(a.y, b.y)),
            rounded(Math.max(a.x, b.x)),
            rounded(Math.max(a.y, b.y)),
          ];
          glyphs.push([unit.index, unit.index + unit.segment.length, ...box]);
          measured = measured ? union(measured, box) : box;
        }
      }
      if (entry.str.trim() && !measured) notes.add("geometry-unmeasured");
      const [x, y] = [entry.transform[4] ?? 0, entry.transform[5] ?? 0];
      const height =
        Math.abs(entry.height) || Math.abs(entry.transform[3] ?? 0) || 1;
      items.push({
        text: entry.str,
        direction: entry.dir,
        eol: entry.hasEOL,
        matrix: entry.transform as RawItem["matrix"],
        width: entry.width,
        height: entry.height,
        font: entry.fontName,
        glyphs,
        box: measured ?? [
          x,
          y - height * 0.25,
          x + Math.abs(entry.width),
          y + height * 0.8,
        ],
      });
    }
    const fonts = Object.fromEntries(
      Object.entries(content.styles).map(([name, style]) => [
        name,
        {
          family: style.fontFamily,
          ascent: Number.isFinite(style.ascent) ? style.ascent : null,
          descent: Number.isFinite(style.descent) ? style.descent : null,
          vertical: Boolean(style.vertical),
        },
      ]),
    );
    return {
      page: page.pageNumber,
      bounds: page.view as Box,
      fonts,
      items,
      notes: [...notes],
    };
  } finally {
    layer.remove();
    page.cleanup();
  }
}
