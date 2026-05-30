/**
 * IntegrityRecord — the always-on accounting that proves CONSERVATION, never
 * "accuracy" (SPEC §3b). The tool has no ground truth, so it cannot say a value
 * is correct; it CAN prove nothing was lost and the counts balance.
 *
 * Conservation is modeled as labeled TERMS + a pluggable RELATION, not a bool
 * and not `in === out`. That is deliberate: a join's fan-out (one input row →
 * many output rows) fits later by ADDING terms, without redefining the shape.
 */

export interface Warning {
  code: string;
  message: string;
}

export interface ConservationTerm {
  label: string;
  count: number;
}

export type ConservationRelation =
  | "terms-sum-to-in" // e.g. filter: kept + dropped = input
  | "terms-sum-to-out" // e.g. union: in_A + in_B = output
  | "custom";

export interface ConservationCheck {
  rowsIn: number;
  terms: ConservationTerm[];
  rowsOut: number;
  relation: ConservationRelation;
  /** Did the arithmetic balance? Derived, never asserted by hand. */
  holds: boolean;
  /** Balanced but unexpected (e.g. a join that should match most rows matches 4%). */
  surprising: boolean;
  surpriseReason?: string;
}

export interface ParseFidelity {
  total: number;
  parsed: number;
  unparsed: number;
}

export interface IntegrityRecord {
  conservation: ConservationCheck;
  parseFidelity?: ParseFidelity;
  warnings: Warning[];
}

function sumTerms(terms: ConservationTerm[]): number {
  return terms.reduce((acc, t) => acc + t.count, 0);
}

/**
 * Build a ConservationCheck and DERIVE `holds` from the relation. Callers
 * supply the terms and the relation; they never assert the balance themselves.
 */
export function makeConservation(args: {
  rowsIn: number;
  terms: ConservationTerm[];
  rowsOut: number;
  relation: ConservationRelation;
  surprising?: boolean;
  surpriseReason?: string;
  /** Only for relation "custom": you take responsibility for `holds`. */
  customHolds?: boolean;
}): ConservationCheck {
  const sum = sumTerms(args.terms);
  let holds: boolean;
  switch (args.relation) {
    case "terms-sum-to-in":
      holds = sum === args.rowsIn;
      break;
    case "terms-sum-to-out":
      holds = sum === args.rowsOut;
      break;
    case "custom":
      holds = args.customHolds ?? false;
      break;
  }
  const check: ConservationCheck = {
    rowsIn: args.rowsIn,
    terms: args.terms,
    rowsOut: args.rowsOut,
    relation: args.relation,
    holds,
    surprising: args.surprising ?? false,
  };
  if (args.surpriseReason !== undefined) check.surpriseReason = args.surpriseReason;
  return check;
}

/**
 * Render a conservation check as resolving arithmetic — the Tier 3 requirement
 * "show the math resolving, not just assert it" (SPEC §3b): "9,940 + 60 = 10,000 ✓".
 */
export function renderConservation(c: ConservationCheck): string {
  const fmt = (n: number) => n.toLocaleString("en-US");
  const lhs = c.terms.map((t) => fmt(t.count)).join(" + ") || "0";
  const rhsValue = c.relation === "terms-sum-to-out" ? c.rowsOut : c.rowsIn;
  const mark = c.holds ? "✓" : "✗";
  // Show which side the terms resolve to, by relation.
  if (c.relation === "terms-sum-to-out") {
    return `${lhs} = ${fmt(rhsValue)} (out) ${mark}`;
  }
  return `${lhs} = ${fmt(rhsValue)} (in) ${mark}`;
}
