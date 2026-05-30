/**
 * Manifest — the machine register of the RunRecord (SPEC §3, §3b Tier 3). It is
 * literally `JSON.stringify(runRecord)`: versions, params, input hashes,
 * timestamps, and the in/out counts at every step. The auditor's artifact.
 *
 * `normalizeForComparison` strips the genuinely run-varying bits (runId +
 * timestamps) so two runs of the same workflow on the same input can be proven
 * IDENTICAL — the determinism guarantee.
 */

import type { RunRecord } from "./run-record.js";

export function toManifest(run: RunRecord): string {
  return JSON.stringify(run, null, 2);
}

export function parseManifest(text: string): RunRecord {
  return JSON.parse(text) as RunRecord;
}

/** A deep copy with runId + per-step timestamps blanked, for determinism checks. */
export function normalizeForComparison(run: RunRecord): RunRecord {
  return {
    runId: "<runId>",
    summary: run.summary,
    steps: run.steps.map((s) => ({
      ...s,
      startedAt: "<ts>",
      finishedAt: "<ts>",
    })),
  };
}
