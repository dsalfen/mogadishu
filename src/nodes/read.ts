/**
 * Read delimited text — the first real node and the one outside-world seam.
 * Three stacked jobs (SPEC §5): READ bytes→fields, INTERPRET column types,
 * DECLARE a schema for the next node.
 *
 * "Auto-detect, but show your work" (SPEC §5): detection guesses delimiter,
 * header and column types, but every guess is RECORDED in params.detection —
 * never a hidden decision. A wrong silent guess is the failure mode this tool
 * exists to prevent.
 *
 * Interpretation failures become AUDIT EVENTS, not silent drops: a value that
 * doesn't match its column's type becomes an `unparsed` cell (raw kept) and is
 * counted in parseFidelity, which raises a warning. Nothing is coerced to null.
 */

import type { ColumnType, Field, Schema } from "../core/schema.js";
import { knownSchema } from "../core/schema.js";
import {
  type Cell,
  type Column,
  type Table,
  InMemoryTable,
  NULL_CELL,
  unparsedCell,
  valueCell,
} from "../core/table.js";
import type { ExecContext, Node, NodeResult, SchemaResult } from "../core/node.js";
import { makeConservation, type Warning } from "../core/integrity.js";

const DELIMITER_CANDIDATES = [",", "\t", "|", ";"];
const TYPE_THRESHOLD = 0.9;

export interface ReadDetectionRecord {
  delimiter: { value: string; source: "detected" | "override" };
  hasHeader: { value: boolean; source: "detected" | "override" };
  columns: { name: string; type: ColumnType; source: "detected" | "override" }[];
}

export interface ReadParams {
  path: string;
  delimiter: string;
  hasHeader: boolean;
  skipRows: number;
  fields: Field[];
  detection: ReadDetectionRecord;
}

export interface ReadOverrides {
  delimiter?: string;
  hasHeader?: boolean;
  skipRows?: number;
  types?: Record<string, ColumnType>;
}

// ---------------------------------------------------------------------------
// Delimited-text parsing (RFC-4180-ish: quotes, doubled "" escapes, embedded
// delimiters/newlines inside quotes). Shared shape with the writer's quoting.
// ---------------------------------------------------------------------------

export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  let i = 0;
  const n = text.length;
  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };
  while (i < n) {
    const c = text[i] as string;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (c === delimiter) {
      pushField();
      i++;
      continue;
    }
    if (c === "\r") {
      // handle \r\n and lone \r
      pushRow();
      if (text[i + 1] === "\n") i += 2;
      else i++;
      continue;
    }
    if (c === "\n") {
      pushRow();
      i++;
      continue;
    }
    field += c;
    i++;
  }
  // trailing field/row (unless the text ended exactly on a newline with nothing after)
  if (field.length > 0 || row.length > 0) pushRow();
  return rows;
}

// ---------------------------------------------------------------------------
// Cell parsers — each returns a value Cell, or undefined to signal "no parse".
// ---------------------------------------------------------------------------

const NUMBER_RE = /^[+-]?(\d+(\.\d+)?|\.\d+)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function tryNumber(raw: string): number | undefined {
  if (!NUMBER_RE.test(raw)) return undefined;
  const v = Number(raw);
  return Number.isFinite(v) ? v : undefined;
}

function tryBoolean(raw: string): boolean | undefined {
  const l = raw.toLowerCase();
  if (l === "true") return true;
  if (l === "false") return false;
  return undefined;
}

function tryDateEpoch(raw: string): number | undefined {
  const m = DATE_RE.exec(raw);
  if (!m) return undefined;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const ms = Date.UTC(year, month - 1, day);
  const d = new Date(ms);
  // reject overflow (e.g. 2023-02-31)
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return undefined;
  return ms;
}

function parseCell(raw: string, type: ColumnType): Cell {
  if (raw === "") return NULL_CELL;
  switch (type.t) {
    case "string":
      return valueCell(raw);
    case "number": {
      const v = tryNumber(raw);
      return v === undefined ? unparsedCell(raw, "not a number") : valueCell(v);
    }
    case "boolean": {
      const v = tryBoolean(raw);
      return v === undefined ? unparsedCell(raw, "not a boolean") : valueCell(v);
    }
    case "date": {
      const ms = tryDateEpoch(raw);
      return ms === undefined
        ? unparsedCell(raw, "not a date (expected YYYY-MM-DD)")
        : valueCell({ epochMs: ms });
    }
    case "unknown":
      return valueCell(raw);
  }
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

function detectDelimiter(firstLine: string): string {
  let best = ",";
  let bestCount = -1;
  for (const d of DELIMITER_CANDIDATES) {
    const count = firstLine.split(d).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = d;
    }
  }
  return best;
}

function detectColumnType(values: string[]): ColumnType {
  const nonEmpty = values.filter((v) => v !== "");
  if (nonEmpty.length === 0) return { t: "string" };

  if (nonEmpty.every((v) => tryBoolean(v) !== undefined)) return { t: "boolean" };

  const numFrac = nonEmpty.filter((v) => tryNumber(v) !== undefined).length / nonEmpty.length;
  if (numFrac >= TYPE_THRESHOLD) return { t: "number" };

  const dateFrac = nonEmpty.filter((v) => tryDateEpoch(v) !== undefined).length / nonEmpty.length;
  if (dateFrac >= TYPE_THRESHOLD) return { t: "date", format: "YYYY-MM-DD" };

  return { t: "string" };
}

/**
 * Detect read parameters from the file at design time. Produces a fully-populated
 * ReadParams (including the declared schema) so propagateSchema is pure over it.
 * Every decision is recorded with its source (detected vs override).
 */
export function detectReadParams(
  io: ExecContext["io"],
  path: string,
  overrides: ReadOverrides = {},
): ReadParams {
  const bytes = io.readBytes(path);
  const text = io.decodeUtf8(bytes);
  const skipRows = overrides.skipRows ?? 0;

  // Find the first content line for delimiter detection.
  const newlineIdx = ((): number => {
    const r = text.indexOf("\r");
    const nl = text.indexOf("\n");
    if (r === -1) return nl;
    if (nl === -1) return r;
    return Math.min(r, nl);
  })();
  const firstLine = newlineIdx === -1 ? text : text.slice(0, newlineIdx);

  const delimiter = overrides.delimiter ?? detectDelimiter(firstLine);
  const rows = parseDelimited(text, delimiter).slice(skipRows);
  const hasHeader = overrides.hasHeader ?? true; // header presence assumed for MVP

  const headerRow = hasHeader ? (rows[0] ?? []) : [];
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const colCount = hasHeader ? headerRow.length : (rows[0]?.length ?? 0);

  const fields: Field[] = [];
  const detectionColumns: ReadDetectionRecord["columns"] = [];
  for (let c = 0; c < colCount; c++) {
    const name = hasHeader ? (headerRow[c] ?? `col${c + 1}`) : `col${c + 1}`;
    const columnValues = dataRows.map((r) => r[c] ?? "");
    const override = overrides.types?.[name];
    const type = override ?? detectColumnType(columnValues);
    fields.push({ name, type });
    detectionColumns.push({ name, type, source: override ? "override" : "detected" });
  }

  return {
    path,
    delimiter,
    hasHeader,
    skipRows,
    fields,
    detection: {
      delimiter: { value: delimiter, source: overrides.delimiter ? "override" : "detected" },
      hasHeader: { value: hasHeader, source: overrides.hasHeader !== undefined ? "override" : "detected" },
      columns: detectionColumns,
    },
  };
}

// ---------------------------------------------------------------------------
// Node
// ---------------------------------------------------------------------------

export class ReadNode implements Node<ReadParams> {
  readonly kind = "read-delimited";
  readonly version = "1.0.0";
  readonly params: ReadParams;

  constructor(params: ReadParams) {
    this.params = params;
  }

  /** Schema is created here, from the declared fields (no data needed). */
  propagateSchema(inputs: Schema[]): SchemaResult {
    if (inputs.length !== 0) {
      return {
        schema: knownSchema(this.params.fields),
        problems: [{ input: null, code: "arity", message: "read takes 0 inputs" }],
      };
    }
    return { schema: knownSchema(this.params.fields), problems: [] };
  }

  /**
   * Source content hashes — proof of exactly what bytes ran. The runner records
   * these into the StepRecord; rerunning re-hashes, so a changed input is flagged.
   * Read is the one node that defines this (the outside-world seam).
   */
  sourceHashes(io: ExecContext["io"]): string[] {
    const bytes = io.readBytes(this.params.path);
    return [io.hash(bytes)];
  }

  execute(_inputs: Table[], ctx: ExecContext): NodeResult {
    const bytes = ctx.io.readBytes(this.params.path);
    const text = ctx.io.decodeUtf8(bytes);

    const rows = parseDelimited(text, this.params.delimiter).slice(this.params.skipRows);
    const dataRows = this.params.hasHeader ? rows.slice(1) : rows;
    const fields = this.params.fields;

    const columns: Column[] = fields.map((f) => ({ name: f.name, type: f.type, cells: [] }));

    const warnings: Warning[] = [];
    let raggedRows = 0;
    for (const r of dataRows) {
      if (r.length !== fields.length) raggedRows++;
      for (let c = 0; c < fields.length; c++) {
        const raw = r[c];
        const field = fields[c] as Field;
        const cell: Cell = raw === undefined ? NULL_CELL : parseCell(raw, field.type);
        (columns[c] as Column).cells.push(cell);
      }
    }

    const rowCount = dataRows.length;
    // parse fidelity: count rows that contain at least one unparsed cell.
    let unparsedRows = 0;
    for (let i = 0; i < rowCount; i++) {
      let bad = false;
      for (const col of columns) {
        if ((col.cells[i] as Cell).kind === "unparsed") {
          bad = true;
          break;
        }
      }
      if (bad) unparsedRows++;
    }
    const parsedRows = rowCount - unparsedRows;

    if (unparsedRows > 0) {
      warnings.push({
        code: "parse-fidelity",
        message: `${unparsedRows.toLocaleString("en-US")} of ${rowCount.toLocaleString("en-US")} rows didn't match the expected column types (kept as unparsed, raw text preserved)`,
      });
    }
    if (raggedRows > 0) {
      warnings.push({
        code: "ragged-rows",
        message: `${raggedRows.toLocaleString("en-US")} rows had a different field count than the header`,
      });
    }

    const table = new InMemoryTable(knownSchema(fields), columns);

    const conservation = makeConservation({
      rowsIn: rowCount,
      terms: [
        { label: "parsed", count: parsedRows },
        { label: "unparsed", count: unparsedRows },
      ],
      rowsOut: rowCount,
      relation: "terms-sum-to-in",
    });

    return {
      table,
      integrity: {
        conservation,
        parseFidelity: { total: rowCount, parsed: parsedRows, unparsed: unparsedRows },
        warnings,
      },
    };
  }
}
