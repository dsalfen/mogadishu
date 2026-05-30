import { describe, it, expect } from "vitest";
import { makeConservation, renderConservation } from "../src/core/integrity.js";
import { diffSchema, knownSchema } from "../src/core/schema.js";
import { InMemoryTable, valueCell } from "../src/core/table.js";

describe("conservation (terms + relation, derived holds)", () => {
  it("terms-sum-to-in holds when kept + dropped = input", () => {
    const c = makeConservation({
      rowsIn: 100,
      terms: [
        { label: "kept", count: 60 },
        { label: "dropped", count: 40 },
      ],
      rowsOut: 60,
      relation: "terms-sum-to-in",
    });
    expect(c.holds).toBe(true);
  });

  it("does NOT hold when the arithmetic is off (caught, not asserted)", () => {
    const c = makeConservation({
      rowsIn: 100,
      terms: [
        { label: "kept", count: 60 },
        { label: "dropped", count: 30 },
      ],
      rowsOut: 60,
      relation: "terms-sum-to-in",
    });
    expect(c.holds).toBe(false);
  });

  it("terms-sum-to-out for union-style relations", () => {
    const c = makeConservation({
      rowsIn: 0,
      terms: [
        { label: "in_A", count: 30 },
        { label: "in_B", count: 70 },
      ],
      rowsOut: 100,
      relation: "terms-sum-to-out",
    });
    expect(c.holds).toBe(true);
  });

  it("renders the math resolving with a tick", () => {
    const c = makeConservation({
      rowsIn: 10000,
      terms: [
        { label: "kept", count: 9940 },
        { label: "dropped", count: 60 },
      ],
      rowsOut: 9940,
      relation: "terms-sum-to-in",
    });
    expect(renderConservation(c)).toBe("9,940 + 60 = 10,000 (in) ✓");
  });
});

describe("schema delta", () => {
  it("detects an added column", () => {
    const before = knownSchema([{ name: "a", type: { t: "number" } }]);
    const after = knownSchema([
      { name: "a", type: { t: "number" } },
      { name: "b", type: { t: "string" } },
    ]);
    const d = diffSchema(before, after);
    expect(d.added.map((f) => f.name)).toEqual(["b"]);
    expect(d.removed).toHaveLength(0);
  });

  it("detects a retype", () => {
    const before = knownSchema([{ name: "a", type: { t: "string" } }]);
    const after = knownSchema([{ name: "a", type: { t: "number" } }]);
    const d = diffSchema(before, after);
    expect(d.retyped).toEqual([{ name: "a", from: { t: "string" }, to: { t: "number" } }]);
  });

  it("read (before=null) reports every column as added", () => {
    const after = knownSchema([
      { name: "a", type: { t: "number" } },
      { name: "b", type: { t: "string" } },
    ]);
    expect(diffSchema(null, after).added).toHaveLength(2);
  });
});

describe("table invariant", () => {
  it("throws if columns have mismatched lengths", () => {
    expect(
      () =>
        new InMemoryTable(knownSchema([{ name: "a", type: { t: "number" } }]), [
          { name: "a", type: { t: "number" }, cells: [valueCell(1), valueCell(2)] },
          { name: "b", type: { t: "number" }, cells: [valueCell(1)] },
        ]),
    ).toThrow(/invariant/);
  });
});
