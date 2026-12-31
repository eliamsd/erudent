import { describe, expect, test } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { normalizeAnswer } from "@/lib/answers";
import { TOPICS } from "@/lib/mastery";

const ROOT = resolve(__dirname, "../..");
const SCRIPT = join(ROOT, "scripts/import-questions.ts");
const QDIR = join(ROOT, "supabase/questions");
const NAME = "math-amc10-v1.json";
const FILE = join(QDIR, NAME);
const CHECK_TEST = join(ROOT, "tests/math-amc10-check.test.ts");

const AREAS: Record<string, string[]> = {
  algebra: ["Algebra", "System of Equations", "Sequences", "Ratios", "Arithmetic"],
  geometry: ["Geometry"],
  "number theory": ["Number Theory"],
  "counting/probability": ["Combinatorics", "Probability & EV"],
};
const areaOf = (topic: unknown) => Object.keys(AREAS).find((a) => AREAS[a].includes(String(topic)));
const norm = (s: unknown) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "");

type Draft = Record<string, unknown>;

function load(): Draft[] {
  expect(existsSync(FILE), `supabase/questions/${NAME} exists`).toBe(true);
  const data: unknown = JSON.parse(readFileSync(FILE, "utf8"));
  expect(Array.isArray(data)).toBe(true);
  return data as Draft[];
}

const checkOf = (d: Draft) => (d.check && typeof d.check === "object" ? (d.check as Record<string, unknown>) : {});
const isForced = (d: Draft) => !String(checkOf(d).brute_force ?? "").trim().toLowerCase().startsWith("none");

function dryImport(file: string) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NOTION_TOKEN;
  delete env.SUPABASE_SERVICE_ROLE_KEY;
  delete env.NEXT_PUBLIC_SUPABASE_URL;
  const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--file", file, "--dry"], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 50_000,
  });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

describe("math-amc10-v1.json", () => {
  test("40 drafts: ids, pools, level, tiers, topics and flags", () => {
    const items = load();
    expect(items).toHaveLength(40);
    const want: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const n = String(i).padStart(2, "0");
      want.push(`amc10-r${n}`, `amc10-p${n}`);
    }
    expect(items.map((d) => String(d.id)).sort()).toEqual(want.sort());
    for (const d of items) {
      const id = String(d.id);
      expect(d.discipline, id).toBe("math");
      expect(d.level, id).toBe("amc10");
      expect(d.active, id).toBe(false);
      expect(d.pool, id).toBe(id.startsWith("amc10-r") ? "ranked" : "practice");
      expect([2, 3, 4].includes(d.tier as number), `${id} tier`).toBe(true);
      expect((TOPICS as readonly unknown[]).includes(d.topic), `${id} topic`).toBe(true);
      expect(d.choices, id).toBeUndefined();
      expect(d.source, id).toBeUndefined();
      expect(typeof d.prompt === "string" && d.prompt.trim().length > 20, `${id} prompt`).toBe(true);
      expect(typeof d.solution === "string" && d.solution.trim().length >= 30, `${id} solution`).toBe(true);
    }
  });

  test("answers are already-normalized integers or fractions", () => {
    for (const d of load()) {
      expect(typeof d.answer, `${String(d.id)} answer type`).toBe("string");
      expect(normalizeAnswer(String(d.answer)), `${String(d.id)} answer`).toBe(d.answer);
    }
  });

  test("each pool has 20 items covering all four areas and tiers 2-4", () => {
    const items = load();
    for (const pool of ["ranked", "practice"]) {
      const inPool = items.filter((d) => d.pool === pool);
      expect(inPool).toHaveLength(20);
      for (const d of inPool) expect(areaOf(d.topic), `${String(d.id)} topic ${String(d.topic)}`).toBeDefined();
      for (const area of Object.keys(AREAS)) {
        expect(inPool.filter((d) => areaOf(d.topic) === area).length, `${pool} ${area}`).toBeGreaterThanOrEqual(3);
      }
      for (const tier of [2, 3, 4]) {
        expect(inPool.filter((d) => d.tier === tier).length, `${pool} tier ${tier}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  test("every problem records an agreed two-solver check", () => {
    for (const d of load()) {
      const id = String(d.id);
      const c = checkOf(d);
      expect(c.solversAgreed, `${id} solversAgreed`).toBe(true);
      expect(c.computed, `${id} computed matches brute_force`).toBe(isForced(d));
      const solvers = Array.isArray(c.solvers) ? (c.solvers as unknown[]) : [];
      expect(solvers.every((s) => typeof s === "string" && s.trim().length > 0), `${id} solvers`).toBe(true);
      expect(new Set(solvers).size, `${id} distinct solvers`).toBeGreaterThanOrEqual(2);
      expect(typeof c.brute_force === "string" && c.brute_force.trim().length > 0, `${id} brute_force`).toBe(true);
      expect(typeof c.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(c.date) && !Number.isNaN(Date.parse(c.date)), `${id} date`).toBe(true);
    }
  });

  test("no diagrams and no contest attribution", () => {
    for (const d of load()) {
      const id = String(d.id);
      expect(String(d.prompt), id).not.toMatch(/\b(diagram|figure|shown|pictured|image)\b/i);
      for (const field of [d.prompt, d.solution]) expect(String(field), id).not.toMatch(/\b(AMC|AIME|MAA|AoPS)\b|art of problem solving/i);
    }
  });

  test("prompts are unique within the file and across other math files", () => {
    const items = load();
    const mine = items.map((d) => norm(d.prompt));
    expect(new Set(mine).size).toBe(items.length);
    for (const f of readdirSync(QDIR).filter((n) => /^math-.*\.json$/.test(n) && n !== NAME)) {
      const other = JSON.parse(readFileSync(join(QDIR, f), "utf8")) as Draft[];
      const theirs = new Set(other.map((d) => norm(d.prompt)));
      for (const p of mine) expect(theirs.has(p), `duplicate prompt in ${f}`).toBe(false);
    }
  });

  test("at least 28 answers are brute-forced in tests/math-amc10-check.test.ts; the rest say why not", () => {
    const items = load();
    expect(existsSync(CHECK_TEST), "tests/math-amc10-check.test.ts exists").toBe(true);
    const src = readFileSync(CHECK_TEST, "utf8");
    expect(src).toContain(NAME);
    expect(src).toMatch(/normalizeAnswer/);
    const forced = items.filter(isForced);
    expect(forced.length).toBeGreaterThanOrEqual(28);
    for (const d of forced) expect(src, String(d.id)).toMatch(new RegExp(`["'\`]${String(d.id)}["'\`]`));
    for (const d of items.filter((x) => !isForced(x))) {
      expect(String(checkOf(d).brute_force).replace(/^none:?/i, "").trim().length, `${String(d.id)} reason`).toBeGreaterThanOrEqual(10);
    }
  });

  test("import-questions --file --dry accepts all 40 drafts", () => {
    expect(existsSync(FILE), `supabase/questions/${NAME} exists`).toBe(true);
    const r = dryImport(FILE);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/\b40 valid draft\(s\) \(dry run\)/);
    expect(r.out).not.toMatch(/✗/);
  }, 60_000);
});
