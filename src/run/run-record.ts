/**
 * RunRecord — ONE source of truth, two registers (SPEC §3, §3b Tier 3):
 *   - machine register = JSON.stringify(runRecord)        (manifest.ts)
 *   - human register   = renderLog(runRecord)             (render-log.ts)
 * Because both are pure functions of this one object, they cannot disagree.
 */

import type { Schema, SchemaDelta } from "../core/schema.js";
import type { IntegrityRecord } from "../core/integrity.js";

export interface StepRecord {
  index: number;
  nodeKind: string;
  nodeVersion: string;
  /** The result name from the (future) script — ties the log back to the flow. */
  resultName: string;
  params: unknown;
  schemaBefore: Schema | null;
  schemaAfter: Schema;
  schemaDelta: SchemaDelta;
  integrity: IntegrityRecord;
  /** Source content hashes (read nodes only) — proof of exactly what ran. */
  inputHashes?: string[];
  startedAt: string;
  finishedAt: string;
}

export interface RunSummary {
  status: "ok" | "completed-with-warnings";
  warningCount: number;
}

export interface RunRecord {
  runId: string;
  steps: StepRecord[];
  summary: RunSummary;
}

export function summarize(steps: StepRecord[]): RunSummary {
  let warningCount = 0;
  for (const s of steps) warningCount += s.integrity.warnings.length;
  return {
    status: warningCount > 0 ? "completed-with-warnings" : "ok",
    warningCount,
  };
}
