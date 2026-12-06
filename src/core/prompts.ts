/**
 * Clean, open-source base redesign prompt for BYOK image-edit models.
 * Deliberately concise and model-agnostic — users can customize freely via `--style`.
 */
export function buildOpenSourceRedesignPrompt(style: string): string {
  const cleanStyle = style.trim() || "clean modern executive layout with crisp typography and balanced whitespace";
  return [
    "Redesign this document page visually according to the requested style while preserving every word, number, date, table figure, and factual detail accurately.",
    `Target visual style: ${cleanStyle}.`,
    "Requirements:",
    "- Keep all original text content legible and spelled accurately with zero garbled characters.",
    "- Maintain clear visual hierarchy, clean margins, aligned columns/tables, and high print readability.",
    "- Preserve important logos, charts, or official stamps without distorting their meaning.",
    "- Output a full-bleed, crisp, high-resolution document page image ready to re-assemble into a PDF.",
  ].join("\n");
}
