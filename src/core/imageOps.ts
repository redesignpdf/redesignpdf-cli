import sharp from "sharp";

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Smart scan darkening:
 * - Whitens gray/aged paper background to crisp #FFFFFF
 * - Deepens faded black/gray ink using a configurable gamma curve
 * - Preserves colored stamps (red/blue/green seals) by detecting chroma/saturation
 */
export async function darkenScanBuffer(
  pngBuffer: Buffer,
  options: { strength?: number; preserveStamps?: boolean } = {},
): Promise<Buffer> {
  const strength = Math.max(0.4, Math.min(2.5, options.strength ?? 1.0));
  const preserveStamps = options.preserveStamps ?? true;

  const { data, info } = await sharp(pngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const out = Buffer.from(data);
  const gamma = 1 + 1.35 * strength;

  for (let i = 0; i < out.length; i += 4) {
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];

    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const chroma = maxC - minC;
    const sat = maxC > 0 ? chroma / maxC : 0;

    // Preserve colored stamps/marks (e.g., red official seals, blue ink signatures)
    if (preserveStamps && chroma >= 26 && sat >= 0.16) {
      // Gently enrich stamp saturation while keeping paper behind it clean
      const avg = (r + g + b) / 3;
      const boost = 1.12;
      out[i] = clampByte(avg + (r - avg) * boost);
      out[i + 1] = clampByte(avg + (g - avg) * boost);
      out[i + 2] = clampByte(avg + (b - avg) * boost);
      continue;
    }

    const luma = 0.299 * r + 0.587 * g + 0.114 * b;

    if (luma >= 210) {
      // Clean white paper
      out[i] = 255;
      out[i + 1] = 255;
      out[i + 2] = 255;
    } else if (luma >= 182) {
      // Smooth transition to avoid harsh halos around light text
      const t = (luma - 182) / (210 - 182);
      const target = Math.pow(luma / 210, gamma) * 210;
      const val = clampByte(target * (1 - t) + 255 * t);
      out[i] = val;
      out[i + 1] = val;
      out[i + 2] = val;
    } else {
      // Deepen faded dark/gray ink strokes
      const norm = Math.max(0, Math.min(1, luma / 205));
      const darkened = clampByte(Math.pow(norm, gamma) * 195);
      out[i] = darkened;
      out[i + 1] = darkened;
      out[i + 2] = darkened;
    }
  }

  return sharp(out, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

/**
 * Permanent eye-friendly dark mode:
 * - Maps neutral light paper to charcoal (#14171C) and dark text to crisp off-white (#EAEFF5)
 * - Preserves high-chroma photos, charts, and colored stamps without negative inversion
 */
export async function darkModeBuffer(
  pngBuffer: Buffer,
  options: { preserveColor?: boolean } = {},
): Promise<Buffer> {
  const preserveColor = options.preserveColor ?? true;
  const bgR = 20;
  const bgG = 23;
  const bgB = 28;
  const fgR = 234;
  const fgG = 239;
  const fgB = 245;

  const { data, info } = await sharp(pngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const out = Buffer.from(data);

  for (let i = 0; i < out.length; i += 4) {
    const r = out[i];
    const g = out[i + 1];
    const b = out[i + 2];

    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const chroma = maxC - minC;

    if (preserveColor && chroma >= 28) {
      // Keep natural colors for embedded images, charts, and stamps (slightly dimmed for night reading)
      out[i] = clampByte(r * 0.92);
      out[i + 1] = clampByte(g * 0.92);
      out[i + 2] = clampByte(b * 0.92);
      continue;
    }

    // Smooth luminance inversion onto comfortable charcoal background
    const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const inv = 1 - luma;
    out[i] = clampByte(bgR + inv * (fgR - bgR));
    out[i + 1] = clampByte(bgG + inv * (fgG - bgG));
    out[i + 2] = clampByte(bgB + inv * (fgB - bgB));
  }

  return sharp(out, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

function projectionScore(
  points: ReadonlyArray<{ x: number; y: number }>,
  angleDeg: number,
  bins: Int32Array,
  halfBins: number,
): number {
  bins.fill(0);
  const rad = (angleDeg * Math.PI) / 180;
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    const ry = Math.round(-p.x * sin + p.y * cos) + halfBins;
    if (ry >= 0 && ry < bins.length) bins[ry] += 1;
  }
  let score = 0;
  for (let i = 0; i < bins.length; i += 1) {
    const c = bins[i];
    score += c * c;
  }
  return score;
}

/**
 * Automatic skew detection using horizontal projection-profile variance maximization.
 * Positive returned angle means the page content is tilted clockwise and should
 * be rotated counter-clockwise by `-angle`.
 */
export async function detectSkewAngle(
  pngBuffer: Buffer,
  maxAngle = 15,
): Promise<{ angle: number; inkPixels: number }> {
  const bound = Math.max(1, Math.min(20, Math.abs(maxAngle)));
  const { data, info } = await sharp(pngBuffer)
    .resize({ width: 640, withoutEnlargement: true })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const cx = info.width / 2;
  const cy = info.height / 2;
  const points: Array<{ x: number; y: number }> = [];
  const step = Math.max(1, Math.floor((info.width * info.height) / 180_000));

  for (let y = 0; y < info.height; y += step) {
    const rowOffset = y * info.width;
    for (let x = 0; x < info.width; x += step) {
      if (data[rowOffset + x] < 175) {
        points.push({ x: x - cx, y: y - cy });
      }
    }
  }

  if (points.length < 30) {
    return { angle: 0, inkPixels: points.length };
  }

  const diag = Math.ceil(Math.hypot(info.width, info.height));
  const halfBins = Math.ceil(diag / 2) + 4;
  const bins = new Int32Array(halfBins * 2 + 1);

  let bestAngle = 0;
  let bestScore = -1;

  for (let a = -bound; a <= bound; a += 1.0) {
    const score = projectionScore(points, a, bins, halfBins);
    if (score > bestScore) {
      bestScore = score;
      bestAngle = a;
    }
  }

  const fineMin = Math.max(-bound, bestAngle - 1.2);
  const fineMax = Math.min(bound, bestAngle + 1.2);
  for (let a = fineMin; a <= fineMax + 1e-6; a += 0.2) {
    const score = projectionScore(points, a, bins, halfBins);
    if (score > bestScore) {
      bestScore = score;
      bestAngle = a;
    }
  }

  return {
    angle: Math.round(bestAngle * 10) / 10,
    inkPixels: points.length,
  };
}

export async function deskewBuffer(
  pngBuffer: Buffer,
  options: { maxAngle?: number } = {},
): Promise<{ buffer: Buffer; detectedAngle: number }> {
  const { angle } = await detectSkewAngle(pngBuffer, options.maxAngle ?? 15);
  if (Math.abs(angle) < 0.2) {
    return { buffer: pngBuffer, detectedAngle: 0 };
  }

  const rotated = await sharp(pngBuffer)
    .rotate(-angle, { background: { r: 255, g: 255, b: 255, alpha: 1 } })
    .png()
    .toBuffer();

  return { buffer: rotated, detectedAngle: angle };
}
