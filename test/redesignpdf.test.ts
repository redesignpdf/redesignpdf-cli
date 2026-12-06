import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PDFDocument, PDFName, rgb, StandardFonts } from "pdf-lib";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assemblePdf } from "../src/core/assemble.js";
import { darkenScanBuffer, darkModeBuffer, detectSkewAngle } from "../src/core/imageOps.js";
import { extractPdfTextByPage, inspectPdf } from "../src/core/inspect.js";
import { darkenPdf, darkModePdf, deskewPdf, flattenPdf } from "../src/core/offlineTools.js";
import { MissingApiKeyError, RECOMMENDED_IMAGE_MODEL, redesignDocumentOrImage } from "../src/core/redesign.js";
import { renderPdfPages } from "../src/core/render.js";

const execFileAsync = promisify(execFile);

let workDir = "";
let sampleTextPdf = "";
let sampleFormPdf = "";
let sampleScanPdf = "";
let sampleSkewedPdf = "";

async function createTextAndScanFixtures(dir: string) {
  // 1. Multi-page text PDF (2 pages)
  const doc1 = await PDFDocument.create();
  const font = await doc1.embedFont(StandardFonts.HelveticaBold);
  const p1 = doc1.addPage([612, 792]);
  p1.drawText("QUARTERLY REVENUE REPORT 2026", { x: 60, y: 700, size: 22, font, color: rgb(0.1, 0.1, 0.1) });
  p1.drawText("TOTAL INVOICE AMOUNT 48920 USD", { x: 60, y: 650, size: 16, font, color: rgb(0.15, 0.15, 0.15) });
  const p2 = doc1.addPage([612, 792]);
  p2.drawText("PAGE TWO UNTOUCHED APPENDIX", { x: 60, y: 700, size: 20, font, color: rgb(0.1, 0.1, 0.1) });
  const p1Path = join(dir, "sample-text.pdf");
  await writeFile(p1Path, await doc1.save());

  // 2. Interactive AcroForm PDF
  const docForm = await PDFDocument.create();
  const fp = docForm.addPage([500, 300]);
  const form = docForm.getForm();
  const field = form.createTextField("customer.name");
  field.setText("Alice Nguyen");
  field.addToPage(fp, { x: 40, y: 200, width: 200, height: 28 });
  const formPath = join(dir, "sample-form.pdf");
  await writeFile(formPath, await docForm.save());

  // 3. Faded scan PNG (gray paper #DFDFDF + faint gray text #9A9A9A + vivid red stamp #DC2626) embedded as image-only PDF
  const scanSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400">
    <rect width="800" height="400" fill="#dfdfdf"/>
    <text x="50" y="120" font-family="Helvetica, Arial, sans-serif" font-size="36" fill="#888888">FADED SCAN RECEIPT 9042</text>
    <circle cx="640" cy="240" r="65" fill="none" stroke="#dc2626" stroke-width="14"/>
    <rect x="610" y="220" width="60" height="40" fill="#dc2626"/>
  </svg>`;
  const scanPng = await sharp(Buffer.from(scanSvg)).png().toBuffer();
  const docScan = await PDFDocument.create();
  const sp = docScan.addPage([600, 300]);
  sp.drawImage(await docScan.embedPng(scanPng), { x: 0, y: 0, width: 600, height: 300 });
  const scanPath = join(dir, "sample-scan.pdf");
  await writeFile(scanPath, await docScan.save());

  // 4. Tilted (+6 deg) scan PDF for deskew verification
  const linesSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="500">
    <rect width="700" height="500" fill="#ffffff"/>
    <g transform="rotate(6 350 250)">
      <rect x="100" y="100" width="500" height="14" fill="#111111"/>
      <rect x="100" y="160" width="500" height="14" fill="#111111"/>
      <rect x="100" y="220" width="500" height="14" fill="#111111"/>
      <rect x="100" y="280" width="500" height="14" fill="#111111"/>
      <rect x="100" y="340" width="500" height="14" fill="#111111"/>
    </g>
  </svg>`;
  const skewedPng = await sharp(Buffer.from(linesSvg)).png().toBuffer();
  const docSkew = await PDFDocument.create();
  const skp = docSkew.addPage([525, 375]);
  skp.drawImage(await docSkew.embedPng(skewedPng), { x: 0, y: 0, width: 525, height: 375 });
  const skewPath = join(dir, "sample-skewed.pdf");
  await writeFile(skewPath, await docSkew.save());

  return { p1Path, formPath, scanPath, skewPath };
}

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), "redesignpdf-cli-test-"));
  const fixtures = await createTextAndScanFixtures(workDir);
  sampleTextPdf = fixtures.p1Path;
  sampleFormPdf = fixtures.formPath;
  sampleScanPdf = fixtures.scanPath;
  sampleSkewedPdf = fixtures.skewPath;
});

afterAll(async () => {
  if (workDir) await rm(workDir, { recursive: true, force: true });
});

describe("redesignpdf-cli core & E2E", () => {
  it("inspects text PDFs vs image-only scanned PDFs accurately", async () => {
    const textInfo = await inspectPdf(sampleTextPdf);
    expect(textInfo.pageCount).toBe(2);
    expect(textInfo.hasTextLayer).toBe(true);
    expect(textInfo.suspectedScanned).toBe(false);
    expect(textInfo.annotationPageCount).toBe(0);
    expect(textInfo.textPreview).toContain("QUARTERLY REVENUE REPORT");

    const scanInfo = await inspectPdf(sampleScanPdf);
    expect(scanInfo.pageCount).toBe(1);
    expect(scanInfo.hasTextLayer).toBe(false);
    expect(scanInfo.suspectedScanned).toBe(true);
    expect(scanInfo.annotationPageCount).toBe(0);
  });

  it("darkens faded scans, whitens gray paper, and preserves vivid red stamps", async () => {
    const rendered = await renderPdfPages(sampleScanPdf, { dpi: 120, outputDir: join(workDir, "darken-in") });
    const srcBuf = await readFile(rendered.rendered[0].imagePath);
    const outBuf = await darkenScanBuffer(srcBuf, { strength: 1.2, preserveStamps: true });
    const { data, info } = await sharp(outBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

    // Top-left background pixel must be clean white (#FFFFFF)
    const bgIdx = (5 * info.width + 5) * 4;
    expect(data[bgIdx]).toBe(255);
    expect(data[bgIdx + 1]).toBe(255);
    expect(data[bgIdx + 2]).toBe(255);

    // Red stamp center (640/800 = 0.8 width, 240/400 = 0.6 height) must remain strongly red (R >> G, B)
    const sx = Math.round(info.width * 0.8);
    const sy = Math.round(info.height * 0.6);
    const sIdx = (sy * info.width + sx) * 4;
    expect(data[sIdx]).toBeGreaterThan(180);
    expect(data[sIdx] - data[sIdx + 1]).toBeGreaterThan(100);
    expect(data[sIdx] - data[sIdx + 2]).toBeGreaterThan(100);

    // End-to-end PDF darken produces valid PDF
    const darkPdfOut = join(workDir, "darkened.pdf");
    const pdfRes = await darkenPdf(sampleScanPdf, darkPdfOut, { dpi: 120 });
    expect(pdfRes.pageCount).toBe(1);
    const infoOut = await inspectPdf(darkPdfOut);
    expect(infoOut.pageCount).toBe(1);
  });

  it("converts to permanent dark mode while keeping colored stamps non-inverted", async () => {
    const rendered = await renderPdfPages(sampleScanPdf, { dpi: 120, outputDir: join(workDir, "dm-in") });
    const srcBuf = await readFile(rendered.rendered[0].imagePath);
    const outBuf = await darkModeBuffer(srcBuf, { preserveColor: true });
    const { data, info } = await sharp(outBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

    // Background becomes dark charcoal
    const bgIdx = (5 * info.width + 5) * 4;
    expect(data[bgIdx]).toBeLessThan(65);

    // Red stamp remains red (not inverted to cyan)
    const sx = Math.round(info.width * 0.8);
    const sy = Math.round(info.height * 0.6);
    const sIdx = (sy * info.width + sx) * 4;
    expect(data[sIdx]).toBeGreaterThan(150);
    expect(data[sIdx] - data[sIdx + 2]).toBeGreaterThan(80);

    const dmOut = join(workDir, "dark-mode.pdf");
    const dmRes = await darkModePdf(sampleScanPdf, dmOut, { dpi: 120 });
    expect(dmRes.pageCount).toBe(1);
  });

  it("detects +6 deg skew angle and straightens skewed scan PDFs", async () => {
    const rendered = await renderPdfPages(sampleSkewedPdf, { dpi: 120, outputDir: join(workDir, "skew-in") });
    const srcBuf = await readFile(rendered.rendered[0].imagePath);
    const detected = await detectSkewAngle(srcBuf, 15);
    expect(Math.abs(detected.angle - 6)).toBeLessThanOrEqual(1.2);

    const deskewOut = join(workDir, "deskewed.pdf");
    const res = await deskewPdf(sampleSkewedPdf, deskewOut, { dpi: 120 });
    expect(res.pageCount).toBe(1);
  });

  it("flattens interactive AcroForm fields and strips annotations", async () => {
    const before = await inspectPdf(sampleFormPdf);
    expect(before.formFieldCount).toBe(1);

    const flatOut = join(workDir, "flattened.pdf");
    const res = await flattenPdf(sampleFormPdf, flatOut);
    expect(res.details.flattenedFields).toBe(1);

    const after = await inspectPdf(flatOut);
    expect(after.formFieldCount).toBe(0);
    const loaded = await PDFDocument.load(await readFile(flatOut));
    expect(loaded.getPage(0).node.get(PDFName.of("Annots"))).toBeUndefined();
  });

  it("renders page 1, replaces ONLY page 1 via assemble --searchable, and embeds real Cmd+F searchable OCR text", async () => {
    const renderDir = join(workDir, "render-out");
    const rendered = await renderPdfPages(sampleTextPdf, { pages: "1", dpi: 180, outputDir: renderDir });
    expect(rendered.rendered).toHaveLength(1);
    expect(rendered.rendered[0].pageNumber).toBe(1);

    const assembledOut = join(workDir, "assembled-searchable.pdf");
    const assembled = await assemblePdf({
      images: [rendered.rendered[0].imagePath],
      outputPath: assembledOut,
      basePdfPath: sampleTextPdf,
      replacePages: "1",
      searchable: true,
      dpi: 180,
    });

    expect(assembled.pageCount).toBe(2);
    expect(assembled.replacedPages).toEqual([1]);
    expect(assembled.searchable).toBe(true);
    expect(assembled.ocrWordCount).toBeGreaterThanOrEqual(4);

    // Verify real selectable/searchable text via pdfjs-dist on BOTH pages:
    // Page 1 has real OCR text; Page 2 was preserved untouched!
    const extracted = await extractPdfTextByPage(await readFile(assembledOut));
    expect(extracted[0].toUpperCase()).toContain("QUARTERLY");
    expect(extracted[0].toUpperCase()).toContain("REVENUE");
    expect(extracted[1].toUpperCase()).toContain("PAGE TWO UNTOUCHED APPENDIX");
  }, 30_000);

  it("enforces BYOK API key guidance (with GPTImage2.6 & redesignpdf.com) and passes GPTImage2.6 on mock redesign", async () => {
    const rendered = await renderPdfPages(sampleTextPdf, { pages: "1", dpi: 120, outputDir: join(workDir, "byok-in") });
    const page1Png = rendered.rendered[0].imagePath;

    // 1. Missing key -> friendly MissingApiKeyError
    const prevKey = process.env.REDESIGNPDF_API_KEY;
    delete process.env.REDESIGNPDF_API_KEY;
    try {
      await expect(
        redesignDocumentOrImage({
          inputPath: page1Png,
          outputPath: join(workDir, "should-not-exist.png"),
          style: "executive editorial",
        }),
      ).rejects.toThrow(MissingApiKeyError);
      try {
        await redesignDocumentOrImage({
          inputPath: page1Png,
          outputPath: join(workDir, "should-not-exist.png"),
          style: "executive editorial",
        });
      } catch (e) {
        expect(String(e)).toContain(RECOMMENDED_IMAGE_MODEL);
        expect(String(e)).toContain("https://redesignpdf.com");
      }
    } finally {
      if (prevKey !== undefined) process.env.REDESIGNPDF_API_KEY = prevKey;
    }

    // 2. Mock OpenAI-compatible fetch asserts GPTImage2.6 & Authorization header
    const samplePngBytes = await readFile(page1Png);
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://gateway.example.com/v1/images/edits");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer sk-test-byok");
      const form = init?.body as FormData;
      expect(form.get("model")).toBe("GPTImage2.6");
      expect(String(form.get("prompt"))).toContain("Swiss executive");
      return new Response(
        JSON.stringify({ data: [{ b64_json: samplePngBytes.toString("base64") }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const outPng = join(workDir, "redesigned-p1.png");
    const result = await redesignDocumentOrImage({
      inputPath: page1Png,
      outputPath: outPng,
      style: "Swiss executive",
      apiKey: "sk-test-byok",
      baseUrl: "https://gateway.example.com/v1",
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.model).toBe("GPTImage2.6");
    expect(result.protocol).toBe("openai");
    const meta = await sharp(outPng).metadata();
    expect(meta.width).toBeGreaterThan(100);
  });

  it("runs built CLI binary and native MCP stdio server end-to-end (tools/list + tool calls)", async () => {
    const cliPath = resolve("dist/cli.js");

    // 1. CLI E2E: `inspect --json`
    const { stdout } = await execFileAsync(process.execPath, [cliPath, "inspect", sampleTextPdf, "--json"]);
    const parsed = JSON.parse(stdout);
    expect(parsed.pageCount).toBe(2);
    expect(parsed.hasTextLayer).toBe(true);

    // 2. Native MCP stdio server E2E
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, "mcp"],
    });
    const client = new Client({ name: "redesignpdf-test-client", version: "0.1.0" });
    await client.connect(transport);
    try {
      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "pdf_assemble",
        "pdf_dark_mode",
        "pdf_darken_scan",
        "pdf_deskew",
        "pdf_flatten",
        "pdf_inspect",
        "pdf_redesign_page",
        "pdf_render_pages",
      ]);

      // Real MCP tool call: pdf_inspect
      const inspectCall = await client.callTool({
        name: "pdf_inspect",
        arguments: { inputPath: sampleTextPdf },
      });
      const inspectText = (inspectCall.content as Array<{ type: string; text: string }>)[0]?.text;
      expect(JSON.parse(inspectText).pageCount).toBe(2);

      // Real MCP tool call: pdf_flatten
      const mcpFlatOut = join(workDir, "mcp-flattened.pdf");
      const flattenCall = await client.callTool({
        name: "pdf_flatten",
        arguments: { inputPath: sampleFormPdf, outputPath: mcpFlatOut },
      });
      const flattenText = (flattenCall.content as Array<{ type: string; text: string }>)[0]?.text;
      expect(JSON.parse(flattenText).details.flattenedFields).toBe(1);
    } finally {
      await client.close();
    }
  }, 30_000);
});
