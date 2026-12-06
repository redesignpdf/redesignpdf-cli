/**
 * Parse a 1-based page specification like "1,3-5" or "all" into sorted unique
 * 1-based page numbers within [1, totalPages].
 */
export function parsePageSpec(spec: string | undefined, totalPages: number): number[] {
  if (totalPages <= 0) return [];
  if (!spec || spec.trim() === "" || spec.trim().toLowerCase() === "all") {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const pages = new Set<number>();
  for (const part of spec.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(trimmed);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start < 1 || end < start || end > totalPages) {
        throw new Error(`Invalid page range "${trimmed}" for a ${totalPages}-page PDF.`);
      }
      for (let p = start; p <= end; p += 1) pages.add(p);
      continue;
    }
    if (/^\d+$/.test(trimmed)) {
      const page = Number(trimmed);
      if (page < 1 || page > totalPages) {
        throw new Error(`Page ${page} is out of bounds for a ${totalPages}-page PDF.`);
      }
      pages.add(page);
      continue;
    }
    throw new Error(`Invalid page selector "${trimmed}". Use formats like "1,2" or "1-3,5".`);
  }

  const sorted = [...pages].sort((a, b) => a - b);
  if (sorted.length === 0) {
    throw new Error("No pages selected.");
  }
  return sorted;
}
