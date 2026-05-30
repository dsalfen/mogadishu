/**
 * Derive / formula — add ONE computed column. Schema effect: ADDS a column with
 * a statically-inferred type (known before data, SPEC §6a). Rows untouched, so
 * conservation is pure passthrough: in === out, shown resolving.
 *
 * The new column's value is computed per row by the shared expression evaluator.
 * Unparsed/null operands flow through to an unparsed/null result — the row is
 * never dropped, and a failed computation is inspectable, not hidden.
 */

import type { ColumnType, Field, Schema } from "../core/schema.js";
import { findField } from "../core/schema.js";
import { type Cell, type Column, InMemoryTable, type Table } from "../core/table.js";
import type { ExecContext, Node, NodeResult, SchemaProblem, SchemaResult } from "../core/node.js";
import { makeConservation, type Warning } from "../core/integrity.js";
import { parse } from "../expr/parser.js";
import type { Expr } from "../expr/ast.js";
import { evalExpr, type RowAccessor } from "../expr/eval.js";
import { inferType } from "../expr/infer.js";

export interface DeriveParams {
  /** Name of the new column. */
  name: string;
  /** The expression, as written (e.g. `round(amount * 1.08, 2)`). */
  expression: string;
}

export class DeriveNode implements Node<DeriveParams> {
  readonly kind = "derive";
  readonly version = "1.0.0";
  readonly params: DeriveParams;
  private readonly expr: Expr;

  constructor(params: DeriveParams) {
    this.params = params;
    this.expr = parse(params.expression);
  }

  propagateSchema(inputs: Schema[]): SchemaResult {
    const input = inputs[0];
    if (inputs.length !== 1 || !input) {
      return {
        schema: { known: true, fields: [] },
        problems: [{ input: null, code: "arity", message: "derive takes exactly 1 input" }],
      };
    }

    const { type, problems } = inferType(this.expr, input, 0);
    const allProblems: SchemaProblem[] = [...problems];

    if (findField(input, this.params.name)) {
      allProblems.push({
        input: 0,
        code: "duplicate-column",
        message: `column "${this.params.name}" already exists; derive adds a new column`,
      });
    }

    const newField: Field = { name: this.params.name, type };
    const outFields = [...input.fields, newField];
    const outSchema: Schema = input.known
      ? { known: true, fields: outFields }
      : { known: false, fields: outFields, openColumns: "dynamic", ...(input.note ? { note: input.note } : {}) };

    return { schema: outSchema, problems: allProblems };
  }

  execute(inputs: Table[], _ctx: ExecContext): NodeResult {
    const input = inputs[0];
    if (!input) throw new Error("derive: missing input table");

    const rowCount = input.rowCount;
    // Infer the static type so the new column carries an honest ColumnType.
    const inferred: ColumnType = inferType(this.expr, input.schema, 0).type;

    const newCells: Cell[] = new Array(rowCount);
    for (let i = 0; i < rowCount; i++) {
      const accessor: RowAccessor = (name) => {
        const col = input.column(name);
        return col ? (col.cells[i] as Cell) : { kind: "null" };
      };
      newCells[i] = evalExpr(this.expr, accessor);
    }

    const newColumn: Column = { name: this.params.name, type: inferred, cells: newCells };
    const outColumns: Column[] = [...input.columns, newColumn];
    const outSchema = this.propagateSchema([input.schema]).schema;
    const table = new InMemoryTable(outSchema, outColumns);

    const warnings: Warning[] = [];

    const conservation = makeConservation({
      rowsIn: rowCount,
      terms: [{ label: "unchanged", count: rowCount }],
      rowsOut: rowCount,
      relation: "terms-sum-to-in",
    });

    return { table, integrity: { conservation, warnings } };
  }
}
