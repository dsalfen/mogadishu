import { describe, it, expect } from "vitest";
import { MemoryIo } from "../src/io/node-fs-io.js";
import type { ExecContext } from "../src/core/node.js";
import { ReadNode, detectReadParams, parseDelimited } from "../src/nodes/read.js";
import { FilterNode } from "../src/nodes/filter.js";
import { DeriveNode } from "../src/nodes/derive.js";
import { WriteNode } from "../src/nodes/write.js";
import { InMemoryTable, NULL_CELL, unparsedCell, valueCell, type Cell } from "../src/core/table.js";
import { knownSchema } from "../src/core/schema.js";

function ctxWith(io: MemoryIo): ExecContext {
  return { seed: 0, io };
}

describe("read node", () => {
  // 10 data rows, exactly 1 dirty amount → 90% parse rate (>= threshold) → number.
  const rows = Array.from({ length: 10 }, (_, i) => {
    const amount = i === 3 ? "N/A" : String((i + 1) * 10);
    return `${i + 1},EMEA,${amount},2023-01-0${(i % 9) + 1}`;
  });
  const csv = ["id,region,amount,signup_date", ...rows].join("\n") + "\n";

  it("detects delimiter, header and column types, recording each guess", () => {
    const io = new MemoryIo({ "/f.csv": csv });
    const params = detectReadParams(io, "/f.csv");
    expect(params.delimiter).toBe(",");
    expect(params.fields.map((f) => `${f.name}:${f.type.t}`)).toEqual([
      "id:number",
      "region:string",
      "amount:number",
      "signup_date:date",
    ]);
    // detection is recorded, not hidden
    expect(params.detection.delimiter.source).toBe("detected");
    expect(params.detection.columns.find((c) => c.name === "amount")?.source).toBe("detected");
  });

  it("keeps a failed parse as an inspectable unparsed cell (never null, never throws)", () => {
    const io = new MemoryIo({ "/f.csv": csv });
    const node = new ReadNode(detectReadParams(io, "/f.csv"));
    const { table, integrity } = node.execute([], ctxWith(io));
    const amount = table.column("amount")!;
    const bad = amount.cells[3] as Cell;
    expect(bad.kind).toBe("unparsed");
    expect(bad).toMatchObject({ raw: "N/A", reason: expect.any(String) });
    expect(integrity.parseFidelity).toEqual({ total: 10, parsed: 9, unparsed: 1 });
    expect(integrity.conservation.holds).toBe(true);
    expect(integrity.warnings.map((w) => w.code)).toContain("parse-fidelity");
  });

  it("type override is honored and recorded as override", () => {
    const io = new MemoryIo({ "/f.csv": csv });
    const params = detectReadParams(io, "/f.csv", { types: { amount: { t: "string" } } });
    expect(params.fields.find((f) => f.name === "amount")?.type).toEqual({ t: "string" });
    expect(params.detection.columns.find((c) => c.name === "amount")?.source).toBe("override");
  });
});

describe("parseDelimited", () => {
  it("handles quoted fields with embedded delimiters and doubled quotes", () => {
    const rows = parseDelimited('a,"b,c","he said ""hi"""\n1,2,3\n', ",");
    expect(rows[0]).toEqual(["a", "b,c", 'he said "hi"']);
    expect(rows[1]).toEqual(["1", "2", "3"]);
  });
});

function tableWith(amountCells: Cell[], regionCells?: Cell[]): InMemoryTable {
  const cols = [
    { name: "region", type: { t: "string" as const }, cells: regionCells ?? amountCells.map(() => valueCell("EMEA")) },
    { name: "amount", type: { t: "number" as const }, cells: amountCells },
  ];
  return new InMemoryTable(
    knownSchema([
      { name: "region", type: { t: "string" } },
      { name: "amount", type: { t: "number" } },
    ]),
    cols,
  );
}

describe("filter node", () => {
  it("keeps matching rows; conservation kept + dropped = input", () => {
    const t = tableWith([valueCell(150), valueCell(50), valueCell(200)]);
    const node = new FilterNode({ condition: "amount > 100" });
    const { table, integrity } = node.execute([t], ctxWith(new MemoryIo()));
    expect(table.rowCount).toBe(2);
    expect(integrity.conservation.terms).toEqual([
      { label: "kept", count: 2 },
      { label: "dropped", count: 1 },
    ]);
    expect(integrity.conservation.holds).toBe(true);
  });

  it("drops a row whose condition is unparsed (counted in dropped, balance holds)", () => {
    const t = tableWith([valueCell(150), unparsedCell("N/A", "not a number")]);
    const node = new FilterNode({ condition: "amount > 100" });
    const { table, integrity } = node.execute([t], ctxWith(new MemoryIo()));
    expect(table.rowCount).toBe(1);
    expect(integrity.conservation.holds).toBe(true);
  });

  it("propagateSchema rejects a non-boolean condition before running", () => {
    const node = new FilterNode({ condition: "amount + 1" });
    const r = node.propagateSchema([knownSchema([{ name: "amount", type: { t: "number" } }])]);
    expect(r.problems.map((p) => p.code)).toContain("not-boolean");
  });
});

describe("derive node", () => {
  it("adds a computed column; rows unchanged; conservation in = out", () => {
    const t = tableWith([valueCell(100), valueCell(200)]);
    const node = new DeriveNode({ name: "doubled", expression: "amount * 2" });
    const { table, integrity } = node.execute([t], ctxWith(new MemoryIo()));
    expect(table.rowCount).toBe(2);
    expect(table.column("doubled")!.cells).toEqual([valueCell(200), valueCell(400)]);
    expect(integrity.conservation.holds).toBe(true);
  });

  it("propagates unparsed into the derived column without dropping the row", () => {
    const t = tableWith([unparsedCell("12.x", "not a number")]);
    const node = new DeriveNode({ name: "eur", expression: "round(amount * 1.08, 2)" });
    const { table } = node.execute([t], ctxWith(new MemoryIo()));
    expect(table.rowCount).toBe(1);
    expect((table.column("eur")!.cells[0] as Cell).kind).toBe("unparsed");
  });

  it("infers the new column's type statically (before data)", () => {
    const node = new DeriveNode({ name: "eur", expression: "round(amount * 1.08, 2)" });
    const r = node.propagateSchema([knownSchema([{ name: "amount", type: { t: "number" } }])]);
    expect(r.schema.fields.find((f) => f.name === "eur")?.type).toEqual({ t: "number" });
  });

  it("rejects adding a column that already exists", () => {
    const node = new DeriveNode({ name: "amount", expression: "amount * 2" });
    const r = node.propagateSchema([knownSchema([{ name: "amount", type: { t: "number" } }])]);
    expect(r.problems.map((p) => p.code)).toContain("duplicate-column");
  });
});

describe("write node", () => {
  it("writes value/null/unparsed faithfully (raw preserved, null empty)", () => {
    const t = new InMemoryTable(
      knownSchema([
        { name: "a", type: { t: "number" } },
        { name: "b", type: { t: "string" } },
      ]),
      [
        { name: "a", type: { t: "number" }, cells: [valueCell(1), NULL_CELL, unparsedCell("12.x", "x")] },
        { name: "b", type: { t: "string" }, cells: [valueCell("hi"), valueCell("a,b"), valueCell("z")] },
      ],
    );
    const io = new MemoryIo();
    const node = new WriteNode({ path: "/out.csv", delimiter: ",", hasHeader: true });
    const { integrity } = node.execute([t], ctxWith(io));
    const text = io.getText("/out.csv")!;
    expect(text).toBe('a,b\n1,hi\n,"a,b"\n12.x,z\n');
    expect(integrity.conservation.holds).toBe(true);
    expect(integrity.conservation.rowsOut).toBe(3);
  });
});
