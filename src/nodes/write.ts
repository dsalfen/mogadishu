/**
 * Write delimited text — terminal node. Serializes the table to text via
 * ctx.io. Schema effect: none (terminal; passes its input schema through so the
 * written table is still inspectable as a checkpoint). Conservation: every input
 * row is written — rows-written = rows-out, shown resolving.
 *
 * Fidelity rule: an `unparsed` cell is written back as its ORIGINAL raw text,
 * and a `null` cell as empty. The tool never invents or loses a value on the way
 * out — what couldn't be parsed leaves exactly as it came in.
 */

import type { Schema } from "../core/schema.js";
import { type Cell, type CellValue, isDateValue, type Table } from "../core/table.js";
import type { ExecContext, Node, NodeResult, SchemaResult } from "../core/node.js";
import { makeConservation, type Warning } from "../core/integrity.js";

export interface WriteParams {
  path: string;
  delimiter: string;
  hasHeader: boolean;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatValue(v: CellValue): string {
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return String(v);
  if (isDateValue(v)) {
    const d = new Date(v.epochMs);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  }
  return String(v);
}

function cellToText(cell: Cell): string {
  switch (cell.kind) {
    case "null":
      return "";
    case "unparsed":
      return cell.raw; // preserve the original bytes exactly
    case "value":
      return formatValue(cell.v);
  }
}

function quoteIfNeeded(s: string, delimiter: string): string {
  if (s.includes(delimiter) || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export class WriteNode implements Node<WriteParams> {
  readonly kind = "write-delimited";
  readonly version = "1.0.0";
  readonly params: WriteParams;

  constructor(params: WriteParams) {
    this.params = params;
  }

  /** Terminal node: pass the input schema through (so its output is still an
   *  inspectable checkpoint), but it has no downstream consumer. */
  propagateSchema(inputs: Schema[]): SchemaResult {
    const input = inputs[0];
    if (inputs.length !== 1 || !input) {
      return {
        schema: { known: true, fields: [] },
        problems: [{ input: null, code: "arity", message: "write takes exactly 1 input" }],
      };
    }
    return { schema: input, problems: [] };
  }

  execute(inputs: Table[], ctx: ExecContext): NodeResult {
    const input = inputs[0];
    if (!input) throw new Error("write: missing input table");

    const delim = this.params.delimiter;
    const lines: string[] = [];

    if (this.params.hasHeader) {
      lines.push(input.columns.map((c) => quoteIfNeeded(c.name, delim)).join(delim));
    }
    for (let i = 0; i < input.rowCount; i++) {
      const cells = input.row(i);
      lines.push(cells.map((cell) => quoteIfNeeded(cellToText(cell), delim)).join(delim));
    }
    // Trailing newline for POSIX-friendliness; deterministic.
    const text = lines.join("\n") + (lines.length > 0 ? "\n" : "");
    ctx.io.writeText(this.params.path, text);

    const warnings: Warning[] = [];
    const rowCount = input.rowCount;
    const conservation = makeConservation({
      rowsIn: rowCount,
      terms: [{ label: "written", count: rowCount }],
      rowsOut: rowCount,
      relation: "terms-sum-to-out",
    });

    // The write node passes the table through unchanged so it remains an
    // inspectable checkpoint (step-back = cursor move over materialized output).
    return { table: input, integrity: { conservation, warnings } };
  }
}
