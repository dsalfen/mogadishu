# Mogadishu — Layer 0 Engine (headless Node + TypeScript)

## Goal
Smallest end-to-end proof of the spine ("see and trust at every step"):
a CSV reads in, runs through read → filter → derive → write wired BY HAND,
a COMPLETE inspectable table comes out — with the integrity record
(Tier 1 row-conservation + Tier 3 human run-log + machine manifest) built
into every node from the first commit. No script language (Layer 1), no
canvas (Layer 2), no preview (Layer 3).

Non-negotiable: the record is produced by the SAME code path as the data,
by the node itself, every run — never reconstructed after the fact.

## Scope
IN: core type model; 4 atomic nodes (read delimited, filter, formula/derive,
write delimited); ONE shared expression language for filter+formula; Tier 1
(always-on, shown resolving) + Tier 3 (per-step run-log) + machine manifest;
a tiny CLI/test harness that hand-wires the nodes.
OUT (don't preclude): script lang, canvas, preview, molecules, Monarch/full
audit-checkpoint system; join/union/aggregate/pivot/sort/dedupe/select/rename/
cast/sample; Tier 2 & Tier 4; disk spill; non-text formats; fixed-width reader.

## Design decisions honored
Tabular core (one table type per wire) · Batch semantics (complete output per
node, not streaming) · Static schema propagation (known before data; partial/
unknown schema first-class) · Pure & deterministic nodes (step-back = cursor
move, not recompute; reads hash input; sampling seeded) · Integrity not
"accuracy" (conservation shown resolving; silent-until-surprising).

## Core types (src/core/)
Cell — failed parse is a distinct, inspectable value, NEVER null and NEVER throw:
  type Cell =
    | { kind:"value"; v: string|number|boolean|DateValue }
    | { kind:"null" }
    | { kind:"unparsed"; raw:string; reason:string }   // kept & audited
  (DateValue = {epochMs; tz?} so the wire stays JSON-serializable.)
  TRIPWIRE: anyone proposing coerce-or-null on parse failure is trading
  inspectability for convenience — reject in review.

ColumnType — tagged union (grows record/list later without touching call sites):
  {t:"string"}|{t:"number"}|{t:"boolean"}|{t:"date";format?}|{t:"unknown"}

Table — COLUMN-MAJOR (model is typed columns; per-column conservation + formula
  are natural). Row inspection is a cheap derived view. Table is an INTERFACE
  (in-memory impl now; future chunked/spilled impl satisfies same interface):
    interface Column { name; type:ColumnType; cells:Cell[] }
    interface Table  { schema:Schema; columns:Column[]; rowCount:number /* row(i), head(n) */ }

Schema — partially-known is first-class, two DISTINCT non-conflated levels:
  type Schema =
    | { known:true;  fields:Field[] }
    | { known:false; fields:Field[]; openColumns:"dynamic"; note? }
  ColumnType.unknown = "column exists, type unknown";
  Schema.known:false = "don't know what columns exist" (pivot, later).
  Every propagateSchema must total-handle known:false (no node assumes fields complete).

IntegrityRecord — conservation as labeled terms + pluggable relation, NOT a bool,
  NOT in===out (so join fan-out fits later by ADDING terms):
    interface ConservationCheck {
      rowsIn; terms:{label;count}[]; rowsOut;
      relation:"terms-sum-to-in"|"terms-sum-to-out"|"custom";
      holds; surprising; surpriseReason?;
    }
    interface IntegrityRecord {
      conservation:ConservationCheck;
      parseFidelity?:{total;parsed;unparsed};
      warnings:Warning[];
    }

RunRecord — ONE source, two registers:
    interface StepRecord { index; nodeKind; nodeVersion; resultName; params;
      schemaBefore; schemaAfter; schemaDelta; integrity; inputHashes?; startedAt; finishedAt }
    interface RunRecord { runId; steps:StepRecord[];
      summary:{status:"ok"|"completed-with-warnings"; warningCount} }
  Machine register = JSON.stringify(runRecord). Human register =
  pure renderLog(runRecord) → per-step list, technical specifics first,
  conservation shown resolving, warnings distinct + rolled up. They can't disagree.

## Node contract (src/core/node.ts)
  interface Node<P> {
    kind; version; params:P;
    propagateSchema(inputs: Schema[]): SchemaResult;        // PHASE 1, before data, pure over schemas, returns problems[]
    execute(inputs: Table[], ctx: ExecContext): NodeResult; // PHASE 2, full output table + integrity record
  }
  interface ExecContext { seed:number; io:IoPort }          // only read touches io; sampling derives from seed
  interface NodeResult { table:Table; integrity:IntegrityRecord }
- Inputs are ARRAYS → 0-input (read), 1-input (filter/derive), N-input (join, later)
  with no signature change. execute MUST return table+record together (always-on).
  Same interface reused by Layer 1 script engine with no rework.

## Shared expression language (src/expr/) — one, not two
A filter is "an expression expected to be boolean"; a formula is "an expression of
inferred type." Same parser/evaluator/inferType → cannot drift.
- Scope (non-developer readable): number/string/bool literals; column refs
  (amount or [order total]); arithmetic + - * / %; comparison = != < <= > >=
  (use =, not ==); boolean: and or not (words); tiny function registry
  (upper trim len round isnull …).
- Hand-written recursive-descent/Pratt parser → AST (Lit|ColRef|Binary|Unary|Call).
- Evaluate per-row, unparsed/null-aware (never throws; preserves conservation).
- inferType(expr, schema) runs in propagateSchema → formula's output type known
  before data; any unknown operand → unknown result, propagated honestly.

## Determinism & checkpoints (src/run/)
- Runner keeps each NodeResult in an in-memory CheckpointStore (put/get) for the
  run; "step to any node" = cursor to stored output (purity makes it authoritative).
  Future DiskCheckpointStore satisfies same interface.
- Read = the one outside-world seam: hashes input bytes (SHA-256) via ctx.io into
  inputHashes; records every detection (delimiter/types/skip-rows) in params —
  guesses recorded, never hidden. Rerun re-hashes; differing hash flags "input changed."
- ctx.seed exists now (no sampling yet) so no non-deterministic node slips in later.

## Module layout
  package.json (type:module, TS, vitest; zero runtime deps for core)  tsconfig.json
  src/core/   table.ts schema.ts node.ts integrity.ts
  src/expr/   ast.ts parser.ts eval.ts infer.ts functions.ts
  src/nodes/  read.ts filter.ts derive.ts write.ts
  src/run/    checkpoint.ts runner.ts run-record.ts render-log.ts manifest.ts
  src/io/     io-port.ts node-fs-io.ts
  src/cli/    demo.ts
  test/       fixtures/sample.csv  *.spec.ts
Pure/testable in isolation: expr/*, core/integrity, core/schema, each nodes/*
(assert output table AND integrity record), run/render-log + run/manifest
(assert both registers encode identical facts). io/ is the only impure module.

## Verification (end-to-end proof)
Fixture test/fixtures/sample.csv: ~10,000 rows, comma-delimited, header
(id, region, amount, signup_date), with ~47 deliberately dirty amount rows
("N/A","12.x") to exercise unparsed + parse fidelity.
Hand-wired pipeline (cli/demo.ts + spec):
  1. read sample.csv  → detect comma; infer amount:number, signup_date:date;
     record detection + file hash; parseFidelity {10000, 9953, 47}.
  2. filter region = "EMEA" and amount > 100  → e.g. 9,940 kept / 60 dropped.
  3. derive amount_eur = round(amount * 1.08, 2)  → inferred number; rowCount unchanged.
  4. write out.csv  (terminal, via ctx.io).
Assert: final table has amount_eur, the 47 unparsed cells still present (not dropped);
whole-chain propagateSchema yields complete design-time schema, zero problems
(negative test: missing-column ref → problem BEFORE execution);
run-log shows conservation resolving (read 9,953+47=10,000 ✓; filter 9,940+60=10,000 ✓;
derive in 9,940 = out 9,940 ✓, +amount_eur:number); manifest from same RunRecord
carries versions/condition/hash/timestamps/identical counts, and a test asserts
both registers report the same numbers; summary rolls up 47 unparsed →
"completed with 1 warning"; two runs → byte-identical output + identical RunRecord
(modulo timestamps); CheckpointStore lets the test fetch node 2's output and inspect it.
Tooling: `npm test` green (unit + e2e); `npm run demo` prints the human run-log.

## Note on the e2e "47 unparsed still present" assertion
The dirty `amount` rows produce `unparsed` cells at the read step. The filter
`region = "EMEA" and amount > 100` legitimately cannot keep a row whose amount
is unparsed (an unparsed operand never satisfies `> 100`), so those rows are
*correctly* counted in the filter's `dropped` term — conservation still holds.
The spine claim ("never silently dropped or coerced") is therefore asserted
where it actually lives: against the **read checkpoint** (and the derive
checkpoint), proving the unparsed cells are preserved as inspectable
`{kind:"unparsed"}` values and never turned into null or silently discarded.
This is cursor-movement over materialized outputs, exactly as designed.
