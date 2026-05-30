/**
 * Static type inference over an expression + schema. Runs INSIDE
 * propagateSchema (before any data), so a formula's output type and a filter's
 * boolean-ness are known at design time. It ALSO reports problems (missing
 * column refs, bad arity) so the engine can validate the whole chain before it
 * runs — the pre-run validation the spine promises.
 *
 * Honest unknown propagation (plan): any operand of type `unknown` makes an
 * arithmetic result `unknown`. We do NOT pretend to know a type we can't.
 */

import {
  ARITHMETIC_OPS,
  BOOLEAN_OPS,
  COMPARISON_OPS,
  type Expr,
  exprToString,
} from "./ast.js";
import type { ColumnType, Schema } from "../core/schema.js";
import { findField } from "../core/schema.js";
import { getFunction } from "./functions.js";
import type { SchemaProblem } from "../core/node.js";

export interface InferResult {
  type: ColumnType;
  problems: SchemaProblem[];
}

const NUMBER: ColumnType = { t: "number" };
const STRING: ColumnType = { t: "string" };
const BOOLEAN: ColumnType = { t: "boolean" };
const UNKNOWN: ColumnType = { t: "unknown" };

export function inferType(expr: Expr, schema: Schema, inputIndex = 0): InferResult {
  const problems: SchemaProblem[] = [];
  const type = infer(expr, schema, inputIndex, problems);
  return { type, problems };
}

function infer(
  expr: Expr,
  schema: Schema,
  inputIndex: number,
  problems: SchemaProblem[],
): ColumnType {
  switch (expr.kind) {
    case "lit":
      if (typeof expr.value === "number") return NUMBER;
      if (typeof expr.value === "boolean") return BOOLEAN;
      return STRING;

    case "col": {
      const field = findField(schema, expr.name);
      if (field) return field.type;
      // Not in the known fields. If the schema is partially-known, the column
      // MIGHT appear at runtime → type unknown, no problem reported. If fully
      // known, the column genuinely does not exist → a design-time problem.
      if (schema.known) {
        problems.push({
          input: inputIndex,
          code: "missing-column",
          message: `column "${expr.name}" does not exist in the input schema`,
        });
      }
      return UNKNOWN;
    }

    case "unary": {
      const t = infer(expr.operand, schema, inputIndex, problems);
      if (expr.op === "not") return BOOLEAN;
      return t.t === "unknown" ? UNKNOWN : NUMBER; // unary minus
    }

    case "call": {
      const fn = getFunction(expr.name);
      const argTypes = expr.args.map((a) => infer(a, schema, inputIndex, problems));
      if (!fn) {
        problems.push({
          input: inputIndex,
          code: "unknown-function",
          message: `unknown function "${expr.name}"`,
        });
        return UNKNOWN;
      }
      if (expr.args.length < fn.minArgs || expr.args.length > fn.maxArgs) {
        problems.push({
          input: inputIndex,
          code: "bad-arity",
          message: `${expr.name}() expects ${fn.minArgs}..${fn.maxArgs} args, got ${expr.args.length}`,
        });
      }
      return fn.returnType(argTypes);
    }

    case "binary": {
      const lt = infer(expr.left, schema, inputIndex, problems);
      const rt = infer(expr.right, schema, inputIndex, problems);
      if (BOOLEAN_OPS.has(expr.op)) return BOOLEAN;
      if (COMPARISON_OPS.has(expr.op)) return BOOLEAN;
      if (ARITHMETIC_OPS.has(expr.op)) {
        // honest unknown propagation
        if (lt.t === "unknown" || rt.t === "unknown") return UNKNOWN;
        return NUMBER;
      }
      return UNKNOWN;
    }
  }
}

/**
 * Validate that an expression is usable as a boolean condition (for filter).
 * Returns problems for missing columns AND for a statically non-boolean type.
 * An `unknown` type is tolerated (partial schema) — the row-level evaluator
 * still enforces boolean-ness at runtime, conserving rows on mismatch.
 */
export function validateBoolean(
  expr: Expr,
  schema: Schema,
  inputIndex = 0,
): SchemaProblem[] {
  const { type, problems } = inferType(expr, schema, inputIndex);
  if (type.t !== "boolean" && type.t !== "unknown") {
    problems.push({
      input: inputIndex,
      code: "not-boolean",
      message: `condition "${exprToString(expr)}" has type ${type.t}, expected boolean`,
    });
  }
  return problems;
}
