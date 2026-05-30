/**
 * Per-row evaluator. Takes an AST + a row accessor (name → Cell) and returns a
 * Cell. NEVER throws: a type error or bad operand becomes an `unparsed` cell
 * (carrying a reason), null propagates as null. This is what lets filter/derive
 * preserve conservation — a row never vanishes because an expression failed.
 *
 * Three-valued logic, made explicit:
 *   - unparsed operand → unparsed result (the failure is carried forward)
 *   - null operand     → null result (except isnull/coalesce, which inspect)
 */

import {
  ARITHMETIC_OPS,
  BOOLEAN_OPS,
  COMPARISON_OPS,
  type BinaryOp,
  type Expr,
} from "./ast.js";
import {
  type Cell,
  type CellValue,
  NULL_CELL,
  isDateValue,
  unparsedCell,
  valueCell,
} from "../core/table.js";
import { getFunction } from "./functions.js";

export type RowAccessor = (name: string) => Cell;

export function evalExpr(e: Expr, row: RowAccessor): Cell {
  switch (e.kind) {
    case "lit":
      return valueCell(e.value);
    case "col":
      return row(e.name);
    case "unary":
      return evalUnary(e.op, evalExpr(e.operand, row));
    case "call":
      return evalCall(e.name, e.args.map((a) => evalExpr(a, row)));
    case "binary":
      return evalBinary(e.op, e, row);
  }
}

function evalCall(name: string, args: Cell[]): Cell {
  const fn = getFunction(name);
  if (!fn) return unparsedCell(name, `unknown function "${name}"`);
  if (args.length < fn.minArgs || args.length > fn.maxArgs) {
    return unparsedCell(name, `${name}() called with ${args.length} args`);
  }
  return fn.apply(args);
}

function evalUnary(op: "-" | "not", v: Cell): Cell {
  if (op === "not") {
    if (v.kind === "unparsed") return v;
    if (v.kind === "null") return NULL_CELL;
    if (typeof v.v === "boolean") return valueCell(!v.v);
    return unparsedCell(stringify(v.v), "not expects a boolean");
  }
  // unary minus
  if (v.kind === "unparsed") return v;
  if (v.kind === "null") return NULL_CELL;
  if (typeof v.v === "number") return valueCell(-v.v);
  return unparsedCell(stringify(v.v), "minus expects a number");
}

function evalBinary(op: BinaryOp, e: Expr & { kind: "binary" }, row: RowAccessor): Cell {
  if (BOOLEAN_OPS.has(op)) return evalBoolean(op, e, row);
  const left = evalExpr(e.left, row);
  const right = evalExpr(e.right, row);
  if (ARITHMETIC_OPS.has(op)) return evalArithmetic(op, left, right);
  if (COMPARISON_OPS.has(op)) return evalComparison(op, left, right);
  return unparsedCell(op, `unhandled operator "${op}"`);
}

/** Boolean ops with short-circuit + three-valued logic. */
function evalBoolean(op: BinaryOp, e: Expr & { kind: "binary" }, row: RowAccessor): Cell {
  const left = evalExpr(e.left, row);
  if (op === "and") {
    if (isFalse(left)) return valueCell(false); // short-circuit
    const right = evalExpr(e.right, row);
    if (isFalse(right)) return valueCell(false);
    const bad = firstBad(left, right);
    if (bad) return bad;
    return valueCell(true);
  }
  // or
  if (isTrue(left)) return valueCell(true); // short-circuit
  const right = evalExpr(e.right, row);
  if (isTrue(right)) return valueCell(true);
  const bad = firstBad(left, right);
  if (bad) return bad;
  return valueCell(false);
}

function isTrue(c: Cell): boolean {
  return c.kind === "value" && c.v === true;
}
function isFalse(c: Cell): boolean {
  return c.kind === "value" && c.v === false;
}
/** Return the first unparsed/null/non-boolean problem cell, or undefined. */
function firstBad(...cells: Cell[]): Cell | undefined {
  for (const c of cells) {
    if (c.kind === "unparsed") return c;
  }
  for (const c of cells) {
    if (c.kind === "null") return NULL_CELL;
  }
  for (const c of cells) {
    if (c.kind === "value" && typeof c.v !== "boolean") {
      return unparsedCell(stringify(c.v), "boolean operator expects boolean operands");
    }
  }
  return undefined;
}

function evalArithmetic(op: BinaryOp, left: Cell, right: Cell): Cell {
  const bad = propagateBad(left, right);
  if (bad) return bad;
  const a = numericOrBad(left);
  if (a.bad) return a.bad;
  const b = numericOrBad(right);
  if (b.bad) return b.bad;
  switch (op) {
    case "+":
      return valueCell(a.n + b.n);
    case "-":
      return valueCell(a.n - b.n);
    case "*":
      return valueCell(a.n * b.n);
    case "/":
      if (b.n === 0) return unparsedCell(`${a.n}/0`, "division by zero");
      return valueCell(a.n / b.n);
    case "%":
      if (b.n === 0) return unparsedCell(`${a.n}%0`, "modulo by zero");
      return valueCell(a.n % b.n);
    default:
      return unparsedCell(op, `unhandled arithmetic op "${op}"`);
  }
}

function evalComparison(op: BinaryOp, left: Cell, right: Cell): Cell {
  const bad = propagateBad(left, right);
  if (bad) return bad;
  // both are value cells here
  const lv = (left as { v: CellValue }).v;
  const rv = (right as { v: CellValue }).v;
  if (op === "=" || op === "!=") {
    const eq = valuesEqual(lv, rv);
    return valueCell(op === "=" ? eq : !eq);
  }
  const cmp = compareValues(lv, rv);
  if (cmp === undefined) {
    return unparsedCell(`${stringify(lv)} ${op} ${stringify(rv)}`, "operands are not comparable");
  }
  switch (op) {
    case "<":
      return valueCell(cmp < 0);
    case "<=":
      return valueCell(cmp <= 0);
    case ">":
      return valueCell(cmp > 0);
    case ">=":
      return valueCell(cmp >= 0);
    default:
      return unparsedCell(op, `unhandled comparison op "${op}"`);
  }
}

/** If either operand is unparsed → that unparsed; else if either null → null. */
function propagateBad(left: Cell, right: Cell): Cell | undefined {
  if (left.kind === "unparsed") return left;
  if (right.kind === "unparsed") return right;
  if (left.kind === "null" || right.kind === "null") return NULL_CELL;
  return undefined;
}

function numericOrBad(c: Cell): { n: number; bad?: undefined } | { n: 0; bad: Cell } {
  if (c.kind === "value" && typeof c.v === "number") return { n: c.v };
  return { n: 0, bad: unparsedCell(c.kind === "value" ? stringify(c.v) : "", "expected a number") };
}

function valuesEqual(a: CellValue, b: CellValue): boolean {
  if (isDateValue(a) && isDateValue(b)) return a.epochMs === b.epochMs;
  if (isDateValue(a) || isDateValue(b)) return false;
  return a === b;
}

/** -1 / 0 / 1, or undefined if the two values are not order-comparable. */
function compareValues(a: CellValue, b: CellValue): number | undefined {
  if (typeof a === "number" && typeof b === "number") return Math.sign(a - b);
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  if (isDateValue(a) && isDateValue(b)) return Math.sign(a.epochMs - b.epochMs);
  if (typeof a === "boolean" && typeof b === "boolean") return Math.sign(Number(a) - Number(b));
  return undefined;
}

function stringify(v: CellValue): string {
  if (isDateValue(v)) return new Date(v.epochMs).toISOString();
  return String(v);
}
