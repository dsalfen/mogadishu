/**
 * Tiny function registry shared by filter + formula. Each function declares:
 *   - arity (min/max args)
 *   - returnType(argTypes): static inference, used in propagateSchema
 *   - apply(args): runtime eval over already-evaluated Cells, null/unparsed-aware,
 *     NEVER throws (returns an unparsed/null cell instead — preserves conservation).
 *
 * Keep this small and non-developer-readable (SPEC §3): upper trim lower len
 * round abs isnull coalesce.
 */

import type { ColumnType } from "../core/schema.js";
import {
  type Cell,
  NULL_CELL,
  unparsedCell,
  valueCell,
  isDateValue,
} from "../core/table.js";

export interface FnDef {
  name: string;
  minArgs: number;
  maxArgs: number;
  returnType: (argTypes: ColumnType[]) => ColumnType;
  apply: (args: Cell[]) => Cell;
}

const STRING: ColumnType = { t: "string" };
const NUMBER: ColumnType = { t: "number" };
const BOOLEAN: ColumnType = { t: "boolean" };

/** Extract a string from a value cell, or undefined for null/unparsed/non-string. */
function asString(c: Cell): string | undefined {
  if (c.kind !== "value") return undefined;
  const v = c.v;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (isDateValue(v)) return new Date(v.epochMs).toISOString();
  return undefined;
}

function asNumber(c: Cell): number | undefined {
  if (c.kind === "value" && typeof c.v === "number") return c.v;
  return undefined;
}

/**
 * Most functions PROPAGATE null/unparsed: if any argument is unparsed the result
 * is unparsed (carrying the reason), if any is null the result is null. The
 * exceptions (isnull, coalesce) inspect those states deliberately.
 */
function liftStrict(c: Cell, compute: (c: Cell) => Cell): Cell {
  if (c.kind === "unparsed") return c;
  if (c.kind === "null") return NULL_CELL;
  return compute(c);
}

const FUNCTIONS: Record<string, FnDef> = {
  upper: {
    name: "upper",
    minArgs: 1,
    maxArgs: 1,
    returnType: () => STRING,
    apply: (a) =>
      liftStrict(a[0] as Cell, (c) => {
        const s = asString(c);
        return s === undefined
          ? unparsedCell(String((c as { v: unknown }).v), "upper() expects text")
          : valueCell(s.toUpperCase());
      }),
  },
  lower: {
    name: "lower",
    minArgs: 1,
    maxArgs: 1,
    returnType: () => STRING,
    apply: (a) =>
      liftStrict(a[0] as Cell, (c) => {
        const s = asString(c);
        return s === undefined
          ? unparsedCell(String((c as { v: unknown }).v), "lower() expects text")
          : valueCell(s.toLowerCase());
      }),
  },
  trim: {
    name: "trim",
    minArgs: 1,
    maxArgs: 1,
    returnType: () => STRING,
    apply: (a) =>
      liftStrict(a[0] as Cell, (c) => {
        const s = asString(c);
        return s === undefined
          ? unparsedCell(String((c as { v: unknown }).v), "trim() expects text")
          : valueCell(s.trim());
      }),
  },
  len: {
    name: "len",
    minArgs: 1,
    maxArgs: 1,
    returnType: () => NUMBER,
    apply: (a) =>
      liftStrict(a[0] as Cell, (c) => {
        const s = asString(c);
        return s === undefined
          ? unparsedCell(String((c as { v: unknown }).v), "len() expects text")
          : valueCell(s.length);
      }),
  },
  abs: {
    name: "abs",
    minArgs: 1,
    maxArgs: 1,
    returnType: () => NUMBER,
    apply: (a) =>
      liftStrict(a[0] as Cell, (c) => {
        const n = asNumber(c);
        return n === undefined
          ? unparsedCell(String((c as { v: unknown }).v), "abs() expects a number")
          : valueCell(Math.abs(n));
      }),
  },
  round: {
    name: "round",
    minArgs: 1,
    maxArgs: 2,
    returnType: () => NUMBER,
    apply: (a) => {
      const x = a[0] as Cell;
      const digitsCell = a[1];
      return liftStrict(x, (c) => {
        const n = asNumber(c);
        if (n === undefined)
          return unparsedCell(String((c as { v: unknown }).v), "round() expects a number");
        let digits = 0;
        if (digitsCell !== undefined) {
          const d = asNumber(digitsCell);
          if (d === undefined) {
            if (digitsCell.kind === "unparsed") return digitsCell;
            if (digitsCell.kind === "null") return NULL_CELL;
            return unparsedCell(String((digitsCell as { v: unknown }).v), "round() digits must be a number");
          }
          digits = Math.trunc(d);
        }
        const factor = Math.pow(10, digits);
        // Deterministic half-up rounding on the scaled integer.
        return valueCell(Math.round(n * factor) / factor);
      });
    },
  },
  isnull: {
    name: "isnull",
    minArgs: 1,
    maxArgs: 1,
    returnType: () => BOOLEAN,
    // Deliberately INSPECTS null/unparsed rather than propagating them.
    apply: (a) => {
      const c = a[0] as Cell;
      return valueCell(c.kind === "null" || c.kind === "unparsed");
    },
  },
  coalesce: {
    name: "coalesce",
    minArgs: 2,
    maxArgs: 8,
    returnType: (types) => types[0] ?? { t: "unknown" },
    // First value cell wins; null/unparsed are skipped.
    apply: (args) => {
      for (const c of args) {
        if (c.kind === "value") return c;
      }
      return NULL_CELL;
    },
  },
};

export function getFunction(name: string): FnDef | undefined {
  return FUNCTIONS[name.toLowerCase()];
}

export function functionNames(): string[] {
  return Object.keys(FUNCTIONS);
}
