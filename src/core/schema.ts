/**
 * Schema — the static, design-time description of a table's columns.
 *
 * Two DISTINCT, deliberately non-conflated levels of "unknown" (SPEC §3, plan):
 *   - ColumnType.unknown  = "this column exists, but its type is unknown."
 *   - Schema.known:false  = "we don't even know what columns will exist."
 *                           (pivot/unpivot land here later — see SPEC §6a.)
 *
 * Static schema propagation (SPEC §3) means every node can declare how it
 * reshapes the schema BEFORE any data runs. That powers column pickers,
 * pre-run validation, and is itself an audit artifact.
 */

/** A column's interpreted type. Tagged union so record/list can be added later
 *  without touching call sites (the "structured escape hatch", SPEC §3). */
export type ColumnType =
  | { t: "string" }
  | { t: "number" }
  | { t: "boolean" }
  | { t: "date"; format?: string }
  | { t: "unknown" };

export interface Field {
  name: string;
  type: ColumnType;
}

/**
 * A Schema is either fully known (we have the complete field list) or
 * partially known (we have the fields we know about, but more columns may
 * appear at runtime — `openColumns: "dynamic"`).
 *
 * Every `propagateSchema` MUST total-handle the `known: false` case — no node
 * is allowed to assume `fields` is complete.
 */
export type Schema =
  | { known: true; fields: Field[] }
  | { known: false; fields: Field[]; openColumns: "dynamic"; note?: string };

export function knownSchema(fields: Field[]): Schema {
  return { known: true, fields };
}

export function findField(schema: Schema, name: string): Field | undefined {
  return schema.fields.find((f) => f.name === name);
}

export function hasField(schema: Schema, name: string): boolean {
  if (findField(schema, name) !== undefined) return true;
  // In a partially-known schema, an unlisted name MIGHT exist at runtime, so we
  // cannot prove its absence. Callers that need certainty check `schema.known`.
  return false;
}

export function columnTypeToString(t: ColumnType): string {
  switch (t.t) {
    case "date":
      return t.format ? `date(${t.format})` : "date";
    default:
      return t.t;
  }
}

export function fieldToString(f: Field): string {
  return `${f.name}:${columnTypeToString(f.type)}`;
}

/** Structural type equality (used by schema-delta detection). */
export function columnTypesEqual(a: ColumnType, b: ColumnType): boolean {
  if (a.t !== b.t) return false;
  if (a.t === "date" && b.t === "date") return a.format === b.format;
  return true;
}

/**
 * Schema delta — the human/machine record of how one node reshaped the schema
 * (SPEC §3b Tier 3: "schema change (+/− columns, retypes)"). Computed purely
 * from before/after so it can never disagree with what actually happened.
 */
export interface SchemaDelta {
  added: Field[];
  removed: Field[];
  retyped: { name: string; from: ColumnType; to: ColumnType }[];
  /** Did the "do we know the columns?" level change? */
  knownChanged: { from: boolean; to: boolean } | null;
}

export function diffSchema(before: Schema | null, after: Schema): SchemaDelta {
  const beforeFields = before?.fields ?? [];
  const beforeByName = new Map(beforeFields.map((f) => [f.name, f]));
  const afterByName = new Map(after.fields.map((f) => [f.name, f]));

  const added: Field[] = [];
  const removed: Field[] = [];
  const retyped: SchemaDelta["retyped"] = [];

  for (const f of after.fields) {
    const prev = beforeByName.get(f.name);
    if (!prev) added.push(f);
    else if (!columnTypesEqual(prev.type, f.type)) {
      retyped.push({ name: f.name, from: prev.type, to: f.type });
    }
  }
  for (const f of beforeFields) {
    if (!afterByName.has(f.name)) removed.push(f);
  }

  const beforeKnown = before === null ? true : before.known;
  const knownChanged =
    beforeKnown === after.known ? null : { from: beforeKnown, to: after.known };

  return { added, removed, retyped, knownChanged };
}
