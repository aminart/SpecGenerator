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

interface ComponentTable {
  lines: string[];
  /** Index of the header row; rows follow its separator. */
  header: number;
  columns: number;
  /** Index of each data row, with its cells. */
  rows: { index: number; cells: string[] }[];
  /** Index of the line after the table. */
  end: number;
}

/** The components table (« Détail de la feature » / « Feature details ») and where its lines are. */
function componentTable(markdown: string): ComponentTable | null {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => /^#{2,3}\s/.test(line) && DETAIL_HEADINGS.includes(plain(line.replace(/^#+\s*/, ""))));
  if (start === -1) return null;
  let header = -1;
  const rows: ComponentTable["rows"] = [];
  let index = start + 1;
  for (; index < lines.length; index++) {
    const line = lines[index];
    if (/^#{1,3}\s/.test(line)) break;
    if (!line.trim().startsWith("|")) {
      if (header !== -1) break;
      continue;
    }
    if (header === -1) {
      header = index;
      continue;
    }
    const row = cells(line);
    if (row.every((cell) => /^:?-+:?$/.test(cell) || !cell)) continue; // separator
    rows.push({ index, cells: row });
  }
  if (header === -1) return null;
  return { lines, header, columns: cells(lines[header]).length, rows, end: index };
}

/**
 * The rows of the components table (« Détail de la feature » / « Feature details »): ID, Figma component
 * and type. These IDs are the numbers placed on the screenshot.
 */
export function readSpecComponents(markdown: string): SpecComponent[] {
  const table = componentTable(markdown);
  if (!table) return [];
  const components: SpecComponent[] = [];
  const seen = new Set<string>();
  for (const { cells: row } of table.rows) {
    const id = row[0] ?? "";
    if (!id || id === "-" || seen.has(id)) continue;
    seen.add(id);
    components.push({ id, label: id.replace(/^#\s*/, ""), name: row[1] ?? "", type: row[2] ?? "" });
  }
  return components;
}

/** The ID after the last one of the table, in the same form (« #4 » → « #5 », « C2 » → « C3 »). */
export function nextComponentId(components: SpecComponent[]): string {
  let prefix = "#";
  let highest = 0;
  for (const component of components) {
    const match = /^(.*?)(\d+)$/.exec(component.id);
    if (!match) continue;
    if (Number(match[2]) >= highest) {
      highest = Number(match[2]);
      prefix = match[1];
    }
  }
  return `${prefix}${highest + 1}`;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ").trim() || "-";
}

const TO_COMPLETE = { fr: "À compléter", en: "To be completed" };
const LOW_CONFIDENCE = { fr: "Faible", en: "Low" };

/**
 * Adds a row to the components table for an element the generation missed; the cells the user did not give
 * say « À compléter », and the confidence is low until they are filled in. Null when the spec has no such table.
 */
export function addSpecComponent(markdown: string, name: string, type: string, language: "fr" | "en"): { markdown: string; id: string } | null {
  const table = componentTable(markdown);
  if (!table) return null;
  const id = nextComponentId(readSpecComponents(markdown));
  const values = [id, name, type];
  const row = Array.from({ length: table.columns }, (_, column) =>
    column < values.length ? escapeCell(values[column]) : column === table.columns - 1 && table.columns >= 6 ? LOW_CONFIDENCE[language] : TO_COMPLETE[language],
  );
  const last = table.rows.length ? table.rows[table.rows.length - 1].index : table.header + 1;
  const lines = [...table.lines];
  lines.splice(last + 1, 0, `| ${row.join(" | ")} |`);
  return { markdown: lines.join("\n"), id };
}

/** Removes the rows of this component from the components table. */
export function removeSpecComponent(markdown: string, id: string): string {
  const table = componentTable(markdown);
  if (!table) return markdown;
  const drop = new Set(table.rows.filter((row) => row.cells[0] === id).map((row) => row.index));
  return table.lines.filter((_, index) => !drop.has(index)).join("\n");
}

/** Markers whose component still exists in the table (a regenerated or edited spec may drop some). */
export function markersFor(markers: ImageMarker[] | undefined, components: SpecComponent[]): ImageMarker[] {
  if (!markers?.length) return [];
  const ids = new Set(components.map((component) => component.id));
  return markers.filter((marker) => ids.has(marker.id));
}
