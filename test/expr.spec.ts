import { describe, it, expect } from "vitest";
import { parse, ParseError } from "../src/expr/parser.js";
import { evalExpr, type RowAccessor } from "../src/expr/eval.js";
import { inferType, validateBoolean } from "../src/expr/infer.js";
import { exprToString } from "../src/expr/ast.js";
import { knownSchema } from "../src/core/schema.js";
import { type Cell, valueCell, unparsedCell, NULL_CELL } from "../src/core/table.js";

const schema = knownSchema([
  { name: "amount", type: { t: "number" } },
  { name: "region", type: { t: "string" } },
  { name: "active", type: { t: "boolean" } },
]);

function rowFrom(cells: Record<string, Cell>): RowAccessor {
  return (name) => cells[name] ?? NULL_CELL;
}

describe("parser", () => {
  it("parses arithmetic with precedence", () => {
    const e = parse("amount * 1.08 + 2");
    expect(exprToString(e)).toBe("((amount * 1.08) + 2)");
  });

  it("parses boolean words and comparison with =", () => {
    const e = parse('region = "EMEA" and amount > 100');
    expect(exprToString(e)).toBe('((region = "EMEA") and (amount > 100))');
  });

  it("parses bracketed column names", () => {
    const e = parse("[order total] + 1");
    expect(exprToString(e)).toBe("([order total] + 1)");
  });

  it("rejects == with a helpful message (use =)", () => {
    expect(() => parse("amount == 1")).toThrow(ParseError);
    expect(() => parse("amount == 1")).toThrow(/use "="/);
  });

  it("parses function calls", () => {
    const e = parse("round(amount * 1.08, 2)");
    expect(e.kind).toBe("call");
  });
});

describe("evaluator (three-valued, never throws)", () => {
  it("computes arithmetic on numbers", () => {
    const e = parse("amount * 2 + 1");
    expect(evalExpr(e, rowFrom({ amount: valueCell(10) }))).toEqual(valueCell(21));
  });

  it("propagates unparsed through arithmetic (row is preserved, not lost)", () => {
    const e = parse("amount * 1.08");
    const bad = unparsedCell("12.x", "not a number");
    expect(evalExpr(e, rowFrom({ amount: bad }))).toEqual(bad);
  });

  it("propagates null through arithmetic", () => {
    const e = parse("amount + 1");
    expect(evalExpr(e, rowFrom({ amount: NULL_CELL }))).toEqual(NULL_CELL);
  });

  it("an unparsed operand never satisfies a comparison", () => {
    const e = parse("amount > 100");
    const r = evalExpr(e, rowFrom({ amount: unparsedCell("N/A", "not a number") }));
    expect(r.kind).not.toBe("value"); // not true → row will be dropped, not kept
  });

  it("and short-circuits to false without evaluating a bad right operand", () => {
    const e = parse('region = "EMEA" and amount > 100');
    const r = evalExpr(e, rowFrom({ region: valueCell("AMER"), amount: unparsedCell("N/A", "x") }));
    expect(r).toEqual(valueCell(false));
  });

  it("isnull inspects null/unparsed instead of propagating", () => {
    const e = parse("isnull(amount)");
    expect(evalExpr(e, rowFrom({ amount: NULL_CELL }))).toEqual(valueCell(true));
    expect(evalExpr(e, rowFrom({ amount: unparsedCell("x", "y") }))).toEqual(valueCell(true));
    expect(evalExpr(e, rowFrom({ amount: valueCell(1) }))).toEqual(valueCell(false));
  });

  it("round honors digits and is deterministic", () => {
    const e = parse("round(amount * 1.08, 2)");
    expect(evalExpr(e, rowFrom({ amount: valueCell(149) }))).toEqual(valueCell(160.92));
  });

  it("division by zero is an unparsed audit value, not a throw or Infinity", () => {
    const e = parse("amount / 0");
    const r = evalExpr(e, rowFrom({ amount: valueCell(5) }));
    expect(r.kind).toBe("unparsed");
  });
});

describe("inferType (static, before data)", () => {
  it("infers number for arithmetic over numbers", () => {
    expect(inferType(parse("amount * 1.08"), schema).type).toEqual({ t: "number" });
  });

  it("infers boolean for comparisons and boolean ops", () => {
    expect(inferType(parse('region = "EMEA" and amount > 100'), schema).type).toEqual({ t: "boolean" });
  });

  it("reports a missing-column problem BEFORE execution", () => {
    const r = inferType(parse("nope + 1"), schema);
    expect(r.problems.map((p) => p.code)).toContain("missing-column");
  });

  it("validateBoolean flags a non-boolean filter condition", () => {
    const problems = validateBoolean(parse("amount + 1"), schema);
    expect(problems.map((p) => p.code)).toContain("not-boolean");
  });

  it("validateBoolean accepts a boolean condition with no problems", () => {
    expect(validateBoolean(parse("amount > 100"), schema)).toHaveLength(0);
  });
});
