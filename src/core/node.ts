/**
 * Node contract — the irreducible shape every atomic node implements, in TWO
 * phases that mirror the spine:
 *
 *   PHASE 1  propagateSchema(inputs)  — pure over SCHEMAS, runs BEFORE any data.
 *                                       Returns the output schema + any problems
 *                                       found at design time (e.g. missing
 *                                       column ref). This is static schema
 *                                       propagation (SPEC §3).
 *   PHASE 2  execute(inputs, ctx)     — produces a COMPLETE output table AND its
 *                                       integrity record, together, every run.
 *                                       The record is never reconstructed after
 *                                       the fact (plan: non-negotiable).
 *
 * Inputs are ARRAYS so 0-input (read), 1-input (filter/derive) and N-input
 * (join, later) all share one signature with no rework. The Layer 1 script
 * engine reuses this exact interface.
 */

import type { Schema } from "./schema.js";
import type { Table } from "./table.js";
import type { IntegrityRecord } from "./integrity.js";
import type { IoPort } from "../io/io-port.js";

/** A problem found at design time, before any data runs. */
export interface SchemaProblem {
  /** 0-based index of the offending input, or null for node-level problems. */
  input: number | null;
  code: string;
  message: string;
}

export interface SchemaResult {
  schema: Schema;
  problems: SchemaProblem[];
}

export interface ExecContext {
  /** Seed for any (future) sampling — present now so nothing nondeterministic
   *  can slip in later unnoticed. */
  seed: number;
  /** The only outside-world seam. */
  io: IoPort;
}

export interface NodeResult {
  table: Table;
  integrity: IntegrityRecord;
}

export interface Node<P = unknown> {
  readonly kind: string;
  readonly version: string;
  readonly params: P;
  propagateSchema(inputs: Schema[]): SchemaResult;
  execute(inputs: Table[], ctx: ExecContext): NodeResult;
}
