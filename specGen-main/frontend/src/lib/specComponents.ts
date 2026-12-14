import type { ImageMarker, SpecComponent } from "./types";

const DETAIL_HEADINGS = ["detail de la feature", "feature details"];

function plain(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[*_`]/g, "")
    .trim()
    .toLowerCase();
}

function cells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return inner.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, "|").replace(/[*_`]/g, "").trim());
}

/**
 * The rows of the components table (« Détail de la feature » / « Feature details »): ID, Figma component
 * and type. These IDs are the numbers placed on the screenshot.
 */
export function readSpecComponents(markdown: string): SpecComponent[] {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => /^#{2,3}\s/.test(line) && DETAIL_HEADINGS.includes(plain(line.replace(/^#+\s*/, ""))));
  if (start === -1) return [];
  const components: SpecComponent[] = [];
  const seen = new Set<string>();
  let inTable = false;
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,3}\s/.test(line)) break;
    if (!line.trim().startsWith("|")) {
      if (inTable) break;
      continue;
    }
    if (!inTable) {
      inTable = true; // header row
      continue;
    }
    const row = cells(line);
    if (row.every((cell) => /^:?-+:?$/.test(cell) || !cell)) continue; // separator
    const id = row[0] ?? "";
    if (!id || id === "-" || seen.has(id)) continue;
    seen.add(id);
    components.push({ id, label: id.replace(/^#\s*/, ""), name: row[1] ?? "", type: row[2] ?? "" });
  }
  return components;
}

/** Markers whose component still exists in the table (a regenerated or edited spec may drop some). */
export function markersFor(markers: ImageMarker[] | undefined, components: SpecComponent[]): ImageMarker[] {
  if (!markers?.length) return [];
  const ids = new Set(components.map((component) => component.id));
  return markers.filter((marker) => ids.has(marker.id));
}
