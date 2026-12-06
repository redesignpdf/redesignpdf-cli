import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface OcrWord {
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  confidence: number;
}

export interface OcrResult {
  engine: "tesseract-cli" | "tesseract.js";
  words: OcrWord[];
  fullText: string;
}

function parseTesseractTsv(tsv: string): OcrWord[] {
  const lines = tsv.split(/\r?\n/);
  const words: OcrWord[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split("\t");
    if (cols.length < 12) continue;
    const level = Number(cols[0]);
    if (level !== 5) continue;
    const left = Number(cols[6]);
    const top = Number(cols[7]);
    const width = Number(cols[8]);
    const height = Number(cols[9]);
    const confidence = Number(cols[10]);
    const text = cols.slice(11).join("\t").trim();
    if (!text || !Number.isFinite(left) || !Number.isFinite(top) || width <= 0 || height <= 0) continue;
    if (Number.isFinite(confidence) && confidence < 15) continue;
    words.push({ text, left, top, width, height, confidence: Number.isFinite(confidence) ? confidence : 0 });
  }
  return words;
}

async function tryNativeTesseract(pngBuffer: Buffer, lang: string): Promise<OcrResult | null> {
  const workDir = await mkdtemp(join(tmpdir(), "redesignpdf-ocr-"));
  const imgPath = join(workDir, "page.png");
  try {
    await writeFile(imgPath, pngBuffer);
    const { stdout } = await execFileAsync(
      "tesseract",
      [imgPath, "stdout", "-l", lang, "--oem", "1", "--psm", "3", "tsv"],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    const words = parseTesseractTsv(stdout);
    return {
      engine: "tesseract-cli",
      words,
      fullText: words.map((w) => w.text).join(" "),
    };
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === "ENOENT") return null;
    // Fallback to tesseract.js if language data is missing locally
    return null;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

export async function recognizeImageWords(
  pngBuffer: Buffer,
  options: { lang?: string } = {},
): Promise<OcrResult> {
  const lang = (options.lang || "eng").trim() || "eng";
  const nativeResult = await tryNativeTesseract(pngBuffer, lang);
  if (nativeResult) return nativeResult;

  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker(lang);
  try {
    const ret = await worker.recognize(pngBuffer, {}, { blocks: true, text: true });
    const words: OcrWord[] = [];
    for (const block of ret.data.blocks ?? []) {
      for (const paragraph of block.paragraphs ?? []) {
        for (const line of paragraph.lines ?? []) {
          for (const word of line.words ?? []) {
            const text = (word.text || "").trim();
            if (!text) continue;
            const left = word.bbox.x0;
            const top = word.bbox.y0;
            const width = Math.max(1, word.bbox.x1 - word.bbox.x0);
            const height = Math.max(1, word.bbox.y1 - word.bbox.y0);
            words.push({
              text,
              left,
              top,
              width,
              height,
              confidence: Number(word.confidence ?? 0),
            });
          }
        }
      }
    }
    return {
      engine: "tesseract.js",
      words,
      fullText: words.map((w) => w.text).join(" ") || (ret.data.text || "").trim(),
    };
  } finally {
    await worker.terminate();
  }
}
