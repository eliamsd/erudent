import { beforeAll, describe, expect, test } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createDb, seedQuestions, type Db } from "../db/harness";

const ROOT = resolve(__dirname, "../..");
const SCRIPT = join(ROOT, "scripts/import-questions.ts");
const MED_V0 = join(ROOT, "supabase/questions/medicine-practice-v0.json");
const MED_RANKED = join(ROOT, "supabase/questions/medicine-ranked-v1.json");
const DIR = mkdtempSync(join(tmpdir(), "math-drafts-"));

function dry(file: string) {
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

function writeFixture(name: string, data: unknown) {
  const p = join(DIR, name);
  writeFileSync(p, JSON.stringify(data, null, 2));
  return p;
}

const base = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  discipline: "math",
  topic: "Algebra",
  tier: 2,
  level: "amc10",
  prompt: "If 4x = 3, what is x?",
  answer: "3/4",
  solution: "Divide both sides by 4.",
  active: false,
  check: { solversAgreed: true, computed: true, date: "2026-12-30" },
  ...over,
});

const without = (o: Record<string, unknown>, key: string): Record<string, unknown> => {
  const copy: Record<string, unknown> = { ...o };
  delete copy[key];
  return copy;
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("import-questions --file --dry with math drafts", () => {
  test("valid math drafts across all three levels pass without any env", () => {
    const file = writeFixture("valid.json", [
      base("math-amc10-1"),
      base("math-amc12-1", { level: "amc12", topic: "Number Theory", tier: 4, answer: "-12" }),
      base("math-aime-1", { level: "aime", topic: "Probability & EV", tier: 6, answer: "007", pool: "practice" }),
    ]);
    const r = dry(file);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/\b3 valid draft/);
    expect(r.out).not.toMatch(/✗/);
  }, 60_000);

  test("each invalid math draft is reported and nothing is written", () => {
    const bad: Record<string, unknown>[] = [
      base("bad-exponent-answer", { answer: "1e3" }),
      base("bad-junk-answer", { answer: "seven" }),
      base("bad-has-choices", { choices: ["1", "2", "3", "4"] }),
      base("bad-topic", { topic: "Anatomy" }),
      base("bad-tier", { tier: 7 }),
      base("bad-level", { level: "amc8" }),
      without(base("bad-no-level"), "level"),
      base("bad-empty-solution", { solution: "   " }),
      without(base("bad-no-check"), "check"),
      base("bad-check-solvers", { check: { solversAgreed: "yes", computed: true, date: "2026-12-30" } }),
      base("bad-check-computed", { check: { solversAgreed: true, date: "2026-12-30" } }),
      base("bad-check-date", { check: { solversAgreed: true, computed: true, date: "yesterday" } }),
      base("bad-active", { active: true }),
      base("bad-discipline", { discipline: "physics" }),
    ];
    const file = writeFixture("invalid.json", [base("good-control"), ...bad]);
    const r = dry(file);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toMatch(/Nothing was written/);
    for (const d of bad) expect(r.out, String(d.id)).toMatch(new RegExp(`✗ ${esc(String(d.id))}:`));
    expect(r.out).not.toMatch(/✗ good-control:/);
  }, 60_000);

  test("existing medicine files still validate as before", () => {
    const v0 = dry(MED_V0);
    expect(v0.status, v0.out).toBe(0);
    expect(v0.out).toMatch(/\b60 valid draft/);
    const ranked = dry(MED_RANKED);
    expect(ranked.status, ranked.out).toBe(0);
    expect(ranked.out).toMatch(/\b100 valid draft/);
  }, 60_000);

  test("a medicine draft without choices is still rejected (medicine rules unchanged)", () => {
    const med = (JSON.parse(readFileSync(MED_V0, "utf8")) as Record<string, unknown>[])[0];
    const noChoices = without(med, "choices");
    const file = writeFixture("med-bad.json", [{ ...noChoices, id: "med-no-choices", answer: "3/4" }]);
    const r = dry(file);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toMatch(/✗ med-no-choices:/);
  }, 60_000);

  test("the script knows the allowed levels and writes level on insert", () => {
    const src = readFileSync(SCRIPT, "utf8");
    for (const l of ["amc10", "amc12", "aime"]) expect(src).toContain(`"${l}"`);
    expect(src).toMatch(/\blevel\s*:/);
  });
});

describe("questions.level column", () => {
  let db: Db;
  beforeAll(async () => {
    db = await createDb();
    await seedQuestions(db);
  }, 180_000);

  type LevelRow = { level: string | null };

  const insert = (level: string | null) =>
    db.query<LevelRow>(
      `insert into questions (tier, topic, prompt, answer, pool, level) values (1, 'Algebra', 'q ' || gen_random_uuid(), '3', 'practice', $1) returning level`,
      [level],
    );

  test("existing rows have a null level", async () => {
    const r = await db.query<{ n: number }>(`select count(*)::int as n from questions where level is not null`);
    expect(r.rows[0].n).toBe(0);
    const total = await db.query<{ n: number }>(`select count(*)::int as n from questions`);
    expect(total.rows[0].n).toBeGreaterThan(0);
  });

  test("accepts amc10, amc12, aime and null", async () => {
    for (const l of ["amc10", "amc12", "aime", null]) {
      let got: string | null;
      try {
        const r = await insert(l);
        got = r.rows[0].level;
      } catch (e) {
        got = `ERR ${(e as Error).message}`;
      }
      expect(got, String(l)).toBe(l);
    }
  });

  test("rejects any other level", async () => {
    for (const l of ["amc8", "", "AIME"]) {
      let failed = false;
      try {
        await insert(l);
      } catch (e) {
        failed = !/column "level".*does not exist/i.test((e as Error).message);
      }
      expect(failed, `level ${JSON.stringify(l)} should violate the check constraint`).toBe(true);
    }
  });
});
