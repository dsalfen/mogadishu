import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { MemoryIo } from "../src/io/node-fs-io.js";
import type { ExecContext } from "../src/core/node.js";
import { ReadNode, detectReadParams } from "../src/nodes/read.js";
import { FilterNode } from "../src/nodes/filter.js";
import { DeriveNode } from "../src/nodes/derive.js";
import { WriteNode } from "../src/nodes/write.js";
import { Runner, type WiredStep } from "../src/run/runner.js";
import { InMemoryCheckpointStore } from "../src/run/checkpoint.js";
import { renderLog } from "../src/run/render-log.js";
import { toManifest, parseManifest, normalizeForComparison } from "../src/run/manifest.js";
import type { Cell } from "../src/core/table.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = join(here, "fixtures", "sample.csv");
const SAMPLE = "/sample.csv";
const OUT = "/out.csv";

let fixtureText: string;
beforeAll(() => {
  fixtureText = readFileSync(fixturePath, "utf-8");
});

function freshIo(): MemoryIo {
  return new MemoryIo({ [SAMPLE]: fixtureText });
}

function buildSteps(io: MemoryIo, opts?: { deriveExpr?: string; filterCond?: string }): WiredStep[] {
  const read = new ReadNode(detectReadParams(io, SAMPLE));
  const filter = new FilterNode({ condition: opts?.filterCond ?? 'region = "EMEA" and amount > 100' });
  const derive = new DeriveNode({ name: "amount_eur", expression: opts?.deriveExpr ?? "round(amount * 1.08, 2)" });
  const write = new WriteNode({ path: OUT, delimiter: ",", hasHeader: true });
  return [
    { node: read, resultName: "sales", inputs: [] },
    { node: filter, resultName: "emea_big", inputs: [0] },
    { node: derive, resultName: "with_eur", inputs: [1] },
    { node: write, resultName: "output", inputs: [2] },
  ];
}

function ctx(io: MemoryIo): ExecContext {
  return { seed: 0, io };
}

describe("Layer 0 end-to-end proof", () => {
  it("whole-chain propagateSchema yields a complete design-time schema, zero problems", () => {
    const io = freshIo();
    const runner = new Runner(buildSteps(io));
    const validation = runner.validate();
    expect(validation.problems).toHaveLength(0);

    // derive's output schema carries amount_eur:number, known before any data ran.
    const deriveSchema = validation.schemas[2]!;
    expect(deriveSchema.known).toBe(true);
    expect(deriveSchema.fields.map((f) => f.name)).toEqual([
      "id",
      "region",
      "amount",
      "signup_date",
      "amount_eur",
    ]);
    expect(deriveSchema.fields.find((f) => f.name === "amount_eur")?.type).toEqual({ t: "number" });
  });

  it("NEGATIVE: a missing-column reference is a problem BEFORE execution", () => {
    const io = freshIo();
    const runner = new Runner(buildSteps(io, { deriveExpr: "no_such_column * 2" }));
    const validation = runner.validate();
    expect(validation.problems.map((p) => p.problem.code)).toContain("missing-column");
    // and the runner refuses to run
    expect(() => runner.run(ctx(io))).toThrow(/cannot run/);
  });

  it("runs the pipeline with conservation holding and resolving at every step", () => {
    const io = freshIo();
    const runner = new Runner(buildSteps(io));
    const record = runner.run(ctx(io));

    const [read, filter, derive, write] = record.steps;

    // read: parse fidelity 9,953 / 10,000 (47 unparsed); 9,953 + 47 = 10,000 ✓
    expect(read!.integrity.parseFidelity).toEqual({ total: 10000, parsed: 9953, unparsed: 47 });
    expect(read!.integrity.conservation.holds).toBe(true);
    expect(read!.inputHashes).toHaveLength(1);

    // filter: kept + dropped = 10,000
    const fc = filter!.integrity.conservation;
    expect(fc.holds).toBe(true);
    const kept = fc.terms.find((t) => t.label === "kept")!.count;
    const dropped = fc.terms.find((t) => t.label === "dropped")!.count;
    expect(kept + dropped).toBe(10000);

    // derive: rows unchanged (in = out = kept), adds amount_eur:number
    expect(derive!.integrity.conservation.rowsOut).toBe(kept);
    expect(derive!.integrity.conservation.holds).toBe(true);
    expect(derive!.schemaDelta.added.map((f) => f.name)).toEqual(["amount_eur"]);

    // write: terminal, writes every surviving row
    expect(write!.integrity.conservation.rowsOut).toBe(kept);
    expect(write!.integrity.conservation.holds).toBe(true);

    // summary rolls up the 47 unparsed into one warning
    expect(record.summary.status).toBe("completed-with-warnings");
    expect(record.summary.warningCount).toBeGreaterThanOrEqual(1);
  });

  it("the 47 unparsed cells survive as inspectable values at the read checkpoint (never null, never dropped)", () => {
    const io = freshIo();
    const checkpoints = new InMemoryCheckpointStore();
    const runner = new Runner(buildSteps(io), checkpoints);
    runner.run(ctx(io));

    // CheckpointStore lets us move the cursor back to node 0's materialized output.
    const readOut = checkpoints.get(0)!.table;
    expect(readOut.rowCount).toBe(10000);
    const amount = readOut.column("amount")!;
    const unparsed = amount.cells.filter((c) => c.kind === "unparsed");
    expect(unparsed).toHaveLength(47);
    // raw text is preserved and nothing was coerced to null
    for (const c of unparsed) {
      expect(c.kind).toBe("unparsed");
      expect((c as { raw: string }).raw).toMatch(/^(N\/A|12\.x)$/);
    }
    expect(amount.cells.some((c) => c.kind === "null")).toBe(false);

    // and we can also inspect node 2 (derive) output — cursor movement, not recompute
    const deriveOut = checkpoints.get(2)!.table;
    expect(deriveOut.column("amount_eur")).toBeDefined();
  });

  it("no unparsed value leaks into the final written output (EMEA dirty rows correctly dropped)", () => {
    const io = freshIo();
    const runner = new Runner(buildSteps(io));
    runner.run(ctx(io));
    const out = io.getText(OUT)!;
    expect(out).not.toMatch(/,N\/A,/);
    expect(out).not.toMatch(/,12\.x,/);
    expect(out.split("\n")[0]).toBe("id,region,amount,signup_date,amount_eur");
  });

  it("two runs produce byte-identical output AND an identical RunRecord (modulo runId + timestamps)", () => {
    const ioA = freshIo();
    const recA = new Runner(buildSteps(ioA)).run(ctx(ioA));
    const outA = ioA.getText(OUT)!;

    const ioB = freshIo();
    const recB = new Runner(buildSteps(ioB)).run(ctx(ioB));
    const outB = ioB.getText(OUT)!;

    expect(outA).toBe(outB);
    expect(normalizeForComparison(recA)).toEqual(normalizeForComparison(recB));
  });

  it("the two registers (human log + machine manifest) report the SAME facts", () => {
    const io = freshIo();
    const record = new Runner(buildSteps(io)).run(ctx(io));

    const log = renderLog(record);
    const manifest = parseManifest(toManifest(record));

    // Both registers come from the same RunRecord, so numbers must match.
    const readStep = manifest.steps[0]!;
    const pf = readStep.integrity.parseFidelity!;
    expect(pf).toEqual({ total: 10000, parsed: 9953, unparsed: 47 });

    // The human log shows the read conservation resolving with those same numbers.
    expect(log).toContain("9,953 + 47 = 10,000 (in) ✓");
    // and the filter resolving line, derived from the manifest's filter terms.
    const fc = manifest.steps[1]!.integrity.conservation;
    const kept = fc.terms.find((t) => t.label === "kept")!.count;
    const dropped = fc.terms.find((t) => t.label === "dropped")!.count;
    const fmt = (n: number) => n.toLocaleString("en-US");
    expect(log).toContain(`${fmt(kept)} + ${fmt(dropped)} = 10,000 (in) ✓`);

    // schema delta in the manifest matches what the log narrates.
    expect(manifest.steps[2]!.schemaDelta.added.map((f) => f.name)).toEqual(["amount_eur"]);
    expect(log).toContain("+amount_eur:number");
  });
});
