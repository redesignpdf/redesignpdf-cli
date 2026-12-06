import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { PDFDocument } from "pdf-lib";
import { parsePageSpec } from "./pages.js";

const execFileAsync = promisify(execFile);

export interface RenderPagesOptions {
  pages?: string;
  dpi?: number;
  outputDir: string;
}

export interface RenderedPageFile {
  pageNumber: number;
  imagePath: string;
}

export interface RenderPagesResult {
  inputPath: string;
  outputDir: string;
  dpi: number;
  pageCount: number;
  rendered: RenderedPageFile[];
}

export async function renderPdfPages(
  inputPath: string,
  options: RenderPagesOptions,
): Promise<RenderPagesResult> {
  const absInput = resolve(inputPath);
  const absOutDir = resolve(options.outputDir);
  const dpi = Math.max(72, Math.min(600, Math.round(options.dpi ?? 200)));

  const rawBytes = await readFile(absInput);
  const pdfDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
  const totalPages = pdfDoc.getPageCount();
  const targetPages = parsePageSpec(options.pages, totalPages);

  await mkdir(absOutDir, { recursive: true });
  const stem = basename(absInput, ".pdf").replace(/[^a-zA-Z0-9._-]+/g, "_") || "page";
  const rendered: RenderedPageFile[] = [];

  for (const pageNum of targetPages) {
    const tmpPrefix = join(absOutDir, `.tmp-${stem}-p${pageNum}-${Date.now()}`);
    try {
      await execFileAsync("pdftoppm", [
        "-png",
        "-r",
        String(dpi),
        "-f",
        String(pageNum),
        "-l",
        String(pageNum),
        absInput,
        tmpPrefix,
      ]);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === "ENOENT") {
        throw new Error(
          "pdftoppm (poppler) is required to rasterize PDF pages. Install it via `brew install poppler` (macOS) or `apt-get install poppler-utils` (Linux/Docker).",
        );
      }
      throw new Error(`Failed to render page ${pageNum} via pdftoppm: ${err.message}`);
    }

    const dirEntries = await readdir(absOutDir);
    const tmpBase = basename(tmpPrefix);
    const produced = dirEntries.find((f) => f.startsWith(`${tmpBase}-`) && f.endsWith(".png"));
    if (!produced) {
      throw new Error(`pdftoppm did not produce a PNG for page ${pageNum}.`);
    }

    const padded = String(pageNum).padStart(Math.max(2, String(totalPages).length), "0");
    const finalPath = join(absOutDir, `${stem}-page-${padded}.png`);
    await rm(finalPath, { force: true });
    await rename(join(absOutDir, produced), finalPath);
    rendered.push({ pageNumber: pageNum, imagePath: finalPath });
  }

  return {
    inputPath: absInput,
    outputDir: absOutDir,
    dpi,
    pageCount: totalPages,
    rendered,
  };
}
