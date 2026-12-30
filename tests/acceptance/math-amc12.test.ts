import { describe, expect, test } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { normalizeAnswer } from "@/lib/answers";
import { TOPICS } from "@/lib/mastery";

const ROOT = resolve(__dirname, "../..");
const QDIR = join(ROOT, "supabase/questions");
const NAME = "math-amc12-v1.json";
const FILE = join(QDIR, NAME);
const CHECK_TEST = join(ROOT, "tests/math-amc12-check.test.ts");
const SCRIPT = join(ROOT, "scripts/import-questions.ts");

const AREAS: Record<string, string[]> = {
  algebra: ["Algebra", "System of Equations", "Sequences", "Ratios", "Arithmetic"],
  geometry: ["Geometry"],
  "number theory": ["Number Theory"],
  "counting/probability": ["Combinatorics", "Probability & EV"],
};
const areaOf = (topic: unknown) => Object.keys(AREAS).find((a) => AREAS[a].includes(String(topic)));
const norm = (s: unknown) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "");

type Draft = Record<string, unknown>;
const checkOf = (d: Draft) => (d.check && typeof d.check === "object" ? (d.check as Record<string, unknown>) : {});

function load(): Draft[] {
  expect(existsSync(FILE), `supabase/questions/${NAME} exists`).toBe(true);
  const data: unknown = JSON.parse(readFileSync(FILE, "utf8"));
  expect(Array.isArray(data)).toBe(true);
  return data as Draft[];
}

// Stock textbook problems the supervisor flagged; none may come back in any pool.
const STOCK_ANYWHERE: RegExp[] = [
  /banana/i,
  /\bpipes?\b/i,
  /100\s*!|100\s+factorial|factorial\s+of\s+100/i,
  /x\s*\+\s*1\s*\/\s*x/i,
  /\(\s*x\s*-\s*1\s*\)\s*\(\s*x\s*-\s*2\s*\)\s*\(\s*x\s*-\s*3\s*\)/i,
  /\b1\s*(to|through|-|–)\s*999\b/i,
  /\b1,?800\b/,
];
// Single-formula exercises that may live in practice but not in ranked.
const STOCK_RANKED: RegExp[] = [/\bacid\b/i, /7\s*\^\s*\{?\s*2026/];

describe("math-amc12-v1.json", () => {
  test("40 drafts in the shared math format: ids, pools, level, tiers 3-5, flags", () => {
    const items = load();
    expect(items).toHaveLength(40);
    const want: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const n = String(i).padStart(2, "0");
      want.push(`amc12-r${n}`, `amc12-p${n}`);
    }
    expect(items.map((d) => String(d.id)).sort()).toEqual(want.sort());
    for (const d of items) {
      const id = String(d.id);
      expect(d.discipline, id).toBe("math");
      expect(d.level, id).toBe("amc12");
      expect(d.active, id).toBe(false);
      expect(d.pool, id).toBe(id.startsWith("amc12-r") ? "ranked" : "practice");
      expect([3, 4, 5].includes(d.tier as number), `${id} tier`).toBe(true);
      expect((TOPICS as readonly string[]).includes(String(d.topic)), `${id} topic`).toBe(true);
      for (const k of ["choices", "section", "subtopic", "source"]) expect(d[k], `${id}.${k}`).toBeUndefined();
      expect(typeof d.prompt === "string" && d.prompt.trim().length > 20, `${id} prompt`).toBe(true);
      expect(typeof d.solution === "string" && d.solution.trim().length >= 30, `${id} solution`).toBe(true);
    }
  });

  test("answers are normalized integers or fractions", () => {
    for (const d of load()) {
      expect(typeof d.answer, `${String(d.id)} answer type`).toBe("string");
      expect(normalizeAnswer(String(d.answer)), `${String(d.id)} answer`).toBe(d.answer);
    }
  });

  test("each pool covers all four areas and tiers 3-5", () => {
    const items = load();
    for (const pool of ["ranked", "practice"]) {
      const inPool = items.filter((d) => d.pool === pool);
      expect(inPool).toHaveLength(20);
      for (const d of inPool) expect(areaOf(d.topic), `${String(d.id)} topic ${String(d.topic)}`).toBeDefined();
      for (const area of Object.keys(AREAS)) {
        expect(inPool.filter((d) => areaOf(d.topic) === area).length, `${pool} ${area}`).toBeGreaterThanOrEqual(3);
      }
      for (const tier of [3, 4, 5]) {
        expect(inPool.filter((d) => d.tier === tier).length, `${pool} tier ${tier}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  test("every problem has a two-solver check record the importer accepts", () => {
    for (const d of load()) {
      const id = String(d.id);
      const c = checkOf(d);
      expect(c.solversAgreed, `${id} solversAgreed`).toBe(true);
      expect(c.computed, `${id} computed`).toBe(true);
      const solvers = Array.isArray(c.solvers) ? (c.solvers as unknown[]) : [];
      expect(solvers.every((s) => typeof s === "string" && s.trim().length > 0), `${id} solvers`).toBe(true);
      expect(new Set(solvers).size, `${id} distinct solvers`).toBeGreaterThanOrEqual(2);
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

  test("flagged stock textbook problems are gone; ranked has no single-formula stock exercises", () => {
    for (const d of load()) {
      const id = String(d.id);
      const prompt = String(d.prompt);
      for (const re of STOCK_ANYWHERE) expect(prompt, `${id} matches stock pattern ${re}`).not.toMatch(re);
      if (d.pool === "ranked") for (const re of STOCK_RANKED) expect(prompt, `${id} (ranked) matches ${re}`).not.toMatch(re);
    }
  });

  test("prompts are unique within the file and across every other math file", () => {
    const items = load();
    const mine = items.map((d) => norm(d.prompt));
    expect(new Set(mine).size).toBe(items.length);
    for (const f of readdirSync(QDIR).filter((n) => /^math-.*\.json$/.test(n) && n !== NAME)) {
      const other = JSON.parse(readFileSync(join(QDIR, f), "utf8")) as Draft[];
      const theirs = new Set(other.map((d) => norm(d.prompt)));
      for (const p of mine) expect(theirs.has(p), `duplicate prompt in ${f}`).toBe(false);
    }
  });

  test("all 40 answers are brute-forced in tests/math-amc12-check.test.ts (no 'none' reasons)", () => {
    const items = load();
    expect(existsSync(CHECK_TEST), "tests/math-amc12-check.test.ts exists").toBe(true);
    const src = readFileSync(CHECK_TEST, "utf8");
    expect(src).toContain(NAME);
    for (const d of items) {
      const id = String(d.id);
      const bf = String(checkOf(d).brute_force ?? "").trim();
      expect(bf.toLowerCase().startsWith("vitest"), `${id} brute_force starts with vitest`).toBe(true);
      expect(src, id).toMatch(new RegExp(`["'\`]${id}["'\`]`));
    }
  });

  test("the real importer accepts the file with --file --dry and no env", () => {
    expect(existsSync(FILE), `supabase/questions/${NAME} exists`).toBe(true);
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NOTION_TOKEN;
    delete env.SUPABASE_SERVICE_ROLE_KEY;
    delete env.NEXT_PUBLIC_SUPABASE_URL;
    const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--file", FILE, "--dry"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
      timeout: 50_000,
    });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    expect(r.status, out).toBe(0);
    expect(out).toMatch(/\b40 valid draft/);
    expect(out).not.toMatch(/✗/);
  }, 60_000);
});
