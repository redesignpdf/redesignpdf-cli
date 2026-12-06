import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { PDFDocument, PDFName } from "pdf-lib";
import { assemblePdf } from "./assemble.js";
import { darkenScanBuffer, darkModeBuffer, deskewBuffer } from "./imageOps.js";
import { renderPdfPages } from "./render.js";

export interface OfflineTransformResult {
  inputPath: string;
  outputPath: string;
  pageCount: number;
  dpi?: number;
  details: Record<string, unknown>;
}

async function runPerPageRasterTransform(
  inputPath: string,
  outputPath: string,
  dpi: number,
  searchable: boolean | undefined,
  transform: (buf: Buffer, pageNumber: number) => Promise<{ buffer: Buffer; meta?: Record<string, unknown> }>,
): Promise<OfflineTransformResult> {
  const absIn = resolve(inputPath);
  const absOut = resolve(outputPath);
  const workDir = await mkdtemp(join(tmpdir(), "redesignpdf-work-"));

  try {
    const rendered = await renderPdfPages(absIn, { dpi, outputDir: join(workDir, "in") });
    const outDir = join(workDir, "out");
    await mkdir(outDir, { recursive: true });
    const outImages: string[] = [];
    const perPageMeta: Array<Record<string, unknown>> = [];

    for (const item of rendered.rendered) {
      const srcBuf = await readFile(item.imagePath);
      const { buffer, meta } = await transform(srcBuf, item.pageNumber);
      const dstPath = join(outDir, `page-${item.pageNumber}.png`);
      await writeFile(dstPath, buffer);
      outImages.push(dstPath);
      if (meta) perPageMeta.push({ pageNumber: item.pageNumber, ...meta });
    }

    const assembled = await assemblePdf({
      images: outImages,
      outputPath: absOut,
      basePdfPath: absIn,
      replacePages: rendered.rendered.map((r) => r.pageNumber).join(","),
      searchable,
      dpi,
    });

    return {
      inputPath: absIn,
      outputPath: absOut,
      pageCount: assembled.pageCount,
      dpi,
      details: {
        searchable: assembled.searchable,
        ocrWordCount: assembled.ocrWordCount,
        ...(perPageMeta.length > 0 ? { pages: perPageMeta } : {}),
      },
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export async function darkenPdf(
  inputPath: string,
  outputPath: string,
  options: { dpi?: number; strength?: number; preserveStamps?: boolean; searchable?: boolean } = {},
): Promise<OfflineTransformResult> {
  return runPerPageRasterTransform(
    inputPath,
    outputPath,
    options.dpi ?? 200,
    options.searchable,
    async (buf) => ({
      buffer: await darkenScanBuffer(buf, {
        strength: options.strength ?? 1.0,
        preserveStamps: options.preserveStamps ?? true,
      }),
    }),
  );
}

export async function darkModePdf(
  inputPath: string,
  outputPath: string,
  options: { dpi?: number; preserveColor?: boolean; searchable?: boolean } = {},
): Promise<OfflineTransformResult> {
  return runPerPageRasterTransform(
    inputPath,
    outputPath,
    options.dpi ?? 200,
    options.searchable,
    async (buf) => ({
      buffer: await darkModeBuffer(buf, {
        preserveColor: options.preserveColor ?? true,
      }),
    }),
  );
}

export async function deskewPdf(
  inputPath: string,
  outputPath: string,
  options: { dpi?: number; maxAngle?: number; searchable?: boolean } = {},
): Promise<OfflineTransformResult> {
  return runPerPageRasterTransform(
    inputPath,
    outputPath,
    options.dpi ?? 200,
    options.searchable,
    async (buf) => {
      const { buffer, detectedAngle } = await deskewBuffer(buf, { maxAngle: options.maxAngle ?? 15 });
      return { buffer, meta: { detectedAngle } };
    },
  );
}

export async function flattenPdf(
  inputPath: string,
  outputPath: string,
): Promise<OfflineTransformResult> {
  const absIn = resolve(inputPath);
  const absOut = resolve(outputPath);
  await mkdir(dirname(absOut), { recursive: true });

  const rawBytes = await readFile(absIn);
  const pdfDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });

  let flattenedFields = 0;
  try {
    const form = pdfDoc.getForm();
    const fields = form.getFields();
    flattenedFields = fields.length;
    if (flattenedFields > 0) {
      form.flatten();
    }
  } catch {
    // Document has no AcroForm
  }

  let strippedAnnotationPages = 0;
  for (const page of pdfDoc.getPages()) {
    const annots = page.node.get(PDFName.of("Annots"));
    if (annots) {
      page.node.delete(PDFName.of("Annots"));
      strippedAnnotationPages += 1;
    }
  }

  const outBytes = await pdfDoc.save();
  await writeFile(absOut, outBytes);

  return {
    inputPath: absIn,
    outputPath: absOut,
    pageCount: pdfDoc.getPageCount(),
    details: {
      flattenedFields,
      strippedAnnotationPages,
    },
  };
}
