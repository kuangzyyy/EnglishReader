import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type {
  Paragraph,
  RawParagraph,
} from "../../src/features/analysis/types";

const files = [
  ".tmp/phase4/Translation Local Model Fixture.pdf",
  ".tmp/phase4/Translation AI Paper Fixture.pdf",
  ".tmp/pdf-stage2/references/acl-2024.pdf",
  ".tmp/phase8/supplemental/Stage 8 OpenStax 1.3.pdf",
  ".tmp/stage3/dense-multi-news.pdf",
];

const readingOrder = [
  {
    file: 2,
    page: 1,
    anchors: [
      "Universal Domain Generalization",
      "Abstract",
      "Although pre-trained",
      "Introduction",
      "As the size",
      "However, the approaches",
      "Meanwhile",
    ],
  },
  {
    file: 2,
    page: 2,
    anchors: [
      "Table 1",
      "We extend",
      "Our experiments",
      "Related Work",
      "into daily services",
      "Methods for Learning",
      "Researchers have explored",
    ],
  },
  {
    file: 3,
    page: 1,
    anchors: [
      "Trigonometric Functions",
      "Learning Objectives",
      "Radian Measure",
    ],
  },
];

test("indexes five PDF samples through the bundled renderer and layout code", async ({
  page,
}) => {
  const inputs = await Promise.all(
    files.map((file) => readFile(resolve(file))),
  );
  await page.route("**/optimization-parser", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/src/styles/index.css"><main>PDF parser benchmark</main>',
    }),
  );
  await page.route("**/optimization-fixture/*", (route) => {
    const file = Number(
      new URL(route.request().url()).pathname.split("/").at(-1),
    );
    return route.fulfill({
      body: inputs[file]!,
      contentType: "application/pdf",
    });
  });
  await page.addInitScript(() => {
    const fixtures = new Map<number, Promise<ArrayBuffer>>();
    Object.defineProperty(window, "isTauri", { value: true });
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {
        async invoke(
          command: string,
          payload: { source: { id: number }; offset: number; length: number },
        ) {
          if (command !== "read_pdf_part")
            throw new Error(`Unexpected mock command ${command}`);
          const id = payload.source.id;
          let buffer = fixtures.get(id);
          if (!buffer) {
            buffer = fetch(`/optimization-fixture/${id}`).then((response) =>
              response.arrayBuffer(),
            );
            fixtures.set(id, buffer);
          }
          return (await buffer).slice(
            payload.offset,
            payload.offset + payload.length,
          );
        },
      },
    });
  });
  await page.goto("/optimization-parser");
  const result = await page.evaluate(
    async ({ sizes, truth }) => {
      // Vite serves these modules in Chromium with the same PDF.js worker and fonts.
      const modules = [
        "/src/features/pdf/document.ts",
        "/src/features/analysis/extract.ts",
        "/src/features/analysis/layout.ts",
        "/src/features/analysis/batch.ts",
        "/src/features/reader/viewer.ts",
      ];
      const [
        { loadPdf },
        { extractPage },
        { collectEvidence },
        { indexBatch },
        { createViewer },
      ] = (await Promise.all(
        modules.map((module) => import(/* @vite-ignore */ module)),
      )) as [
        typeof import("../../src/features/pdf/document"),
        typeof import("../../src/features/analysis/extract"),
        typeof import("../../src/features/analysis/layout"),
        typeof import("../../src/features/analysis/batch"),
        typeof import("../../src/features/reader/viewer"),
      ];
      const documents = [];
      let canvas: { before: [number, number]; after: [number, number] } | null =
        null;
      for (const [file, size] of sizes.entries()) {
        const started = performance.now();
        const task = loadPdf({ kind: "document", id: file }, size);
        try {
          const pdf = await task.promise;
          if (file === 0) {
            const viewport = document.createElement("div");
            viewport.style.cssText = "position:absolute;inset:0;overflow:auto";
            const pages = document.createElement("div");
            pages.className = "pdfViewer";
            viewport.append(pages);
            document.body.append(viewport);
            const lifetime = new AbortController();
            const viewer = await createViewer(
              viewport,
              pages,
              pdf,
              null,
              {
                ready() {},
                changed() {},
                results() {},
                error(error) {
                  throw error;
                },
              },
              lifetime.signal,
            );
            try {
              let surface = pages.querySelector("canvas");
              for (let frame = 0; !surface && frame < 240; frame++) {
                await new Promise(requestAnimationFrame);
                surface = pages.querySelector("canvas");
              }
              if (!surface) throw new Error("The PDF canvas was never created");
              const before: [number, number] = [surface.width, surface.height];
              lifetime.abort();
              viewer.destroy();
              canvas = { before, after: [surface.width, surface.height] };
            } finally {
              viewport.remove();
            }
          }
          const raw = [];
          const edges = new Map<string, number>();
          const known = new Set<string>();
          for (let number = 1; number <= pdf.numPages; number++) {
            const data = await extractPage(await pdf.getPage(number));
            raw.push(data);
            const evidence = collectEvidence(data);
            for (const edge of evidence.edges)
              edges.set(edge, (edges.get(edge) ?? 0) + 1);
            for (const word of evidence.complete) known.add(word);
          }
          const repeated = new Set(
            [...edges].filter(([, count]) => count >= 2).map(([edge]) => edge),
          );
          const paragraphs: Paragraph[] = [];
          let carry: RawParagraph[] = [];
          let references = false;
          for (let start = 1; start <= pdf.numPages; start += 5) {
            const end = Math.min(start + 4, pdf.numPages);
            const rawStart = Math.min(start, carry[0]?.lines[0]?.page ?? start);
            const result = indexBatch(
              {
                pages: raw.slice(rawStart - 1, end),
                start,
                end,
                total: pdf.numPages,
                carry,
                references,
              },
              repeated,
              known,
              "benchmark",
            );
            paragraphs.push(...result.paragraphs);
            carry = result.carry;
            references = result.references;
          }
          const sentences = paragraphs.flatMap((paragraph) => {
            const words = paragraph.text
              .split(/\s+/)
              .filter((word) => /^[A-Za-z]{3,}$/.test(word));
            if (paragraph.kind === "formula" && words.length < 2) return [];
            return paragraph.sentences
              .map(({ from, to }) => ({
                source: paragraph.text.slice(from, to),
                section: paragraph.kind,
              }))
              .filter(({ source }) => /[A-Za-z\u00c0-\u02af]/.test(source));
          });
          const audit = truth
            .filter((sample) => sample.file === file)
            .map(({ page, anchors }) => {
              const text = paragraphs
                .filter((part) => part.pageFrom <= page && part.pageTo >= page)
                .map((part) => part.text)
                .join("\n")
                .replaceAll(/\s+/g, " ");
              const positions = anchors.map((anchor) => text.indexOf(anchor));
              return {
                page,
                anchors,
                positions,
                adjacent: positions
                  .slice(1)
                  .map(
                    (position, index) =>
                      positions[index]! >= 0 && position > positions[index]!,
                  ),
              };
            });
          documents.push({
            file,
            pages: pdf.numPages,
            paragraphs: paragraphs.length,
            words: paragraphs.reduce(
              (sum, paragraph) => sum + paragraph.words.length,
              0,
            ),
            notes: raw
              .filter((entry) => entry.notes.length)
              .map((entry) => ({ page: entry.page, notes: entry.notes })),
            audit,
            sentences,
            elapsedMs: performance.now() - started,
          });
        } finally {
          await task.destroy();
        }
      }
      return { documents, canvas };
    },
    { sizes: inputs.map((input) => input.byteLength), truth: readingOrder },
  );
  const output = resolve("test-results/phase-8");
  await mkdir(output, { recursive: true });
  const { documents, canvas } = result;
  await writeFile(
    join(output, "parser-corpus.json"),
    JSON.stringify(
      {
        model: "qwen3:8b",
        documents: documents.map((document) => ({
          ...document,
          sample: files[document.file]!.split("/").at(-1),
        })),
        canvas,
      },
      null,
      2,
    ),
  );
  expect(documents.map((item) => item.pages)).toEqual([1, 1, 14, 16, 15]);
  expect(documents.slice(0, 2).map((item) => item.sentences.length)).toEqual([
    4, 7,
  ]);
  expect(documents[0]!.sentences[3]!.source).toBe(
    "Dr. Reed said the data showed a 2 kW load, which the test confirmed.",
  );
  const positions = documents.flatMap((document) => document.audit);
  expect(positions.flatMap((sample) => sample.adjacent)).toEqual(
    Array(14).fill(true),
  );
  const unigen = documents[2]!.sentences
    .map((sentence) => sentence.source)
    .join("\n");
  expect(unigen).toContain("UNIGEN: Universal Domain Generalization");
  expect(unigen).not.toMatch(/\bUNIG\s+EN\b/);
  expect(canvas?.before.every((dimension) => dimension > 0)).toBe(true);
  expect(canvas?.after).toEqual([0, 0]);
});
