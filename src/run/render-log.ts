/**
 * renderLog — the human register of the RunRecord (SPEC §3b Tier 3). A
 * per-step list (NOT a paragraph), technical specifics first, conservation math
 * shown RESOLVING, warnings rendered distinctly and rolled up at the end.
 *
 * It is a PURE function of the RunRecord, so it can never report different
 * numbers than the machine manifest — they are the same facts, two registers.
 */

import { columnTypeToString, fieldToString, type SchemaDelta } from "../core/schema.js";
import { renderConservation } from "../core/integrity.js";
import type { RunRecord, StepRecord } from "./run-record.js";

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

function paramsSummary(step: StepRecord): string {
  const p = step.params as Record<string, unknown>;
  switch (step.nodeKind) {
    case "read-delimited": {
      const delim = String(p.delimiter);
      const shown = delim === "\t" ? "\\t" : delim;
      const detection = p.detection as { columns?: unknown[] } | undefined;
      const cols = detection?.columns?.length ?? 0;
      return `read ${String(p.path)}  (delimiter '${shown}', ${cols} columns detected)`;
    }
    case "filter":
      return `condition: ${String(p.condition)}`;
    case "derive":
      return `${String(p.name)} = ${String(p.expression)}`;
    case "write-delimited": {
      const delim = String(p.delimiter);
      const shown = delim === "\t" ? "\\t" : delim;
      return `write ${String(p.path)}  (delimiter '${shown}')`;
    }
    default:
      return JSON.stringify(p);
  }
}

function schemaSummary(delta: SchemaDelta): string {
  const parts: string[] = [];
  for (const f of delta.added) parts.push(`+${fieldToString(f)}`);
  for (const f of delta.removed) parts.push(`-${f.name}`);
  for (const r of delta.retyped) {
    parts.push(`${r.name}: ${columnTypeToString(r.from)}→${columnTypeToString(r.to)}`);
  }
  if (delta.knownChanged) {
    parts.push(`columns-known: ${delta.knownChanged.from}→${delta.knownChanged.to}`);
  }
  return parts.length === 0 ? "no schema change (shape preserved)" : parts.join(", ");
}

function renderStep(step: StepRecord): string {
  const lines: string[] = [];
  lines.push(`${step.index + 1} · ${step.nodeKind} → ${step.resultName}`);
  lines.push(`    ${paramsSummary(step)}`);

  const integ = step.integrity;
  if (integ.parseFidelity) {
    const pf = integ.parseFidelity;
    lines.push(`    parse fidelity: ${fmt(pf.parsed)}/${fmt(pf.total)} ok (${fmt(pf.unparsed)} unparsed)`);
  }
  lines.push(`    schema: ${schemaSummary(step.schemaDelta)}`);
  lines.push(`    conservation: ${renderConservation(integ.conservation)}`);
  if (integ.conservation.surprising) {
    lines.push(`    ⚠ surprising balance${integ.conservation.surpriseReason ? `: ${integ.conservation.surpriseReason}` : ""}`);
  }
  if (step.inputHashes && step.inputHashes.length > 0) {
    lines.push(`    source hash: ${step.inputHashes.map((h) => h.slice(0, 12) + "…").join(", ")}`);
  }
  for (const w of integ.warnings) {
    lines.push(`    ⚠ ${w.code}: ${w.message}`);
  }
  return lines.join("\n");
}

export function renderLog(run: RunRecord): string {
  const body = run.steps.map(renderStep).join("\n\n");
  const summary =
    run.summary.status === "ok"
      ? "Run completed: ok (integrity conserved at every step)."
      : `Run completed with ${run.summary.warningCount} warning${run.summary.warningCount === 1 ? "" : "s"}.`;
  return `Run ${run.runId}\n\n${body}\n\n— ${summary}`;
}
