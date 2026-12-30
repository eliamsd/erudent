import { describe, expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { isValidSubtopicId } from "@/lib/medicine";

const ROOT = resolve(__dirname, "../..");
const RANKED = join(ROOT, "supabase/questions/medicine-ranked-v1.json");
const V0 = join(ROOT, "supabase/questions/medicine-practice-v0.json");
const V1 = join(ROOT, "supabase/questions/medicine-practice-v1.json");
const DB_TEST = join(ROOT, "tests/db/medicine_ranked_bank.test.ts");
const DOCS = join(ROOT, "docs/medicine-section.md");
const SCRIPT = join(ROOT, "scripts/import-questions.ts");

type Item = Record<string, unknown>;

function load(p: string): Item[] {
  expect(existsSync(p), `${p} should exist`).toBe(true);
  const data = JSON.parse(readFileSync(p, "utf8"));
  expect(Array.isArray(data)).toBe(true);
  return data as Item[];
}

const norm = (s: unknown) =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const ALLOWED_HOSTS = ["nih.gov", "cdc.gov", "openstax.org", "medlineplus.gov", "who.int", "fda.gov", "cancer.gov"];

function allowedSource(v: unknown): boolean {
  if (typeof v !== "string") return false;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  if (u.pathname.replace(/\/+$/, "").length === 0) return false;
  const h = u.hostname.toLowerCase();
  return ALLOWED_HOSTS.some((a) => h === a || h.endsWith(`.${a}`));
}

const isIsoDate = (v: unknown) => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

const DOSING = /\b(mg|doses?|dosage|dosing)\b|ml\s*\/\s*kg/i;
const SECOND_PERSON = /\b(you|your|yours|yourself)\b/i;

const texts = (q: Item) => [q.prompt, q.solution, ...(Array.isArray(q.choices) ? q.choices : [])].map(String);

describe("medicine ranked bank v1", () => {
  test("has exactly 100 items", () => {
    expect(load(RANKED)).toHaveLength(100);
  });

  test("every item is a ranked, inactive, valid medicine draft", () => {
    for (const q of load(RANKED)) {
      const id = String(q.id);
      expect(id, id).toMatch(/^rk1-[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(q.pool, id).toBe("ranked");
      expect(q.discipline, id).toBe("medicine");
      expect(q.active, id).toBe(false);
      expect(q.section, id).not.toBe("cars");
      expect(isValidSubtopicId(q.section, q.topic, q.subtopic), `${id}: ${String(q.subtopic)}`).toBe(true);
      expect(Number.isInteger(q.tier) && (q.tier as number) >= 1 && (q.tier as number) <= 6, id).toBe(true);
      expect(typeof q.prompt === "string" && q.prompt.trim().length > 0, id).toBe(true);
      expect(typeof q.solution === "string" && q.solution.trim().length > 0, id).toBe(true);
      expect(["anatomy", "physiology", "disease", "pharmacology"], id).toContain(q.area);
      expect(Array.isArray(q.choices), id).toBe(true);
      const choices = q.choices as unknown[];
      expect([4, 5], id).toContain(choices.length);
      expect(choices.every((c) => typeof c === "string" && c.trim().length > 0), id).toBe(true);
      expect(new Set(choices.map(norm)).size, id).toBe(choices.length);
      expect(Number.isInteger(q.answer), id).toBe(true);
      expect(q.answer as number, id).toBeGreaterThanOrEqual(0);
      expect(q.answer as number, id).toBeLessThan(choices.length);
    }
  });

  test("ids are unique", () => {
    const ids = load(RANKED).map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("every item has an allowed-host https source and a passing independent check", () => {
    expect(allowedSource("https://www.ncbi.nlm.nih.gov/books/NBK1/")).toBe(true);
    expect(allowedSource("https://evilnih.gov/x")).toBe(false);
    expect(allowedSource("http://www.cdc.gov/flu/")).toBe(false);
    expect(allowedSource("https://openstax.org/")).toBe(false);
    for (const q of load(RANKED)) {
      const id = String(q.id);
      expect(allowedSource(q.source), `${id}: ${String(q.source)}`).toBe(true);
      const check = q.check as Record<string, unknown> | undefined;
      expect(check && typeof check === "object", `${id}: check`).toBe(true);
      expect(check!.answer, `${id}: check.answer`).toBe(q.answer);
      expect(isIsoDate(check!.date), `${id}: check.date`).toBe(true);
    }
  });

  test("no dosing keywords and nothing addressed to a patient", () => {
    for (const q of load(RANKED)) {
      for (const t of texts(q)) {
        expect(DOSING.test(t), `${String(q.id)}: dosing in "${t}"`).toBe(false);
        expect(SECOND_PERSON.test(t), `${String(q.id)}: second person in "${t}"`).toBe(false);
      }
    }
  });

  test("no id or prompt is shared with the practice banks", () => {
    const practice = [...load(V0), ...load(V1)];
    const ids = new Set(practice.map((q) => String(q.id)));
    const prompts = new Set(practice.map((q) => norm(q.prompt)));
    const ranked = load(RANKED);
    expect(ranked.filter((q) => ids.has(String(q.id))).map((q) => q.id)).toEqual([]);
    expect(ranked.filter((q) => prompts.has(norm(q.prompt))).map((q) => q.id)).toEqual([]);
    const own = ranked.map((q) => norm(q.prompt));
    expect(own.filter((p, i) => own.indexOf(p) !== i)).toEqual([]);
  });

  test("covers every tier and all four areas", () => {
    const ranked = load(RANKED);
    for (const t of [1, 2, 3, 4, 5, 6]) {
      expect(ranked.filter((q) => q.tier === t).length, `tier ${t}`).toBeGreaterThanOrEqual(5);
    }
    const area = (a: string) => ranked.filter((q) => q.area === a).length;
    expect(area("anatomy")).toBeGreaterThanOrEqual(15);
    expect(area("physiology")).toBeGreaterThanOrEqual(15);
    expect(area("disease")).toBeGreaterThanOrEqual(15);
    expect(area("pharmacology")).toBeGreaterThanOrEqual(10);
  });

  test("answer key is not skewed by position or longest-choice bias", () => {
    const ranked = load(RANKED);
    const byIndex = new Map<number, number>();
    let longestIsAnswer = 0;
    for (const q of ranked) {
      const a = q.answer as number;
      byIndex.set(a, (byIndex.get(a) ?? 0) + 1);
      const lens = (q.choices as string[]).map((c) => c.length);
      const maxLen = Math.max(...lens);
      if (lens[a] === maxLen && lens.filter((l) => l === maxLen).length === 1) longestIsAnswer++;
    }
    expect(byIndex.size).toBeGreaterThanOrEqual(3);
    for (const [idx, n] of byIndex) expect(n, `answer index ${idx}`).toBeLessThanOrEqual(Math.floor(ranked.length * 0.4));
    expect(longestIsAnswer).toBeLessThanOrEqual(Math.floor(ranked.length * 0.5));
  });
});

describe("bank test and docs", () => {
  test("tests/db/medicine_ranked_bank.test.ts checks the ranked file against both practice files", () => {
    expect(existsSync(DB_TEST), "tests/db/medicine_ranked_bank.test.ts should exist").toBe(true);
    const src = readFileSync(DB_TEST, "utf8");
    expect(src).toContain("medicine-ranked-v1.json");
    expect(src).toContain("medicine-practice-v0.json");
    expect(src).toContain("medicine-practice-v1.json");
    expect(src).toMatch(/toHaveLength\(100\)/);
    expect(src).toContain("--dry");
  });

  test("docs have a ranked section with a verification log that keeps 100", () => {
    const doc = readFileSync(DOCS, "utf8");
    const m = /^#{2,}[^\n]*ranked[^\n]*$/im.exec(doc);
    expect(m, "docs need a heading mentioning ranked").not.toBeNull();
    const section = doc.slice(m!.index);
    expect(section).toContain("medicine-ranked-v1.json");
    expect(section).toContain("`source`");
    expect(section).toContain("`check`");
    const log = /Checked:\s*(\d+)\s*·\s*Fixed:\s*(\d+)\s*·\s*Dropped:\s*(\d+)/.exec(section);
    expect(log, "ranked section needs a 'Checked: N · Fixed: F · Dropped: D' line").not.toBeNull();
    expect(Number(log![1]) - Number(log![3])).toBe(100);
    expect(section).toMatch(/\|\s*id\s*\|\s*action\s*\|\s*reason\s*\|/);
  });
});

describe("import-questions --file accepts the ranked bank", () => {
  test("--file ranked --dry validates 100 drafts without any env", () => {
    expect(existsSync(RANKED), "medicine-ranked-v1.json should exist").toBe(true);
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
