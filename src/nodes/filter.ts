/**
 * Filter — keep rows where a boolean condition holds. Schema effect: NONE
 * (rows change, columns untouched). Conservation: kept + dropped = input,
 * shown resolving (SPEC §3b Tier 1).
 *
 * A row is kept ONLY if the condition evaluates to value `true`. A condition
 * that comes out null or unparsed (e.g. because an operand was unparsed) does
 * NOT keep the row — it is counted in `dropped`, so conservation still balances
 * and the unparsed value is never silently treated as a match.
 */

import type { Schema } from "../core/schema.js";
import { type Cell, type Column, InMemoryTable, type Table } from "../core/table.js";
import type { ExecContext, Node, NodeResult, SchemaResult } from "../core/node.js";
import { makeConservation, type Warning } from "../core/integrity.js";
import { parse } from "../expr/parser.js";
import type { Expr } from "../expr/ast.js";
import { evalExpr, type RowAccessor } from "../expr/eval.js";
import { validateBoolean } from "../expr/infer.js";

export interface FilterParams {
  /** The condition expression, as written (e.g. `region = "EMEA" and amount > 100`). */
  condition: string;
}

export class FilterNode implements Node<FilterParams> {
  readonly kind = "filter";
  readonly version = "1.0.0";
  readonly params: FilterParams;
  private readonly expr: Expr;

  constructor(params: FilterParams) {
    this.params = params;
    this.expr = parse(params.condition);
  }

  propagateSchema(inputs: Schema[]): SchemaResult {
    const input = inputs[0];
    if (inputs.length !== 1 || !input) {
      return {
        schema: { known: true, fields: [] },
        problems: [{ input: null, code: "arity", message: "filter takes exactly 1 input" }],
      };
    }
    const problems = validateBoolean(this.expr, input, 0);
    // schema effect: none — output schema is the input schema unchanged.
    return { schema: input, problems };
  }

  execute(inputs: Table[], _ctx: ExecContext): NodeResult {
    const input = inputs[0];
    if (!input) throw new Error("filter: missing input table");

    const rowCount = input.rowCount;
    const cols = input.columns;
    const keptIndices: number[] = [];

    for (let i = 0; i < rowCount; i++) {
      const accessor: RowAccessor = (name) => {
        const col = input.column(name);
        return col ? (col.cells[i] as Cell) : { kind: "null" };
      };
      const result = evalExpr(this.expr, accessor);
      if (result.kind === "value" && result.v === true) keptIndices.push(i);
    }

    const outColumns: Column[] = cols.map((c) => ({
      name: c.name,
      type: c.type,
      cells: keptIndices.map((i) => c.cells[i] as Cell),
    }));

    const kept = keptIndices.length;
    const dropped = rowCount - kept;
    const table = new InMemoryTable(input.schema, outColumns);

    const warnings: Warning[] = [];
    // Surprise heuristic: a filter that keeps nothing from a non-empty input is
    // worth flagging (SPEC §3b: flag surprising balances).
    const surprising = rowCount > 0 && kept === 0;
    if (surprising) {
      warnings.push({
        code: "filter-kept-none",
        message: `condition "${this.params.condition}" kept 0 of ${rowCount.toLocaleString("en-US")} rows`,
      });
    }

    const conservation = makeConservation({
      rowsIn: rowCount,
      terms: [
        { label: "kept", count: kept },
        { label: "dropped", count: dropped },
      ],
      rowsOut: kept,
      relation: "terms-sum-to-in",
      surprising,
      ...(surprising ? { surpriseReason: "kept 0 rows" } : {}),
    });

    return { table, integrity: { conservation, warnings } };
  }
}
