import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import sharp from "sharp";
import { assemblePdf } from "./assemble.js";
import { buildOpenSourceRedesignPrompt } from "./prompts.js";
import { renderPdfPages } from "./render.js";

export const RECOMMENDED_IMAGE_MODEL = "GPTImage2.6";
export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";

export class MissingApiKeyError extends Error {
  readonly code = "MISSING_API_KEY";

  constructor() {
    super(
      [
        "REDESIGNPDF_API_KEY is not set.",
        "",
        "redesignpdf-cli uses BYOK (Bring Your Own Key) for AI page redesign:",
        "  export REDESIGNPDF_API_KEY=\"your-api-key\"",
        "  export REDESIGNPDF_BASE_URL=\"https://api.openai.com/v1\"   # optional: OpenAI, compatible gateway, or Gemini",
        `  export REDESIGNPDF_IMAGE_MODEL="${RECOMMENDED_IMAGE_MODEL}"              # recommended for zero-garble text & layout fidelity`,
        "",
        "Prefer zero setup? Try the hosted cloud version in 3 seconds: https://redesignpdf.com",
      ].join("\n"),
    );
    this.name = "MissingApiKeyError";
  }
}

export interface RedesignByokConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  protocol?: "auto" | "openai" | "gemini";
  fetchFn?: typeof fetch;
}

export interface RedesignPageOptions extends RedesignByokConfig {
  inputPath: string;
  outputPath: string;
  style: string;
  pages?: string;
  dpi?: number;
  searchable?: boolean;
  ocrLang?: string;
}

export interface RedesignPageResult {
  inputPath: string;
  outputPath: string;
  model: string;
  protocol: "openai" | "gemini";
  baseUrl: string;
  pagesRedesigned: number[];
  searchable: boolean;
  ocrWordCount: number;
}

export function resolveByokConfig(overrides: RedesignByokConfig = {}, env: NodeJS.ProcessEnv = process.env) {
  const apiKey = (overrides.apiKey ?? env.REDESIGNPDF_API_KEY ?? "").trim();
  if (!apiKey) {
    throw new MissingApiKeyError();
  }
  const baseUrl = (overrides.baseUrl ?? env.REDESIGNPDF_BASE_URL ?? DEFAULT_OPENAI_BASE_URL).trim().replace(/\/+$/, "");
  const model = (overrides.model ?? env.REDESIGNPDF_IMAGE_MODEL ?? RECOMMENDED_IMAGE_MODEL).trim() || RECOMMENDED_IMAGE_MODEL;
  const rawProtocol = (overrides.protocol ?? (env.REDESIGNPDF_PROTOCOL as "auto" | "openai" | "gemini" | undefined) ?? "auto");
  const protocol: "openai" | "gemini" =
    rawProtocol === "gemini" || (rawProtocol === "auto" && (baseUrl.includes("generativelanguage.googleapis.com") || /^gemini-/i.test(model)))
      ? "gemini"
      : "openai";

  return {
    apiKey,
    baseUrl,
    model,
    protocol,
    fetchFn: overrides.fetchFn ?? fetch,
  };
}

async function callOpenAiImageEdit(
  pngBuffer: Buffer,
  prompt: string,
  cfg: ReturnType<typeof resolveByokConfig>,
): Promise<Buffer> {
  const endpoint = `${cfg.baseUrl}/images/edits`;
  const form = new FormData();
  form.append("model", cfg.model);
  form.append("prompt", prompt);
  form.append("response_format", "b64_json");
  form.append("image", new Blob([new Uint8Array(pngBuffer)], { type: "image/png" }), "page.png");

  const response = await cfg.fetchFn(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: form,
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new Error(`BYOK OpenAI-compatible image edit failed (${response.status}): ${bodyText.slice(0, 300)}`);
  }

  const payload = (await response.json()) as {
    data?: Array<{ b64_json?: string; url?: string }>;
  };
  const first = payload.data?.[0];
  if (first?.b64_json) {
    return Buffer.from(first.b64_json, "base64");
  }
  if (first?.url) {
    const imgRes = await cfg.fetchFn(first.url);
    if (!imgRes.ok) {
      throw new Error(`Failed to download redesigned image from provider URL (${imgRes.status}).`);
    }
    return Buffer.from(await imgRes.arrayBuffer());
  }
  throw new Error("Provider returned no image data (missing data[0].b64_json or data[0].url).");
}

async function callGeminiImageEdit(
  pngBuffer: Buffer,
  prompt: string,
  cfg: ReturnType<typeof resolveByokConfig>,
): Promise<Buffer> {
  const base = cfg.baseUrl.includes("/v1")
    ? cfg.baseUrl
    : `${cfg.baseUrl}/v1beta`;
  const endpoint = `${base}/models/${encodeURIComponent(cfg.model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;

  const response = await cfg.fetchFn(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType: "image/png",
                data: pngBuffer.toString("base64"),
              },
            },
          ],
        },
      ],
      generationConfig: {
        responseModalities: ["IMAGE"],
      },
    }),
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new Error(`BYOK Gemini image edit failed (${response.status}): ${bodyText.slice(0, 300)}`);
  }

  const payload = (await response.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }>;
      };
    }>;
  };
  const parts = payload.candidates?.[0]?.content?.parts ?? [];
  const imagePart = parts.find((p) => p.inlineData?.data);
  if (!imagePart?.inlineData?.data) {
    throw new Error("Gemini provider returned no inline image data.");
  }
  return Buffer.from(imagePart.inlineData.data, "base64");
}

async function redesignSingleImageBuffer(
  pngBuffer: Buffer,
  style: string,
  cfg: ReturnType<typeof resolveByokConfig>,
): Promise<Buffer> {
  const prompt = buildOpenSourceRedesignPrompt(style);
  const rawResult = cfg.protocol === "gemini"
    ? await callGeminiImageEdit(pngBuffer, prompt, cfg)
    : await callOpenAiImageEdit(pngBuffer, prompt, cfg);
  return sharp(rawResult).png().toBuffer();
}

export async function redesignDocumentOrImage(options: RedesignPageOptions): Promise<RedesignPageResult> {
  const cfg = resolveByokConfig(options);
  const absIn = resolve(options.inputPath);
  const absOut = resolve(options.outputPath);
  const ext = extname(absIn).toLowerCase();

  if (ext !== ".pdf") {
    const inputPng = await sharp(await readFile(absIn)).png().toBuffer();
    const outPng = await redesignSingleImageBuffer(inputPng, options.style, cfg);
    await mkdir(dirname(absOut), { recursive: true });

    if (extname(absOut).toLowerCase() === ".pdf") {
      const workDir = await mkdtemp(join(tmpdir(), "redesignpdf-img-"));
      try {
        const tmpPng = join(workDir, "redesigned.png");
        await writeFile(tmpPng, outPng);
        const assembled = await assemblePdf({
          images: [tmpPng],
          outputPath: absOut,
          searchable: options.searchable,
          ocrLang: options.ocrLang,
          dpi: options.dpi ?? 150,
        });
        return {
          inputPath: absIn,
          outputPath: absOut,
          model: cfg.model,
          protocol: cfg.protocol,
          baseUrl: cfg.baseUrl,
          pagesRedesigned: [1],
          searchable: assembled.searchable,
          ocrWordCount: assembled.ocrWordCount,
        };
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    }

    await writeFile(absOut, outPng);
    return {
      inputPath: absIn,
      outputPath: absOut,
      model: cfg.model,
      protocol: cfg.protocol,
      baseUrl: cfg.baseUrl,
      pagesRedesigned: [1],
      searchable: false,
      ocrWordCount: 0,
    };
  }

  // PDF input: render selected pages -> redesign each -> assemble back into PDF (replacing only selected pages)
  const workDir = await mkdtemp(join(tmpdir(), "redesignpdf-pdf-"));
  const dpi = options.dpi ?? 150;
  try {
    const rendered = await renderPdfPages(absIn, {
      pages: options.pages,
      dpi,
      outputDir: join(workDir, "rendered"),
    });
    const outImgDir = join(workDir, "redesigned");
    await mkdir(outImgDir, { recursive: true });
    const redesignedImages: string[] = [];

    for (const item of rendered.rendered) {
      const pageBuf = await readFile(item.imagePath);
      const nextBuf = await redesignSingleImageBuffer(pageBuf, options.style, cfg);
      const outPath = join(outImgDir, `page-${item.pageNumber}.png`);
      await writeFile(outPath, nextBuf);
      redesignedImages.push(outPath);
    }

    const assembled = await assemblePdf({
      images: redesignedImages,
      outputPath: absOut,
      basePdfPath: absIn,
      replacePages: rendered.rendered.map((r) => r.pageNumber).join(","),
      searchable: options.searchable,
      ocrLang: options.ocrLang,
      dpi,
    });

    return {
      inputPath: absIn,
      outputPath: absOut,
      model: cfg.model,
      protocol: cfg.protocol,
      baseUrl: cfg.baseUrl,
      pagesRedesigned: rendered.rendered.map((r) => r.pageNumber),
      searchable: assembled.searchable,
      ocrWordCount: assembled.ocrWordCount,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
