/**
 * Layer 0 end-to-end demo (hand-wired, no script language yet):
 *
 *   read sample.csv → filter region = "EMEA" and amount > 100
 *                   → derive amount_eur = round(amount * 1.08, 2)
 *                   → write out.csv
 *
 * Prints the human run-log (Tier 3) and writes the machine manifest beside the
 * output. This is the smallest proof of the spine: a complete, inspectable table
 * at every step, with conservation shown resolving for each node.
 */

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { NodeFsIo } from "../io/node-fs-io.js";
import type { ExecContext } from "../core/node.js";
import { ReadNode, detectReadParams } from "../nodes/read.js";
import { FilterNode } from "../nodes/filter.js";
import { DeriveNode } from "../nodes/derive.js";
import { WriteNode } from "../nodes/write.js";
import { Runner, type WiredStep } from "../run/runner.js";
import { renderLog } from "../run/render-log.js";
import { toManifest } from "../run/manifest.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const samplePath = join(repoRoot, "test", "fixtures", "sample.csv");
const outPath = join(repoRoot, "out.csv");
const manifestPath = join(repoRoot, "manifest.json");

const io = new NodeFsIo();
const ctx: ExecContext = { seed: 0, io };

// Read node: detect everything up front, then it's fully declared.
const readParams = detectReadParams(io, samplePath);
const read = new ReadNode(readParams);
const filter = new FilterNode({ condition: 'region = "EMEA" and amount > 100' });
const derive = new DeriveNode({ name: "amount_eur", expression: "round(amount * 1.08, 2)" });
const write = new WriteNode({ path: outPath, delimiter: ",", hasHeader: true });

const steps: WiredStep[] = [
  { node: read, resultName: "sales", inputs: [] },
  { node: filter, resultName: "emea_big", inputs: [0] },
  { node: derive, resultName: "with_eur", inputs: [1] },
  { node: write, resultName: "output", inputs: [2] },
];

const runner = new Runner(steps);

// Phase 1: validate the whole chain before any data runs.
const validation = runner.validate();
if (validation.problems.length > 0) {
  console.error("Design-time problems found; refusing to run:");
  for (const p of validation.problems) {
    console.error(`  step ${p.step} (${p.resultName}): ${p.problem.message}`);
  }
  process.exit(1);
}

// Phase 2: run.
const record = runner.run(ctx);
io.writeText(manifestPath, toManifest(record));

console.log(renderLog(record));
console.log(`\nWrote output → ${outPath}`);
console.log(`Wrote manifest → ${manifestPath}`);
