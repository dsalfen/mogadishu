/**
 * Runner — wires a list of nodes by hand (Layer 0; Layer 1's script engine will
 * build this same structure) and executes them in two phases:
 *
 *   PHASE 1  validate()  — pure over schemas, no data, no io. Propagates the
 *            schema through the whole chain and collects design-time problems
 *            (e.g. a missing-column ref) BEFORE anything runs. This is the
 *            pre-run validation the spine promises.
 *
 *   PHASE 2  run(ctx)    — executes each node to a COMPLETE output table +
 *            integrity record, checkpoints every result, and assembles the
 *            RunRecord (the single source for both the human log and the
 *            machine manifest). The integrity record is produced BY the node,
 *            in the same code path as the data — never reconstructed after.
 */

import type { Node, SchemaProblem } from "../core/node.js";
import type { ExecContext } from "../core/node.js";
import type { Schema } from "../core/schema.js";
import { diffSchema } from "../core/schema.js";
import type { IoPort } from "../io/io-port.js";
import { type CheckpointStore, InMemoryCheckpointStore } from "./checkpoint.js";
import { type RunRecord, type StepRecord, summarize } from "./run-record.js";

export interface WiredStep {
  node: Node;
  /** The name this step's result is bound to (script result name). */
  resultName: string;
  /** Indices of earlier steps whose output tables feed this node, in order. */
  inputs: number[];
}

/** Structural capability: a node that can hash its external source(s). */
interface HasSourceHashes {
  sourceHashes(io: IoPort): string[];
}
function hasSourceHashes(node: unknown): node is HasSourceHashes {
  return typeof (node as { sourceHashes?: unknown }).sourceHashes === "function";
}

export interface StepProblem {
  step: number;
  resultName: string;
  problem: SchemaProblem;
}

export interface ValidationResult {
  /** schemaAfter for each step, in order. */
  schemas: Schema[];
  problems: StepProblem[];
}

export class HaltError extends Error {
  readonly step: number;
  constructor(message: string, step: number) {
    super(message);
    this.name = "HaltError";
    this.step = step;
  }
}

export class Runner {
  readonly steps: WiredStep[];
  readonly checkpoints: CheckpointStore;

  constructor(steps: WiredStep[], checkpoints: CheckpointStore = new InMemoryCheckpointStore()) {
    this.steps = steps;
    this.checkpoints = checkpoints;
  }

  /** PHASE 1: static schema propagation across the whole chain. No data, no io. */
  validate(): ValidationResult {
    const schemas: Schema[] = [];
    const problems: StepProblem[] = [];
    this.steps.forEach((step, i) => {
      const inputSchemas = step.inputs.map((idx) => {
        const s = schemas[idx];
        if (!s) throw new Error(`step ${i} references step ${idx} which has no schema yet`);
        return s;
      });
      const result = step.node.propagateSchema(inputSchemas);
      schemas[i] = result.schema;
      for (const problem of result.problems) {
        problems.push({ step: i, resultName: step.resultName, problem });
      }
    });
    return { schemas, problems };
  }

  /**
   * PHASE 2: execute. Validates first; if there are problems, throws before
   * touching data (fail design-time, not mid-run). Returns the RunRecord.
   */
  run(ctx: ExecContext): RunRecord {
    const validation = this.validate();
    if (validation.problems.length > 0) {
      const first = validation.problems[0]!;
      throw new Error(
        `cannot run: ${validation.problems.length} schema problem(s); first at step ${first.step} (${first.resultName}): ${first.problem.message}`,
      );
    }

    const runId = globalThis.crypto.randomUUID();
    const stepRecords: StepRecord[] = [];

    this.steps.forEach((step, i) => {
      const inputResults = step.inputs.map((idx) => {
        const r = this.checkpoints.get(idx);
        if (!r) throw new Error(`step ${i}: input checkpoint ${idx} missing`);
        return r;
      });
      const inputTables = inputResults.map((r) => r.table);

      const schemaBefore: Schema | null =
        step.inputs.length > 0 ? (inputResults[0]!.table.schema as Schema) : null;
      const schemaAfter = validation.schemas[i]!;

      const startedAt = new Date().toISOString();
      const result = step.node.execute(inputTables, ctx);
      const finishedAt = new Date().toISOString();

      this.checkpoints.put(i, result);

      const record: StepRecord = {
        index: i,
        nodeKind: step.node.kind,
        nodeVersion: step.node.version,
        resultName: step.resultName,
        params: step.node.params,
        schemaBefore,
        schemaAfter,
        schemaDelta: diffSchema(schemaBefore, schemaAfter),
        integrity: result.integrity,
        startedAt,
        finishedAt,
      };
      if (hasSourceHashes(step.node)) {
        record.inputHashes = step.node.sourceHashes(ctx.io);
      }
      stepRecords.push(record);
    });

    return { runId, steps: stepRecords, summary: summarize(stepRecords) };
  }
}
