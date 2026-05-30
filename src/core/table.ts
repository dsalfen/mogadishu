/**
 * Table — the ONE data type that flows on every wire (tabular core, SPEC §3).
 *
 * Column-major: the model is "typed columns", which makes per-column
 * conservation checks (Tier 2, later) and the formula/derive node natural.
 * Row inspection is a cheap derived view (`row(i)`, `head(n)`).
 *
 * `Table` is an INTERFACE. The in-memory impl is here; a future chunked/spilled
 * impl can satisfy the same interface without the engine knowing (SPEC §3:
 * under-the-hood spilling is allowed only if batch semantics are preserved).
 */

import type { ColumnType, Schema } from "./schema.js";

/** JSON-serializable date so the wire stays portable (no live Date objects). */
export interface DateValue {
  epochMs: number;
  tz?: string;
}

export type CellValue = string | number | boolean | DateValue;

/**
 * A Cell. A failed parse is a DISTINCT, inspectable value — NEVER null and
 * NEVER a thrown error (plan TRIPWIRE). The raw text and the reason are kept
 * so the failure is auditable and reversible.
 */
export type Cell =
  | { kind: "value"; v: CellValue }
  | { kind: "null" }
  | { kind: "unparsed"; raw: string; reason: string };

export const NULL_CELL: Cell = { kind: "null" };

export function valueCell(v: CellValue): Cell {
  return { kind: "value", v };
}

export function unparsedCell(raw: string, reason: string): Cell {
  return { kind: "unparsed", raw, reason };
}

export function isDateValue(v: CellValue): v is DateValue {
  return typeof v === "object" && v !== null && "epochMs" in v;
}

export interface Column {
  name: string;
  type: ColumnType;
  cells: Cell[];
}

export interface Table {
  readonly schema: Schema;
  readonly columns: Column[];
  readonly rowCount: number;
  /** One row as an array of cells, in column order. */
  row(i: number): Cell[];
  /** First n rows (for inspection / preview later). */
  head(n: number): Cell[][];
  /** A column by name, or undefined. */
  column(name: string): Column | undefined;
}

/**
 * In-memory Table. Validates the column-major invariant: every column has the
 * same length, and that length is rowCount.
 */
export class InMemoryTable implements Table {
  readonly schema: Schema;
  readonly columns: Column[];
  readonly rowCount: number;
  private readonly byName: Map<string, Column>;

  constructor(schema: Schema, columns: Column[]) {
    this.schema = schema;
    this.columns = columns;
    this.rowCount = columns.length > 0 ? (columns[0]?.cells.length ?? 0) : 0;
    for (const c of columns) {
      if (c.cells.length !== this.rowCount) {
        throw new Error(
          `Table invariant violated: column "${c.name}" has ${c.cells.length} cells, expected ${this.rowCount}`,
        );
      }
    }
    this.byName = new Map(columns.map((c) => [c.name, c]));
  }

  row(i: number): Cell[] {
    if (i < 0 || i >= this.rowCount) {
      throw new Error(`row index ${i} out of range [0, ${this.rowCount})`);
    }
    return this.columns.map((c) => c.cells[i] as Cell);
  }

  head(n: number): Cell[][] {
    const out: Cell[][] = [];
    const limit = Math.min(n, this.rowCount);
    for (let i = 0; i < limit; i++) out.push(this.row(i));
    return out;
  }

  column(name: string): Column | undefined {
    return this.byName.get(name);
  }
}

/** True if a row (any column) contains an unparsed cell. */
export function rowHasUnparsed(table: Table, i: number): boolean {
  return table.row(i).some((c) => c.kind === "unparsed");
}
