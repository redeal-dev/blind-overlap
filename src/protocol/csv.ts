/** Bounded RFC 4180 CSV import, pasted-text column detection, and formula-safe CSV export. */
import type { PresetId } from "./normalize";

export const MAX_CSV_BYTES = 5 * 1024 * 1024;
const COMMON_HEADERS = ["domain", "domains", "website", "url", "email", "emails", "company", "name"];
const PRESET_HEADERS: Record<PresetId, string[]> = {
  domains: ["domain", "domains", "website", "url"],
  emails: ["email", "emails"],
  exact: ["company", "name"],
};

const stripBom = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

/** RFC 4180 parser: BOM strip, CRLF/LF, quoted fields with `""` escapes and embedded newlines. */
export function parseCsv(text: string): string[][] {
  text = stripBom(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let quoted = false;
  let i = 0;

  const pushField = () => {
    row.push(field);
    field = "";
    quoted = false;
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        field += ch;
        i++;
      }
    } else if (ch === '"' && field === "" && !quoted) {
      inQuotes = true;
      quoted = true;
      i++;
    } else if (ch === ",") {
      pushField();
      i++;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      pushRow();
      i++;
    } else {
      field += ch;
      i++;
    }
  }
  if (inQuotes) throw new Error("Unterminated quoted CSV field.");
  if (field !== "" || row.length > 0 || quoted) pushRow();
  while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell === "")) rows.pop();
  return rows;
}

export interface CsvFileLike {
  name: string;
  size: number;
  text(): Promise<string>;
}

/** Rejects files larger than 5 MiB before reading them into memory. */
export async function readCsvFile(file: CsvFileLike): Promise<{ name: string; rows: string[][] }> {
  if (file.size > MAX_CSV_BYTES) throw new Error("CSV file is larger than the 5 MiB limit.");
  return { name: file.name, rows: parseCsv(await file.text()) };
}

/** Pre-selects header + column from common column names (preset-specific matches win). */
export function detectCsvHeader(rows: string[][], presetId: PresetId): { header: boolean; column: number } {
  const first = rows.find((r) => r.some((c) => c.trim() !== ""));
  if (!first) return { header: false, column: 0 };
  const cells = first.map((c) => c.trim().toLowerCase());
  for (const word of [...PRESET_HEADERS[presetId], ...COMMON_HEADERS]) {
    const idx = cells.indexOf(word);
    if (idx >= 0) return { header: true, column: idx };
  }
  return { header: false, column: 0 };
}

export interface InputTable {
  rows: string[][];
  isTable: boolean;
}

function plainLines(text: string): string[][] {
  const lines = text.split(/\r\n|\n|\r/);
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((line) => [line]);
}

/**
 * Pasted text: strips leading UTF-8 BOM, splits TSV on tabs, and splits commas only on >= 2
 * non-empty rows when row 0 has >= 2 cells matching a known header or (preset != exact) all
 * non-empty rows have identical column count >= 2.
 */
export function parsePastedText(text: string, presetId: PresetId): InputTable {
  text = stripBom(text);
  const lines = plainLines(text);
  if (lines.length === 0) return { rows: [], isTable: false };
  if (text.includes("\t")) {
    const rows = text.split(/\r\n|\n|\r/);
    while (rows.length > 0 && rows[rows.length - 1] === "") rows.pop();
    return { rows: rows.map((line) => line.split("\t")), isTable: true };
  }
  let tentative: string[][];
  try {
    tentative = parseCsv(text);
  } catch {
    return { rows: lines, isTable: false };
  }
  const nonEmpty = tentative.filter((r) => r.some((c) => c.trim() !== ""));
  const headerHit =
    nonEmpty.length >= 2 &&
    nonEmpty[0].length >= 2 &&
    nonEmpty[0].some((c) => COMMON_HEADERS.includes(c.trim().toLowerCase()));
  const cols = nonEmpty[0]?.length ?? 0;
  const uniform = nonEmpty.length >= 2 && cols >= 2 && nonEmpty.every((r) => r.length === cols);
  if (headerHit || (presetId !== "exact" && uniform)) return { rows: tentative, isTable: true };
  return { rows: lines, isTable: false };
}

/** Drops the first non-empty row when it is a header, then selects the chosen column. */
export function extractColumn(rows: string[][], header: boolean, column: number): string[] {
  let start = 0;
  if (header) start = rows.findIndex((r) => r.some((c) => c.trim() !== "")) + 1;
  return rows.slice(start).map((r) => (column < r.length ? r[column] : ""));
}

/** Formula-injection guard + RFC 4180 quoting for one CSV cell. */
export function escapeCsvCell(value: string): string {
  let cell = value;
  if (/^[\t\r\n]/.test(cell) || /^[=+\-@]/.test(cell.trimStart())) cell = "'" + cell;
  if (/[",\r\n]/.test(cell)) cell = '"' + cell.replace(/"/g, '""') + '"';
  return cell;
}

export function toCsv(rows: string[][]): string {
  return rows.map((r) => r.map(escapeCsvCell).join(",")).join("\r\n") + "\r\n";
}
