import { parse } from "csv-parse/sync";
import { newContactSchema, type NewContact } from "../contacts/schema.js";

export const MAX_BYTES = 200 * 1024;
export const MAX_ROWS = 500;

// Includes blank lines. Stops a file of newlines from stalling the server.
const MAX_LINES = 2000;

const REQUIRED = ["name", "email"];
const KNOWN = [...REQUIRED, "company", "role"] as const;

/** A problem with the whole file, safe to show to the user. */
export class CsvError extends Error {}

export type ParsedRow = { row: number; name: string; email: string; company: string; role: string } & (
  | { status: "valid"; contact: NewContact; errors: [] }
  | { status: "invalid"; errors: string[] }
  | { status: "duplicate_in_file"; errors: string[] }
);

function readRecords(file: Buffer): string[][] {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(file); // also strips the BOM Excel adds
  } catch {
    throw new CsvError('The file is not UTF-8 text. In Excel, save it as "CSV UTF-8".');
  }
  if (text.includes("\0")) throw new CsvError("This does not look like a CSV text file.");

  let records: string[][];
  try {
    // Blank lines are kept as records so row numbers match a spreadsheet.
    records = parse(text, {
      relax_column_count: true,
      max_record_size: 10_000,
      record_delimiter: ["\r\n", "\n", "\r"], // hand-edited files often mix these
      to: MAX_LINES + 1,
    }) as string[][];
  } catch {
    throw new CsvError("The file could not be read. Check for an unclosed or misplaced quote.");
  }
  if (records.length > MAX_LINES) throw new CsvError(`The file has more than ${MAX_LINES} lines.`);
  return records;
}

/** Turns a file into checked rows. Pure: it never touches the database. */
export function parseContactsCsv(file: Buffer): { rows: ParsedRow[]; ignoredColumns: string[] } {
  const [header, ...records] = readRecords(file);
  const columns = (header ?? []).map((column) => column.trim().toLowerCase());

  if (columns.every((column) => column === "")) throw new CsvError("The file is empty or has no header row.");
  const missing = REQUIRED.filter((column) => !columns.includes(column));
  if (missing.length) {
    throw new CsvError(`Missing column: ${missing.join(", ")}. The first row must be comma-separated headings.`);
  }
  const repeated = KNOWN.find((known) => columns.indexOf(known) !== columns.lastIndexOf(known));
  if (repeated) throw new CsvError(`The column "${repeated}" appears more than once.`);

  const firstSeen = new Map<string, number>();
  const rows: ParsedRow[] = [];

  records.forEach((record, index) => {
    if (record.every((value) => value.trim() === "")) return;
    if (rows.length === MAX_ROWS) throw new CsvError(`A file can hold at most ${MAX_ROWS} contacts.`);

    const row = index + 2; // 1-based, after the header
    const value = (column: string) => record[columns.indexOf(column)]?.trim() ?? "";
    const raw = { name: value("name"), email: value("email"), company: value("company"), role: value("role") };

    // A stray comma shifts values into the wrong columns, so do not guess.
    if (record.length !== columns.length) {
      const error = `Expected ${columns.length} values but found ${record.length}. Check for an unquoted comma.`;
      rows.push({ row, ...raw, status: "invalid", errors: [error] });
      return;
    }
    const result = newContactSchema.safeParse(raw);
    if (!result.success) {
      const errors = result.error.issues.map((issue) => `${String(issue.path[0])}: ${issue.message}`);
      rows.push({ row, ...raw, status: "invalid", errors });
      return;
    }
    const earlier = firstSeen.get(result.data.email);
    if (earlier !== undefined) {
      rows.push({ row, ...result.data, status: "duplicate_in_file", errors: [`Same email as row ${earlier}`] });
      return;
    }
    firstSeen.set(result.data.email, row);
    rows.push({ row, ...result.data, status: "valid", contact: result.data, errors: [] });
  });

  if (rows.length === 0) throw new CsvError("The file has a header row but no contacts.");
  return { rows, ignoredColumns: columns.filter((c) => c && !(KNOWN as readonly string[]).includes(c)) };
}
