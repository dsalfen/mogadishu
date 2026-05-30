# Project Spec — Auditable Data Workflow Tool

> This document is the source of truth for the project. It exists so that any
> builder (including Claude Code across many separate sessions) stays aligned
> with the design intent. When a decision must be made that this document does
> not cover, stop and ask — do not guess on anything marked as a deferred
> decision below.

---

## 1. The spine (the one principle everything serves)

**See and trust at every step.**

Every design choice exists to make the data inspectable and the transformations
trustworthy at every point in a workflow. When two implementations both "work"
but one makes the data harder to see or harder to trust, choose the other one —
even if it is slower or less clever. Auditability is the product, not a feature.

If a proposed approach improves speed, elegance, or convenience at the cost of
inspectability or trust, it is the wrong approach for this tool. Flag it rather
than building it.

---

## 2. What the tool is

A node-based data workflow tool — conceptually an assembly line. A file enters
one end, flows through a series of nodes (stations), each performing one
transformation, and a result exits the other end. Comparable in spirit to
Alteryx, KNIME, and Altair Monarch, but organized around auditability.

The user can build a workflow two ways — a graphical canvas and a written
script — and these are two faces of one underlying definition.

---

## 3. Locked design decisions

These are settled. Do not revisit them without an explicit decision to do so.

### Data model
- **Tabular core.** The single data type flowing between every node is a table
  (rows and typed columns). One type on every wire.
- **Structured escape hatch (deferred build, but reserve for it):** a column may
  eventually hold a nested record/list, with explicit explode/flatten nodes to
  move between flat and nested. Do not build this early; just don't design
  anything that would make it impossible to add later.

### Execution semantics
- **Batch semantics.** Each node runs to completion and produces a complete
  output table before the next node begins. The output of every node is a full,
  inspectable table.
- **NOT streaming.** Streaming is explicitly rejected because it destroys the
  "inspect the output of any node" property that the whole tool depends on.
  Do not introduce streaming even where it would be faster.
- Under-the-hood chunking/spilling for large files is acceptable *only* if it
  preserves batch semantics from the user's point of view (every node still has
  a complete, inspectable output). This is a later optimization, not an early
  concern.

### Schema
- **Static schema propagation.** Each node declares how it transforms its input
  schema, so the schema at every point is known at design time, before any data
  runs. This powers column pickers, pre-run validation, and is itself an audit
  artifact.
- **Graceful degradation to "unknown."** For operations whose output columns
  depend on data values (e.g. pivot), the schema may be "partially known." A
  node must be able to represent and propagate a partially-known schema.

### Node model
- **Atomic nodes:** irreducible single-purpose operations (read, filter, sort,
  join, select, formula, aggregate, union, write, etc.). The primitives.
- **Molecular nodes:** compositions of atomic (or other molecular) nodes,
  wrapped into a single reusable unit that hides its internals on the canvas.
  - A molecule is **defined in script** and **rendered on canvas** — it needs
    both faces working before it can exist.
  - A molecule carries an **interface/contract**: the input schema it expects
    and the output schema it promises. This is what lets it snap into a new
    workflow and be validated like an atomic node.
  - A molecule can be **opened/expanded** to inspect and step through its
    internal atomic steps. This is the same feature that makes a *shared*
    molecule safe to trust — auditing your own and trusting someone else's are
    the same capability.

### Two faces, one definition
- **The script is the source of truth.** The canvas is a bidirectional view of
  the script: every node/edge placed generates script, every line of script
  renders as a node.
- **Round-trip rule (hold this line):** anything buildable by dragging must be
  expressible in script, and anything written must draw itself. If a canvas
  feature has no clean script expression, stop — it is pulling the two faces
  apart.
- The scripting language is a **flow-description language, not a general
  programming language.** It only wires named results together and defines new
  recipes (molecules) from existing verbs. The verbs (how join actually joins)
  are built-in nodes, not written in this language. Do not add general-purpose
  loops/arbitrary logic — that breaks the round-trip and the readability.
- The script must be **readable by a non-developer** (nouns and verbs, e.g.
  cleaned = drop_empty(sales)). Readability is a requirement because the audit
  story depends on people trusting the written flow.

### Live preview (design-time only)
- A side panel shows the data **at the cursor's current node**, computed on a
  **sample** (default: first 200 rows), updating as the user edits.
- The preview belongs to **design time only.** It is a lens for building, never
  the official result. It must never be treated as an audit artifact.
- **A sample can lie.** The preview must always be labeled as a sample and show
  the true total (e.g. "preview: 200 of 10,412,338 rows"). Plan for override
  options later (last-N, random, condition-based selection via a Monarch-style
  "trap" gesture) — but the trap used for preview selection is a **viewing
  lens**, never a real transformation node. Keep that wall solid: a user must
  never confuse "changing what I see" with "changing the data."

### Run vs. preview (two distinct modes)
- **Preview = design time, sample, fast, approximate, no standing.**
- **Run = full file, every row, produces the real result and the audit record.**
- The interface must always make clear which mode the user is in. These two must
  never blur together.

### Auditability mechanics
- Because nodes are pure and deterministic, "step backward" is **not** undoing a
  transform — it is moving the inspection cursor to an earlier node's captured
  output. Implement stepping as cursor movement over materialized outputs, not
  as reverse computation.
- **Checkpoint vs. recompute (policy, refine later):** checkpoint expensive or
  source-touching nodes (file reads, big joins/aggregates, Monarch extractions),
  recompute cheap row-wise nodes on demand. This trades storage for speed; the
  exact policy can be tuned once real runs exist.
- **Run manifest per execution:** record which node versions ran, parameters,
  input file hashes, timestamps, and row counts in/out at each node. This is the
  artifact an auditor actually wants — proof of what happened, reproducibly. The
  manifest and the human-readable run log (Section 3b) are the SAME information
  in two registers: machine-readable record + person-readable narrative.

---

## 3b. The integrity record (twin pillar of the spine)

A node should not merely *transform* data — it should **account for** what it
did. This is the feature most likely to differentiate the tool. The goal is
**integrity / conservation**, NOT "accuracy." The tool cannot know whether a
value is *correct* (it has no ground truth), but it CAN prove that *nothing was
lost, the counts balance, and the totals still add up*. Use the word "integrity"
or "conservation," never "accuracy," in UI and docs.

Four tiers, stacked lightest to heaviest. The design principle is the same as
everywhere else in this tool: **light by default, rigorous when you ask.**

### Tier 1 — Row completeness (ALWAYS ON, free, automatic)
Every node records rows-in and rows-out, and for most nodes an arithmetic that
*must* hold is shown resolving, not just asserted:
- filter: kept + dropped = input
- deduplicate: kept + removed = input
- union: out = in_A + in_B
- join: every output row traces to input rows; report match count + orphans
- sort/select/rename/cast: out = in (reorder/reshape only, no loss)
The user does nothing to get this. It is always present and always recorded.
When a balance is *surprising* (e.g. a join that should match most rows matches
4%), the node flags it.

### Tier 2 — Column-aware conservation checks (OPT-IN, per column)
Some columns invite a deeper check (a sum that should be conserved). The tool
must NOT presume which columns are meaningful (summing a ZIP code is nonsense).
**The user opts in per column** — points at a column and says "track this
through here." Then the node reports value conservation, e.g. a filter:
"Amount total in 1,240,500.00 → out 1,238,900.00 (dropped 1,600.00, 0.13%)."
- **Calculated/derived fields are trackable too.** A formula node that creates
  LineTotal = Amount * Quantity can (a) report a total for the new column at
  the moment of creation, and (b) be tracked downstream exactly like a source
  column. Derived values get the same conservation treatment as original ones.
- Aggregate nodes do **reconciliation**: confirm per-group totals sum back to
  the grand total of the source column.
- DEFAULT: opt-in, not automatic. (Decided: do not auto-sum every numeric
  column; the user invites tracking. Avoids noise and nonsense sums.)

### Tier 3 — The human-readable run log (ALWAYS ON, cheap)
A structured, **per-step list** (NOT a paragraph) — one entry per node, in
execution order. Each entry is the *story* of what happened, technical-specifics
first, in language a person trusts (not a stack trace). This is the run manifest
written for a human; it and the machine manifest are the same information.

Format requirements (decided):
- Numbered list, one card/entry per node, in execution order.
- Each entry names the node AND the result name from the script (ties the log
  back to the workflow — e.g. step "4 · filter → orders_valid").
- Lead with technical specifics: the exact parameters/condition applied, exact
  counts (kept/dropped), schema change (+/− columns, retypes), parse fidelity
  (e.g. "10,000/10,000 ok").
- Show conservation math resolving: "9,940 + 60 = 10,000 ✓", not just "kept
  9,940."
- Opt-in tracked-column lines appear only on steps where tracking was requested.
- Warnings render distinctly and bubble up to a run-level summary ("completed
  with 1 warning").
- Molecular nodes report their own one-line conservation and are expandable into
  their inner per-step log (the log nests like the canvas does).
- Branches are noted ("branch from step 8").

### Tier 4 — The preserved package (OPT-IN, per run, heavyweight)
Optionally, a run preserves the actual inputs and outputs at *every* step —
materialized tables — sealed together with the log and schema/contract record
into one portable package: source files + every intermediate table + final
outputs + human-readable log + machine manifest. Hand someone the package and
they can *verify* every claim the log makes against the real data, step by step,
rather than trusting it. This is time-travel + reproducibility made portable.
- Opt-in because preserving every intermediate for a large, many-node run is a
  lot of storage. Reach for it on runs that warrant it (the quarterly report
  you'll defend, a regulatory submission), not every casual run.
- The exact package FORMAT and how stepping-through it works is DEFERRED to
  Layer 5 (see deferred decisions) — it rides on the audit system.

### Postures on violation (decided: both available)
- **Gentle (default):** always report; a violation is a warning; the run
  completes; the discrepancy is recorded; the user decides.
- **Strict (opt-in per expectation):** a violated expectation can HALT the run
  ("you said this join should have 0 orphans; it had 312; stopping"). The tool
  refuses to produce output the user already said they'd distrust.
- Tier 1 accounting is always-on and always-reported. User-declared expectations
  (Tier 2 and the warn/halt choice) are genuinely OPTIONAL and must be easy.

### Tone caution (a hard requirement, not a nicety)
The automatic tiers (1 and 3) must be FREE — the user does nothing, they are
just always there. The opt-in tiers (2 and 4, and declared expectations) must be
genuinely optional and frictionless to add. The failure mode to avoid: a tool
that nags, or that forces a contract on every node before it will run.
**Automatic-and-silent-until-surprising** is the tone; declared expectations are
an invited power, never a tax.

### Where this lands in the build order
- Tier 1 (row completeness) is part of the engine — build it into nodes from
  Layer 0. It is cheap and foundational.
- Tier 3 (human-readable log) starts as soon as there are runs — Layer 0/1 can
  emit a basic version; it grows richer as nodes do.
- Tier 2 (opt-in column tracking, calculated-field tracking) layers on once the
  relevant nodes exist.
- Tier 4 (preserved package) is a Layer 5 / audit-system concern.

---

## 4. Current scope (start here)

- **The scope is tabular *text*, not CSV specifically.** CSV is just the most
  common member of a family of delimited-text formats. The MVP reads and writes
  tabular text; CSV (comma-delimited) is the default flavor.
- **Reading/writing other formats is explicitly wanted — post-MVP.** The intent
  is to support multiple formats (Excel, JSON, etc.) eventually. Text is the
  MVP boundary, not the ceiling. Do not bake in a CSV-only or text-only
  assumption anywhere that would be costly to unwind. Because of the tabular-core
  decision, new formats only ever touch the reader/writer nodes — the engine,
  schema propagation, canvas, and preview never know or care how a table was
  produced. That is the property to protect.
- **The text family for the MVP:**
  - *Delimited text* — one node, delimiter is a setting (comma/tab/pipe/
    semicolon). CSV = comma default. This is the Layer 0 reader.
  - *Fixed-width text* — a sibling node (columns by character position, not a
    separator). A different principle, so a different node, not a mode. Build
    after delimited.
  - *Unstructured/semi-structured text* — the Monarch node (deferred to Layer 5);
    carves a table out of text via pattern/trap matching.
- **Output mirrors input:** "Write delimited text" with a delimiter setting, not
  "Write CSV." Writing *non-tabular* output (templated reports, nested JSON) is
  a separate, larger, open question — see deferred decisions.
- **Excel (.xlsx) is deferred** — slots in later as just another reader/writer
  node. Do not build it now.

---

## 5. The input node (first real node)

Three stacked jobs:
1. **Read** — bytes to rows/columns. Resolves delimiter, encoding, junk rows to
   skip, quoted fields.
2. **Interpret** — decide each column's type. This is where the schema is born.
3. **Declare** — hand off the data *plus* a schema description, so the next node
   knows its columns before it runs.

Design requirements:
- **Auto-detect, but show your work.** The node may guess delimiter, types, rows
  to skip — but it must *display* what it detected and let the user override any
  of it. A silent guess that's wrong is the failure mode this tool exists to
  prevent. Guesses are suggestions, never hidden decisions.
- **Interpretation failures become audit events.** If rows don't match expected
  types, report it ("47 rows didn't match") as part of the run record — don't
  silently drop or silently crash.
- The reader is one of a **family of text-to-table nodes** that share an output
  contract but differ in how they find columns: delimited (by separator),
  fixed-width (by character position), Monarch (by pattern/trap matching).
  Build delimited first, fixed-width next, Monarch at Layer 5.
- The Monarch-style node (deferred) is the richest cousin of the input node: it
  carves a table out of *non-tabular* text (reports, fixed-width edge cases,
  PDF). Get the plain delimited reader solid first.

---

## 6. Build order (layers — build the spine first, prove each end-to-end)

Governing rule: **build the spine first, prove it end-to-end on the smallest
possible version, then widen.** At each layer, build the fewest features that
prove the layer works, run it end-to-end, then move on. Do not polish one layer
to full breadth before the whole thing works in crude form. Defer hard decisions
to the layer that forces them.

- **Layer 0 — Engine + data model.** A table goes in, pure transformations run,
  a table comes out, results inspectable at each step. A few atomic ops
  (read delimited text [CSV = comma default], filter, write delimited text)
  wired by hand. No UI. Everything above is a view onto this — get it right.
- **Layer 1 — Script as source of truth.** The flow-description language. Engine
  runs workflows *from* script. Establishes the single source of truth before
  anything depends on it. (Developer-only experience at this stage; that's fine.)
- **Layer 2 — Canvas as a view of the script.** Boxes and wires, built as a
  renderer of the script and an editor that writes script back. Enforce the
  round-trip rule now, while workflows are simple.
- **Layer 3 — Live preview.** Attaches to the canvas + a sample run. The layer
  that makes the tool feel alive. Late because it amplifies a working tool but
  can't fix a broken one.
- **Layer 4 — Molecular nodes.** Wrap atomics into reusable boxes; open to
  inspect. Includes **save & reuse your own** molecules to a personal library.
  Forces the molecule-versioning decision (see deferred decisions).
- **Layer 5 — Monarch node + full audit system.** Most specialized; assumes all
  below works. Run manifests, frozen-schema guardrails, step-through history
  with materialized checkpoints. The audit system is the reason for being, but
  it layers onto a working engine.
- **Later layer — Sharing molecules between people.** Versioned, self-contained,
  with provenance. Leans on the audit machinery. Do NOT build before single-user
  molecules are rock solid.

Cross-cutting habits for a non-developer driving this:
- **Run everything end-to-end constantly.** Seeing the data transform is the
  reliable check when code can't be audited by the user directly.
- **Guard the spine relentlessly.** The failure mode is not bad code; it is good
  code that quietly violates a principle. Catch it by checking behavior against
  this document.

---

## 6a. Core working set — atomic node catalog

Organized by what each node does to a table's **shape**. The five families also
map onto schema propagation: each family has a characteristic *schema effect*
(none / add / remove / rename / retype / combine / partially-known). That
vocabulary of effects IS the contract the schema-propagation engine implements.

Every node ALSO carries an integrity accounting (Section 3b, Tier 1, always on)
and the relevant conservation/reconciliation check for its family: filter/
deduplicate report kept+dropped=input; join reports match count + orphans;
union reports out=A+B; aggregate reconciles group totals to the grand total;
cast/read report parse fidelity. Calculated fields (formula node) are trackable
like source columns.

**In / out**
- *Read delimited text* — text to table; schema is *created* here. (CSV = comma
  default.) Layer 0.
- *Write delimited text* — table to file; terminal node, no output schema.
  Layer 0.

**Row operations** (change which rows; columns untouched — schema effect: none)
- *Filter* — keep rows meeting a condition. Layer 0.
- *Sort* — reorder rows; deterministic ordering aids audit comparability.
- *Deduplicate* — drop repeated rows (all columns or by key).
- *Sample / limit* — take first N or random N. A REAL node, distinct from the
  preview's sample lens.

**Column operations** (change which columns; rows untouched)
- *Select / drop columns* — schema effect: removes columns.
- *Rename* — schema effect: renames columns.
- *Formula / derive* — add a computed column; schema effect: *adds* a column
  with an inferred type. The deepest node — contains a small expression language
  (which must obey the same readability principle as the main script). One of
  the Layer 0 set.
- *Change type / cast* — reinterpret a column's type; the companion to the
  reader's interpretation — how a user *fixes* a wrong guess.

**Grain operations** (change what a row means)
- *Aggregate / group-by* — collapse many rows into summaries; schema effect:
  output is group keys + computed aggregates. First node where schema
  propagation gets interesting. Part of the early-useful set.
- *Pivot / unpivot* — reshape long<->wide; schema effect: **partially-known**
  (output columns depend on data values). This is the node that forces the
  unknown-schema machinery. Build LAST of this set.

**Multi-table operations** (combine tables — first nodes with TWO inputs)
- *Join* — match rows from two tables on a key; schema effect: combination of
  both inputs' columns. First two-input node — has canvas/script implications
  (a box with two incoming wires; the round-trip rule must handle merging, not
  just chaining).
- *Union / append* — stack two same-shaped tables; schema effect: unchanged, or
  the node must reconcile column mismatches with a clear rule.

**Suggested build sub-order within the set:** Read + Write + Filter + Formula
(Layer 0 starter) → Select + Sort + Aggregate (early-useful) → Join (two-input
step-up) → the rest → Pivot (last; forces unknown-schema work).

---

## 7. Deferred decisions (do not guess — ask when forced)

1. **Molecule versioning.** When a molecule is improved, do existing uses stay
   frozen at the old version, or update to the new one? Leading candidate:
   shared/saved molecules carry a version number, existing uses stay put until
   the user chooses to update, and the user can see exactly what changed between
   versions. Decide before/at Layer 4.
2. **Checkpoint vs. recompute policy.** Which intermediate outputs persist to
   disk vs. recompute on demand. Decide once real runs exist (Layer 3+).
3. **Frozen schema as guardrail.** Should the input node's detected schema be
   frozen into the workflow, so a later file that doesn't match is rejected?
   Appealing for audit, trades away flexibility. Decide at Layer 5.
4. **Molecule dependency packaging.** When a shared molecule depends on other
   molecules, it should be self-contained (packs copies of what it needs).
   Confirm at the sharing layer.
5. **Sample representativeness.** Beyond first-200 and the override modes, how
   the preview picks rows so it doesn't mislead. Refine during Layer 3.
6. **Reader/writer format roadmap.** Which non-text formats to add after MVP and
   in what order (Excel, JSON, etc.). New formats should touch only reader/writer
   nodes, never the engine. Decide post-MVP.
7. **Non-tabular output.** Whether to support writing non-tabular output
   (templated reports, nested JSON) — a separate, larger capability than writing
   delimited text. Open; likely far down the road. Decide if/when it comes up.
8. **Preserved package format.** The exact file format of the Tier 4 preserved
   package (Section 3b) and how stepping-through it works. Rides on the audit
   system. Decide at Layer 5.

---

## 8. Glossary

- **Node / station** — one transformation in the workflow.
- **Atomic node** — irreducible single-purpose operation.
- **Molecular node** — a reusable box built from other nodes; openable for audit.
- **Canvas** — the graphical face (boxes and wires).
- **Script** — the written face; the source of truth.
- **Preview** — design-time, sample-based view of data at the cursor.
- **Run** — full-file execution producing the real result + audit record.
- **Run manifest** — the per-execution audit record (versions, params, hashes,
  timestamps, row counts).
- **Trap** — a "point at an example to describe the rows you mean" gesture;
  borrowed from Monarch. Used as a viewing lens for preview selection, and
  (separately) inside a real filtering node. Keep the two uses distinct.
- **Integrity record** — the four-tier accounting that proves conservation
  (Section 3b). Use "integrity"/"conservation," never "accuracy."
- **Data contract** — what a node promises about completeness/conservation; the
  twin of the schema contract.
- **Conservation check** — the always-on arithmetic that must balance for a node
  (kept + dropped = input, etc.), shown resolving.
- **Reconciliation** — a deeper check that totals still add up (e.g. aggregate
  group totals sum to the grand total).
- **Run log** — the always-on, per-step, human-readable narrative of a run;
  the run manifest in person-readable register.
- **Preserved package** — opt-in sealed bundle of all inputs, intermediates,
  outputs, log, and manifest for a run; lets others verify rather than trust.
- **Expectation** — a user-declared belief about a step ("0 orphans"), checked
  every run; can be set to warn (default) or halt (strict).
