#!/usr/bin/env node
import { Command } from "commander";
import { assemblePdf } from "./core/assemble.js";
import { inspectPdf } from "./core/inspect.js";
import { darkenPdf, darkModePdf, deskewPdf, flattenPdf } from "./core/offlineTools.js";
import { RECOMMENDED_IMAGE_MODEL, redesignDocumentOrImage } from "./core/redesign.js";
import { renderPdfPages } from "./core/render.js";
import { startMcpStdioServer } from "./mcp/server.js";

function printOutput(data: unknown, asJson: boolean, humanLines: string[]) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${humanLines.join("\n")}\n`);
}

const program = new Command();

program
  .name("redesignpdf")
  .description("One-command PDF toolkit & native MCP Server for AI Agents (https://redesignpdf.com)")
  .version("0.1.0");

program
  .command("inspect <input>")
  .description("Inspect a PDF offline (page count, sizes, text layer, scanned detection, forms)")
  .option("--json", "Output structured JSON", false)
  .action(async (input: string, opts: { json: boolean }) => {
    const res = await inspectPdf(input);
    const sizeKb = (res.fileSizeBytes / 1024).toFixed(1);
    printOutput(res, opts.json, [
      `File: ${res.filePath} (${sizeKb} KB)`,
      `Pages: ${res.pageCount} | Text layer: ${res.hasTextLayer ? "yes" : "no"} (${res.totalTextChars} chars) | Suspected scan: ${res.suspectedScanned ? "yes" : "no"}`,
      `Form fields: ${res.formFieldCount} | Annotated pages: ${res.annotationPageCount}`,
      ...res.pages.map(
        (p) => `  Page ${p.pageNumber}: ${p.widthPt}x${p.heightPt} pt | ${p.textChars} chars`,
      ),
    ]);
  });

program
  .command("darken <input>")
  .description("Darken faded scanned PDFs offline while preserving colored red/blue stamps")
  .requiredOption("-o, --output <file>", "Output PDF path")
  .option("--dpi <number>", "Render DPI", (v) => Number(v), 200)
  .option("--strength <number>", "Darkening strength (0.4-2.5)", (v) => Number(v), 1.0)
  .option("--no-preserve-stamps", "Disable colored stamp preservation")
  .option("--searchable", "Overlay invisible searchable OCR text layer", false)
  .option("--json", "Output JSON", false)
  .action(async (input: string, opts: { output: string; dpi: number; strength: number; preserveStamps: boolean; searchable: boolean; json: boolean }) => {
    const res = await darkenPdf(input, opts.output, {
      dpi: opts.dpi,
      strength: opts.strength,
      preserveStamps: opts.preserveStamps,
      searchable: opts.searchable,
    });
    printOutput(res, opts.json, [
      `Darkened ${res.pageCount} page(s) -> ${res.outputPath}`,
    ]);
  });

program
  .command("dark-mode <input>")
  .description("Convert PDF to permanent eye-friendly dark mode offline (color-safe images)")
  .requiredOption("-o, --output <file>", "Output PDF path")
  .option("--dpi <number>", "Render DPI", (v) => Number(v), 200)
  .option("--no-preserve-color", "Invert colors instead of preserving photos/stamps")
  .option("--searchable", "Overlay invisible searchable OCR text layer", false)
  .option("--json", "Output JSON", false)
  .action(async (input: string, opts: { output: string; dpi: number; preserveColor: boolean; searchable: boolean; json: boolean }) => {
    const res = await darkModePdf(input, opts.output, {
      dpi: opts.dpi,
      preserveColor: opts.preserveColor,
      searchable: opts.searchable,
    });
    printOutput(res, opts.json, [
      `Converted ${res.pageCount} page(s) to permanent dark mode -> ${res.outputPath}`,
    ]);
  });

program
  .command("deskew <input>")
  .description("Auto-detect tilt angle and straighten crooked scanned PDF pages offline")
  .requiredOption("-o, --output <file>", "Output PDF path")
  .option("--dpi <number>", "Render DPI", (v) => Number(v), 200)
  .option("--max-angle <number>", "Max skew angle in degrees", (v) => Number(v), 15)
  .option("--searchable", "Overlay invisible searchable OCR text layer", false)
  .option("--json", "Output JSON", false)
  .action(async (input: string, opts: { output: string; dpi: number; maxAngle: number; searchable: boolean; json: boolean }) => {
    const res = await deskewPdf(input, opts.output, {
      dpi: opts.dpi,
      maxAngle: opts.maxAngle,
      searchable: opts.searchable,
    });
    printOutput(res, opts.json, [
      `Deskewed ${res.pageCount} page(s) -> ${res.outputPath}`,
    ]);
  });

program
  .command("flatten <input>")
  .description("Flatten interactive form fields and annotations offline")
  .requiredOption("-o, --output <file>", "Output PDF path")
  .option("--json", "Output JSON", false)
  .action(async (input: string, opts: { output: string; json: boolean }) => {
    const res = await flattenPdf(input, opts.output);
    printOutput(res, opts.json, [
      `Flattened ${res.pageCount} page(s) (${String(res.details.flattenedFields ?? 0)} form field(s)) -> ${res.outputPath}`,
    ]);
  });

program
  .command("render <input>")
  .description("Rasterize selected PDF pages to high-DPI PNG images")
  .requiredOption("-o, --output <dir>", "Output directory for PNG images")
  .option("--pages <spec>", "1-based page selector like '1,2' or '1-3'")
  .option("--dpi <number>", "Render DPI", (v) => Number(v), 200)
  .option("--json", "Output JSON", false)
  .action(async (input: string, opts: { output: string; pages?: string; dpi: number; json: boolean }) => {
    const res = await renderPdfPages(input, {
      outputDir: opts.output,
      pages: opts.pages,
      dpi: opts.dpi,
    });
    printOutput(res, opts.json, [
      `Rendered ${res.rendered.length} page(s) at ${res.dpi} DPI:`,
      ...res.rendered.map((r) => `  Page ${r.pageNumber}: ${r.imagePath}`),
    ]);
  });

program
  .command("redesign <input>")
  .description(`Visually redesign a PNG or PDF page via BYOK AI (recommended model: ${RECOMMENDED_IMAGE_MODEL})`)
  .requiredOption("--style <prompt>", "Target visual design style")
  .requiredOption("-o, --output <file>", "Output PNG or PDF path")
  .option("--pages <spec>", "If input is PDF, 1-based pages to redesign (e.g. '1,2')")
  .option("--dpi <number>", "Render DPI for PDF input", (v) => Number(v), 150)
  .option("--model <model>", `Image edit model override (recommended: ${RECOMMENDED_IMAGE_MODEL})`)
  .option("--searchable", "Embed invisible searchable OCR text layer when outputting PDF", false)
  .option("--ocr-lang <lang>", "OCR language code", "eng")
  .option("--json", "Output JSON", false)
  .action(async (input: string, opts: { style: string; output: string; pages?: string; dpi: number; model?: string; searchable: boolean; ocrLang: string; json: boolean }) => {
    const res = await redesignDocumentOrImage({
      inputPath: input,
      outputPath: opts.output,
      style: opts.style,
      pages: opts.pages,
      dpi: opts.dpi,
      model: opts.model,
      searchable: opts.searchable,
      ocrLang: opts.ocrLang,
    });
    printOutput(res, opts.json, [
      `Redesigned page(s) [${res.pagesRedesigned.join(", ")}] with ${res.model} (${res.protocol}) -> ${res.outputPath}`,
    ]);
  });

program
  .command("assemble <images...>")
  .description("Assemble PNG/JPG page images into a PDF (optionally replacing specific pages & adding searchable OCR)")
  .requiredOption("-o, --output <file>", "Output PDF path")
  .option("--base <pdf>", "Base PDF to keep untouched pages from")
  .option("--replace-pages <spec>", "1-based page numbers in --base to replace (e.g. '1,2')")
  .option("--searchable", "Overlay invisible Cmd+F searchable & copyable OCR text layer", false)
  .option("--ocr-lang <lang>", "OCR language code", "eng")
  .option("--dpi <number>", "Target DPI for standalone images", (v) => Number(v), 150)
  .option("--json", "Output JSON", false)
  .action(async (images: string[], opts: { output: string; base?: string; replacePages?: string; searchable: boolean; ocrLang: string; dpi: number; json: boolean }) => {
    const res = await assemblePdf({
      images,
      outputPath: opts.output,
      basePdfPath: opts.base,
      replacePages: opts.replacePages,
      searchable: opts.searchable,
      ocrLang: opts.ocrLang,
      dpi: opts.dpi,
    });
    printOutput(res, opts.json, [
      `Assembled ${res.pageCount}-page PDF -> ${res.outputPath}${res.searchable ? ` (searchable OCR: ${res.ocrWordCount} words via ${res.ocrEngine})` : ""}`,
    ]);
  });

program
  .command("mcp")
  .description("Start native MCP Server over stdio for Claude Desktop, Cursor, Windsurf, Antigravity & Codex")
  .action(async () => {
    await startMcpStdioServer();
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
});
