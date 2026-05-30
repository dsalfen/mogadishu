# Mogadishu

An **auditable** node-based data-workflow engine. The spine: *see and trust at
every step.* Data flows as tables through pure, deterministic nodes, and every
node **accounts for what it did** — conservation shown resolving, not asserted.

See [`SPEC.md`](./SPEC.md) (source of truth) and
[`docs/plan-layer0.md`](./docs/plan-layer0.md) (the agreed Layer 0 plan).

## Layer 0 (this commit)

Headless Node + TypeScript engine, zero runtime deps. Smallest end-to-end proof:

```
read sample.csv → filter region = "EMEA" and amount > 100
                → derive amount_eur = round(amount * 1.08, 2)
                → write out.csv
```

with the integrity record (Tier 1 row-conservation + Tier 3 human run-log +
machine manifest) built into every node, produced by the **same code path** as
the data.

### What's here

| Area | Modules |
| --- | --- |
| Core types | `src/core/` — `Cell` (a failed parse is a kept, inspectable `unparsed` value — never null, never a throw), `Table` (column-major), `Schema` (partial/unknown first-class), `IntegrityRecord`, `Node` contract |
| Expression language | `src/expr/` — one shared parser + evaluator + `inferType` for both filter and formula (`=` not `==`; `and/or/not`; tiny function registry) |
| Atomic nodes | `src/nodes/` — read (auto-detect + parse fidelity), filter, derive, write |
| Run system | `src/run/` — checkpoint store (step-back = cursor move), runner (validate → execute), run-record, render-log, manifest |
| IO seam | `src/io/` — the only impure module (fs + sha-256; in-memory fake for tests) |

## Commands

```bash
npm install
npm test            # 45 tests: unit (expr/core/nodes) + full e2e proof
npm run demo        # hand-wired pipeline; prints the human run-log
npm run typecheck   # tsc --noEmit
npm run gen-fixture # regenerate test/fixtures/sample.csv (deterministic 10k rows)
```

### Sample run-log (`npm run demo`)

```
1 · read-delimited → sales
    read .../sample.csv  (delimiter ',', 4 columns detected)
    parse fidelity: 9,953/10,000 ok (47 unparsed)
    schema: +id:number, +region:string, +amount:number, +signup_date:date(YYYY-MM-DD)
    conservation: 9,953 + 47 = 10,000 (in) ✓
    ⚠ parse-fidelity: 47 of 10,000 rows didn't match the expected column types …

2 · filter → emea_big
    condition: region = "EMEA" and amount > 100
    conservation: 1,991 + 8,009 = 10,000 (in) ✓

3 · derive → with_eur
    amount_eur = round(amount * 1.08, 2)
    schema: +amount_eur:number
    conservation: 1,991 = 1,991 (in) ✓

4 · write-delimited → output
    conservation: 1,991 = 1,991 (out) ✓

— Run completed with 1 warning.
```

Not yet built (by design — later layers): script language, canvas, live preview,
molecular nodes, the Monarch node + full audit-checkpoint system, Tier 2/4, and
the rest of the atomic catalog (join/aggregate/pivot/…).
