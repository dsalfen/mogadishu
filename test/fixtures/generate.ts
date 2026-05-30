/**
 * Deterministic generator for test/fixtures/sample.csv.
 *
 * 10,000 data rows, comma-delimited, header: id, region, amount, signup_date.
 * Exactly 47 rows have a DIRTY amount ("N/A" or "12.x") to exercise the
 * unparsed-cell path and parse fidelity. Everything else is clean. Fully
 * deterministic so the fixture is stable and runs are byte-reproducible.
 *
 * Run with: npm run gen-fixture
 */

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROW_COUNT = 10_000;
const DIRTY_COUNT = 47;
const REGIONS = ["EMEA", "AMER", "APAC", "LATAM"] as const;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** A clean ISO date derived deterministically from the row index. */
function signupDate(i: number): string {
  const base = Date.UTC(2023, 0, 1);
  const day = 24 * 60 * 60 * 1000;
  const d = new Date(base + (i % 365) * day);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function build(): string {
  // Indices that get a dirty amount: spread across the file, distinct.
  // Stride 211 is coprime with the 4-region cycle, so dirty rows land in EVERY
  // region — including EMEA, which exercises the case where the amount>100
  // filter must correctly DROP an EMEA row whose amount is unparsed.
  const dirty = new Set<number>();
  for (let k = 0; k < DIRTY_COUNT; k++) dirty.add(k * 211 + 5);

  const lines: string[] = ["id,region,amount,signup_date"];
  for (let i = 0; i < ROW_COUNT; i++) {
    const id = i + 1;
    const region = REGIONS[i % REGIONS.length];
    // amounts range ~1..500; some <=100 so the amount>100 filter actually drops rows.
    const amountNum = ((i * 37) % 500) + 1;
    const amount = dirty.has(i) ? (i % 2 === 0 ? "N/A" : "12.x") : String(amountNum);
    lines.push(`${id},${region},${amount},${signupDate(i)}`);
  }
  return lines.join("\n") + "\n";
}

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "sample.csv");
writeFileSync(out, build(), "utf-8");

// A small report so a human can see what was generated.
let dirtyCount = 0;
for (let k = 0; k < DIRTY_COUNT; k++) dirtyCount++;
console.log(`wrote ${out}: ${ROW_COUNT} rows, ${dirtyCount} dirty amount rows`);
