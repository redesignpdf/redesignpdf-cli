import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { assemblePdf } from "../core/assemble.js";
import { inspectPdf } from "../core/inspect.js";
import { darkenPdf, darkModePdf, deskewPdf, flattenPdf } from "../core/offlineTools.js";
import { RECOMMENDED_IMAGE_MODEL, redesignDocumentOrImage } from "../core/redesign.js";
import { renderPdfPages } from "../core/render.js";

function ok(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

export function createRedesignPdfMcpServer(): McpServer {
  const server = new McpServer({
    name: "redesignpdf-cli",
    version: "0.1.0",
  });

  server.tool(
    "pdf_inspect",
    "Inspect a PDF file offline (zero API key): returns page count, dimensions, file size, whether a selectable text layer exists, whether it looks scanned, and form/annotation counts. Call this first before deciding whether to darken, deskew, render, or redesign pages.",
    {
      inputPath: z.string().describe("Path to the input PDF file."),
    },
    async ({ inputPath }) => {
      try {
        return ok(await inspectPdf(inputPath));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.tool(
    "pdf_darken_scan",
    "Offline zero-key scan darkening: makes faded text crisp and black and whitens gray paper while preserving colored red/blue stamps. Supports optional searchable OCR text layer.",
    {
      inputPath: z.string().describe("Path to the input PDF file."),
      outputPath: z.string().describe("Path to write the darkened output PDF."),
      dpi: z.number().int().min(72).max(600).optional().describe("Rasterization DPI (default 200)."),
      strength: z.number().min(0.4).max(2.5).optional().describe("Darkening strength (default 1.0)."),
      preserveStamps: z.boolean().optional().describe("Preserve colored red/blue stamps (default true)."),
      searchable: z.boolean().optional().describe("Embed an invisible searchable OCR text layer (default false)."),
    },
    async ({ inputPath, outputPath, dpi, strength, preserveStamps, searchable }) => {
      try {
        return ok(await darkenPdf(inputPath, outputPath, { dpi, strength, preserveStamps, searchable }));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.tool(
    "pdf_dark_mode",
    "Offline zero-key permanent dark mode PDF converter: converts paper to eye-friendly charcoal with crisp light text while preserving colored photos, charts, and stamps without negative inversion.",
    {
      inputPath: z.string().describe("Path to the input PDF file."),
      outputPath: z.string().describe("Path to write the permanent dark-mode PDF."),
      dpi: z.number().int().min(72).max(600).optional().describe("Rasterization DPI (default 200)."),
      preserveColor: z.boolean().optional().describe("Keep colored images/charts/stamps natural (default true)."),
      searchable: z.boolean().optional().describe("Embed an invisible searchable OCR text layer (default false)."),
    },
    async ({ inputPath, outputPath, dpi, preserveColor, searchable }) => {
      try {
        return ok(await darkModePdf(inputPath, outputPath, { dpi, preserveColor, searchable }));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.tool(
    "pdf_deskew",
    "Offline zero-key auto-deskew: automatically detects tilt angle on crooked scanned PDF pages and straightens them onto clean white paper.",
    {
      inputPath: z.string().describe("Path to the input PDF file."),
      outputPath: z.string().describe("Path to write the straightened PDF."),
      dpi: z.number().int().min(72).max(600).optional().describe("Rasterization DPI (default 200)."),
      maxAngle: z.number().min(1).max(20).optional().describe("Maximum skew angle in degrees (default 15)."),
      searchable: z.boolean().optional().describe("Embed an invisible searchable OCR text layer (default false)."),
    },
    async ({ inputPath, outputPath, dpi, maxAngle, searchable }) => {
      try {
        return ok(await deskewPdf(inputPath, outputPath, { dpi, maxAngle, searchable }));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.tool(
    "pdf_flatten",
    "Offline zero-key PDF flattener: flattens interactive AcroForm fields and strips mutable annotations so values cannot be casually edited.",
    {
      inputPath: z.string().describe("Path to the input PDF file."),
      outputPath: z.string().describe("Path to write the flattened PDF."),
    },
    async ({ inputPath, outputPath }) => {
      try {
        return ok(await flattenPdf(inputPath, outputPath));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.tool(
    "pdf_render_pages",
    "Render selected PDF pages to high-DPI PNG images (step 1 before visual AI redesign or inspection). Supports page selectors like '1,2' or '1-3,5'.",
    {
      inputPath: z.string().describe("Path to the input PDF file."),
      outputDir: z.string().describe("Directory to save rendered PNG images."),
      pages: z.string().optional().describe("1-based page spec like '1,2' or '1-3' (default: all pages)."),
      dpi: z.number().int().min(72).max(600).optional().describe("Render DPI (default 200)."),
    },
    async ({ inputPath, outputDir, pages, dpi }) => {
      try {
        return ok(await renderPdfPages(inputPath, { outputDir, pages, dpi }));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.tool(
    "pdf_redesign_page",
    `Visually redesign a rendered PNG page or selected PDF pages using BYOK AI image editing (requires REDESIGNPDF_API_KEY; supports any OpenAI-compatible or Gemini image-edit model — ${RECOMMENDED_IMAGE_MODEL} is strongly recommended for zero-garble text fidelity). Chain with pdf_assemble(searchable: true) for searchable/copyable output, or pass a .pdf outputPath with searchable: true directly.`,
    {
      inputPath: z.string().describe("Path to an input PNG/JPG page image or PDF file."),
      outputPath: z.string().describe("Path to write the redesigned PNG or assembled PDF."),
      style: z.string().describe("Target visual design style, e.g. 'clean executive editorial layout with navy accents'."),
      pages: z.string().optional().describe("If inputPath is a PDF, 1-based pages to redesign (e.g. '1,2')."),
      dpi: z.number().int().min(72).max(400).optional().describe("Render DPI for PDF inputs (default 150)."),
      searchable: z.boolean().optional().describe("When outputting a PDF, embed an invisible searchable OCR text layer."),
      ocrLang: z.string().optional().describe("OCR language code when searchable is true (default 'eng')."),
    },
    async ({ inputPath, outputPath, style, pages, dpi, searchable, ocrLang }) => {
      try {
        return ok(await redesignDocumentOrImage({ inputPath, outputPath, style, pages, dpi, searchable, ocrLang }));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.tool(
    "pdf_assemble",
    "Assemble PNG/JPG page images back into a PDF. Supports replacing only specific pages of an existing basePdfPath while preserving all other pages untouched, AND supports searchable: true to overlay an invisible Cmd+F searchable and copyable OCR text layer.",
    {
      images: z.array(z.string()).min(1).describe("Ordered list of image file paths to embed."),
      outputPath: z.string().describe("Path to write the assembled PDF."),
      basePdfPath: z.string().optional().describe("Optional original PDF to preserve untouched pages."),
      replacePages: z.string().optional().describe("1-based page numbers in basePdfPath to replace (e.g. '1,2')."),
      searchable: z.boolean().optional().describe("Overlay an invisible searchable/copyable OCR text layer (default false)."),
      ocrLang: z.string().optional().describe("OCR language code (default 'eng')."),
      dpi: z.number().int().min(72).max(600).optional().describe("Target DPI for standalone images (default 150)."),
    },
    async ({ images, outputPath, basePdfPath, replacePages, searchable, ocrLang, dpi }) => {
      try {
        return ok(await assemblePdf({ images, outputPath, basePdfPath, replacePages, searchable, ocrLang, dpi }));
      } catch (error) {
        return fail(error);
      }
    },
  );

  return server;
}

export async function startMcpStdioServer(): Promise<void> {
  const server = createRedesignPdfMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
