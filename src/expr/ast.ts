/**
 * Expression AST — the single, small, non-developer-readable expression form
 * shared by filter (an expression expected to be boolean) and formula/derive
 * (an expression of inferred type). One AST → the two nodes cannot drift.
 *
 * This is NOT a general programming language: literals, column refs, arithmetic,
 * comparison, boolean words (and/or/not), and a tiny function registry. No
 * loops, no assignment, no lambdas (SPEC §3: flow-description, not general code).
 */

export type BinaryOp =
  // arithmetic
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  // comparison (note: "=", not "==")
  | "="
  | "!="
  | "<"
  | "<="
  | ">"
  | ">="
  // boolean
  | "and"
  | "or";

export type UnaryOp = "-" | "not";

export type Expr =
  | { kind: "lit"; value: number | string | boolean }
  | { kind: "col"; name: string }
  | { kind: "binary"; op: BinaryOp; left: Expr; right: Expr }
  | { kind: "unary"; op: UnaryOp; operand: Expr }
  | { kind: "call"; name: string; args: Expr[] };

export const ARITHMETIC_OPS = new Set<BinaryOp>(["+", "-", "*", "/", "%"]);
export const COMPARISON_OPS = new Set<BinaryOp>(["=", "!=", "<", "<=", ">", ">="]);
export const BOOLEAN_OPS = new Set<BinaryOp>(["and", "or"]);

/** Render an expression back to source-ish text (for run-log / debugging). */
export function exprToString(e: Expr): string {
  switch (e.kind) {
    case "lit":
      return typeof e.value === "string" ? JSON.stringify(e.value) : String(e.value);
    case "col":
      return /^[A-Za-z_][A-Za-z0-9_]*$/.test(e.name) ? e.name : `[${e.name}]`;
    case "unary":
      return e.op === "not" ? `not ${exprToString(e.operand)}` : `-${exprToString(e.operand)}`;
    case "binary":
      return `(${exprToString(e.left)} ${e.op} ${exprToString(e.right)})`;
    case "call":
      return `${e.name}(${e.args.map(exprToString).join(", ")})`;
  }
}

/** Collect every column name referenced anywhere in the expression. */
export function collectColumnRefs(e: Expr, out: Set<string> = new Set()): Set<string> {
  switch (e.kind) {
    case "col":
      out.add(e.name);
      break;
    case "unary":
      collectColumnRefs(e.operand, out);
      break;
    case "binary":
      collectColumnRefs(e.left, out);
      collectColumnRefs(e.right, out);
      break;
    case "call":
      for (const a of e.args) collectColumnRefs(a, out);
      break;
    case "lit":
      break;
  }
  return out;
}
