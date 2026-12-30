import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { isValidSubtopicId } from "@/lib/medicine";

// No database: checks the medicine-ranked-v1.json drafts against the MCAT tree, the ranked-draft rules
// and the practice banks (medicine-practice-v0.json, medicine-practice-v1.json) before they're imported.

type Draft = {
  id: string;
  pool: string;
  discipline: string;
  section: string;
  topic: string;
  subtopic: string;
  tier: number;
  area: string;
  prompt: string;
  choices: string[];
  answer: number;
  solution: string;
  source: string;
  check: { answer: number; date: string };
  active: boolean;
};

const ROOT = resolve(__dirname, "../..");
const RANKED = join(ROOT, "supabase/questions/medicine-ranked-v1.json");
const ranked = JSON.parse(readFileSync(RANKED, "utf8")) as Draft[];
const practiceV0 = JSON.parse(readFileSync(join(ROOT, "supabase/questions/medicine-practice-v0.json"), "utf8")) as Draft[];
const practiceV1 = JSON.parse(readFileSync(join(ROOT, "supabase/questions/medicine-practice-v1.json"), "utf8")) as Draft[];
const SCRIPT = join(ROOT, "scripts/import-questions.ts");

const ALLOWED_HOSTS = ["nih.gov", "cdc.gov", "openstax.org", "medlineplus.gov", "who.int", "fda.gov", "cancer.gov"];
const DOSING = /\b(mg|doses?|dosage|dosing)\b|ml\s*\/\s*kg/i;
const SECOND_PERSON = /\b(you|your|yours|yourself)\b/i;

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const isIsoDate = (v: unknown) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

function allowedSource(v: unknown): boolean {
  if (typeof v !== "string") return false;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.pathname.replace(/\/+$/, "").length === 0) return false;
  const h = u.hostname.toLowerCase();
  return ALLOWED_HOSTS.some((a) => h === a || h.endsWith(`.${a}`));
}

describe("medicine ranked bank v1 file", () => {
  test("is an array of 100 drafts", () => {
    expect(Array.isArray(ranked)).toBe(true);
    expect(ranked).toHaveLength(100);
  });

  test("every draft is a ranked, inactive medicine draft with a valid subtopic, tier, choices and answer", () => {
    for (const q of ranked) {
      expect(q.id, q.id).toMatch(/^rk1-[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(q.pool, q.id).toBe("ranked");
      expect(q.active, q.id).toBe(false);
      expect(q.discipline, q.id).toBe("medicine");
      expect(q.section, q.id).not.toBe("cars");
      expect(isValidSubtopicId(q.section, q.topic, q.subtopic), q.id).toBe(true);
      expect(Number.isInteger(q.tier) && q.tier >= 1 && q.tier <= 6, q.id).toBe(true);
      expect(["anatomy", "physiology", "disease", "pharmacology"], q.id).toContain(q.area);
      expect(q.prompt.trim().length, q.id).toBeGreaterThan(0);
      expect(q.solution.trim().length, q.id).toBeGreaterThan(0);
      expect([4, 5], q.id).toContain(q.choices.length);
      expect(new Set(q.choices.map(normalize)).size, q.id).toBe(q.choices.length);
      expect(Number.isInteger(q.answer), q.id).toBe(true);
      expect(q.answer, q.id).toBeGreaterThanOrEqual(0);
      expect(q.answer, q.id).toBeLessThan(q.choices.length);
    }
  });

  test("ids are unique", () => {
    const ids = ranked.map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("every draft has an allowed-host https source and a passing check", () => {
    for (const q of ranked) {
      expect(allowedSource(q.source), `${q.id}: ${q.source}`).toBe(true);
      expect(q.check.answer, q.id).toBe(q.answer);
      expect(isIsoDate(q.check.date), q.id).toBe(true);
    }
  });

  test("no dosing keywords and no second person", () => {
    for (const q of ranked) {
      for (const t of [q.prompt, q.solution, ...q.choices]) {
        expect(DOSING.test(t), `${q.id}: ${t}`).toBe(false);
        expect(SECOND_PERSON.test(t), `${q.id}: ${t}`).toBe(false);
      }
    }
  });

  test("covers every tier and the area minimums", () => {
    for (const t of [1, 2, 3, 4, 5, 6]) expect(ranked.filter((q) => q.tier === t).length, `tier ${t}`).toBeGreaterThanOrEqual(5);
    const area = (a: string) => ranked.filter((q) => q.area === a).length;
    expect(area("anatomy")).toBeGreaterThanOrEqual(15);
    expect(area("physiology")).toBeGreaterThanOrEqual(15);
    expect(area("disease")).toBeGreaterThanOrEqual(15);
    expect(area("pharmacology")).toBeGreaterThanOrEqual(10);
  });

  test("answer key is balanced", () => {
    const byIndex = new Map<number, number>();
    let longestIsAnswer = 0;
    for (const q of ranked) {
      byIndex.set(q.answer, (byIndex.get(q.answer) ?? 0) + 1);
      const lens = q.choices.map((c) => c.length);
      const max = Math.max(...lens);
      if (lens[q.answer] === max && lens.filter((l) => l === max).length === 1) longestIsAnswer++;
    }
    expect(byIndex.size).toBeGreaterThanOrEqual(3);
    for (const [idx, n] of byIndex) expect(n, `answer index ${idx}`).toBeLessThanOrEqual(40);
    expect(longestIsAnswer).toBeLessThanOrEqual(50);
  });
});

describe("medicine ranked bank vs practice banks", () => {
  const practice = [...practiceV0, ...practiceV1];

  test("no id is shared with medicine-practice-v0.json or medicine-practice-v1.json", () => {
    const ids = new Set(practice.map((q) => q.id));
    expect(ranked.filter((q) => ids.has(q.id)).map((q) => q.id)).toEqual([]);
  });

  test("no normalized prompt is shared with the practice banks or repeated within the ranked bank", () => {
    const prompts = new Set(practice.map((q) => normalize(q.prompt)));
    expect(ranked.filter((q) => prompts.has(normalize(q.prompt))).map((q) => q.id)).toEqual([]);
    const own = ranked.map((q) => normalize(q.prompt));
    expect(own.filter((p, i) => own.indexOf(p) !== i)).toEqual([]);
  });
});

describe("import-questions --file accepts the ranked bank", () => {
  test("--file ranked --dry validates 100 drafts without any env", () => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NOTION_TOKEN;
    delete env.SUPABASE_SERVICE_ROLE_KEY;
    delete env.NEXT_PUBLIC_SUPABASE_URL;
    const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--file", RANKED, "--dry"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
      timeout: 50_000,
    });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    expect(r.status, out).toBe(0);
    expect(out).toMatch(/\b100\b/);
  }, 60_000);
});
