import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";
import sharp from "sharp";
import { recognizeImageWords } from "./ocr.js";
import { parsePageSpec } from "./pages.js";

export interface AssemblePdfOptions {
  images: string[];
  outputPath: string;
  basePdfPath?: string;
  replacePages?: string;
  searchable?: boolean;
  ocrLang?: string;
  dpi?: number;
}

export interface AssemblePdfResult {
  outputPath: string;
  pageCount: number;
  replacedPages: number[];
  searchable: boolean;
  ocrEngine?: "tesseract-cli" | "tesseract.js";
  ocrWordCount: number;
}

/**
 * Strip characters unsupported by Helvetica WinAnsi encoding so pdf-lib never
 * throws while embedding invisible searchable text layers.
 */
function toWinAnsiSafe(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u00A0/g, " ")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "")
    .trim();
}

async function drawInvisibleOcrLayer(
  page: PDFPage,
  font: PDFFont,
  pngBuffer: Buffer,
  imgWidth: number,
  imgHeight: number,
  ocrLang?: string,
): Promise<{ engine: "tesseract-cli" | "tesseract.js"; wordCount: number }> {
  const ocr = await recognizeImageWords(pngBuffer, { lang: ocrLang });
  const { width: pageW, height: pageH } = page.getSize();
  const scaleX = pageW / Math.max(1, imgWidth);
  const scaleY = pageH / Math.max(1, imgHeight);

  let drawn = 0;
  for (const word of ocr.words) {
    const safe = toWinAnsiSafe(word.text);
    if (!safe) continue;
    const x = Math.max(0, word.left * scaleX);
    const fontSize = Math.max(4, Math.min(72, word.height * scaleY * 0.85));
    const y = Math.max(0, pageH - (word.top + word.height) * scaleY);
    try {
      page.drawText(`${safe} `, {
        x,
        y,
        size: fontSize,
        font,
        color: rgb(0, 0, 0),
        opacity: 0,
      });
      drawn += 1;
    } catch {
      // Skip any unencodable glyph cleanly
    }
  }
  return { engine: ocr.engine, wordCount: drawn };
}

async function normalizeToPng(imagePath: string): Promise<{ png: Buffer; width: number; height: number }> {
  const raw = await readFile(resolve(imagePath));
  const { data, info } = await sharp(raw).png().toBuffer({ resolveWithObject: true });
  return { png: data, width: info.width, height: info.height };
}

export async function assemblePdf(options: AssemblePdfOptions): Promise<AssemblePdfResult> {
  if (!options.images || options.images.length === 0) {
    throw new Error("At least one image file is required to assemble a PDF.");
  }

  const absOut = resolve(options.outputPath);
  await mkdir(dirname(absOut), { recursive: true });
  const dpi = Math.max(72, Math.min(600, options.dpi ?? 150));

  let pdfDoc: PDFDocument;
  let replacedPages: number[] = [];

  if (options.basePdfPath) {
    const baseBytes = await readFile(resolve(options.basePdfPath));
    pdfDoc = await PDFDocument.load(baseBytes, { ignoreEncryption: true });
    const totalPages = pdfDoc.getPageCount();
    replacedPages = options.replacePages
      ? parsePageSpec(options.replacePages, totalPages)
      : options.images.map((_, i) => i + 1);
    if (replacedPages.length !== options.images.length) {
      throw new Error(
        `Image count (${options.images.length}) must match --replace-pages count (${replacedPages.length}).`,
      );
    }
  } else {
    pdfDoc = await PDFDocument.create();
  }

  const font = options.searchable ? await pdfDoc.embedFont(StandardFonts.Helvetica) : null;
  let ocrEngine: "tesseract-cli" | "tesseract.js" | undefined;
  let ocrWordCount = 0;

  if (options.basePdfPath) {
    for (let i = 0; i < replacedPages.length; i += 1) {
      const pageIndex = replacedPages[i] - 1;
      const existingPage = pdfDoc.getPage(pageIndex);
      const { width: origW, height: origH } = existingPage.getSize();
      const { png, width: imgW, height: imgH } = await normalizeToPng(options.images[i]);
      const embedded = await pdfDoc.embedPng(png);

      pdfDoc.removePage(pageIndex);
      const inserted = pdfDoc.insertPage(pageIndex, [origW, origH]);
      inserted.drawImage(embedded, { x: 0, y: 0, width: origW, height: origH });

      if (options.searchable && font) {
        const ocrStats = await drawInvisibleOcrLayer(inserted, font, png, imgW, imgH, options.ocrLang);
        ocrEngine = ocrStats.engine;
        ocrWordCount += ocrStats.wordCount;
      }
    }
  } else {
    for (const imgPath of options.images) {
      const { png, width: imgW, height: imgH } = await normalizeToPng(imgPath);
      const embedded = await pdfDoc.embedPng(png);
      const widthPt = (imgW * 72) / dpi;
      const heightPt = (imgH * 72) / dpi;
      const page = pdfDoc.addPage([widthPt, heightPt]);
      page.drawImage(embedded, { x: 0, y: 0, width: widthPt, height: heightPt });

      if (options.searchable && font) {
        const ocrStats = await drawInvisibleOcrLayer(page, font, png, imgW, imgH, options.ocrLang);
        ocrEngine = ocrStats.engine;
        ocrWordCount += ocrStats.wordCount;
      }
    }
  }

  const outBytes = await pdfDoc.save();
  await writeFile(absOut, outBytes);

  return {
    outputPath: absOut,
    pageCount: pdfDoc.getPageCount(),
    replacedPages,
    searchable: Boolean(options.searchable),
    ocrEngine,
    ocrWordCount,
  };
}
