import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { PDFArray, PDFDocument, PDFName } from "pdf-lib";

export interface PageInspection {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  textChars: number;
  hasText: boolean;
}

export interface PdfInspectionResult {
  filePath: string;
  fileSizeBytes: number;
  pageCount: number;
  hasTextLayer: boolean;
  suspectedScanned: boolean;
  formFieldCount: number;
  annotationPageCount: number;
  totalTextChars: number;
  textPreview: string;
  pages: PageInspection[];
}

export async function extractPdfTextByPage(pdfBytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBytes),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await loadingTask.promise;
  try {
    const texts: string[] = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const joined = content.items
        .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      texts.push(joined);
      page.cleanup();
    }
    return texts;
  } finally {
    await doc.destroy();
  }
}

export async function inspectPdf(inputPath: string): Promise<PdfInspectionResult> {
  const absPath = resolve(inputPath);
  const [fileStats, rawBytes] = await Promise.all([stat(absPath), readFile(absPath)]);
  const pdfDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
  const pdfPages = pdfDoc.getPages();

  let formFieldCount = 0;
  try {
    formFieldCount = pdfDoc.getForm().getFields().length;
  } catch {
    formFieldCount = 0;
  }

  let annotationPageCount = 0;
  for (const page of pdfPages) {
    const rawAnnots = page.node.get(PDFName.of("Annots"));
    if (!rawAnnots) continue;
    const resolvedAnnots = pdfDoc.context.lookup(rawAnnots);
    if (resolvedAnnots instanceof PDFArray && resolvedAnnots.size() > 0) {
      annotationPageCount += 1;
    }
  }

  const pageTexts = await extractPdfTextByPage(rawBytes);
  const pages: PageInspection[] = pdfPages.map((page, index) => {
    const { width, height } = page.getSize();
    const text = pageTexts[index] ?? "";
    return {
      pageNumber: index + 1,
      widthPt: Math.round(width * 100) / 100,
      heightPt: Math.round(height * 100) / 100,
      textChars: text.length,
      hasText: text.length >= 10,
    };
  });

  const totalTextChars = pages.reduce((sum, p) => sum + p.textChars, 0);
  const pagesWithText = pages.filter((p) => p.hasText).length;
  const hasTextLayer = totalTextChars >= 10;
  const suspectedScanned = pages.length > 0 && pagesWithText / pages.length < 0.5;
  const textPreview = pageTexts.filter(Boolean).join(" ").slice(0, 200);

  return {
    filePath: absPath,
    fileSizeBytes: fileStats.size,
    pageCount: pages.length,
    hasTextLayer,
    suspectedScanned,
    formFieldCount,
    annotationPageCount,
    totalTextChars,
    textPreview,
    pages,
  };
}
