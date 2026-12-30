import { describe, expect, test } from "vitest";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(__dirname, "../..");
const SCRIPT = join(ROOT, "scripts/import-questions.ts");

function runImporter(args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NOTION_TOKEN;
  delete env.SUPABASE_SERVICE_ROLE_KEY;
  delete env.NEXT_PUBLIC_SUPABASE_URL;
  const r = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, ...args], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 50_000,
  });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function tmpJson(name: string, body: string) {
  const dir = mkdtempSync(join(tmpdir(), "med-ranked-"));
  const p = join(dir, name);
  writeFileSync(p, body);
  return p;
}

const good = {
  id: "probe-good",
  discipline: "medicine",
  section: "bio-biochem",
  topic: "organ-systems",
  subtopic: "cardiovascular-system",
  tier: 2,
  prompt: "Which chamber of the heart pumps blood into the aorta?",
  choices: ["Right atrium", "Right ventricle", "Left atrium", "Left ventricle"],
  answer: 3,
  solution: "The left ventricle ejects into the aorta.",
  active: false,
};

const check = { solved_without_key: true, agrees: true, source_supports: true, date: "2026-12-01" };

function ranked(id: string, extra: Record<string, unknown> = {}) {
  return {
    ...good,
    id,
    prompt: `${good.prompt} (${id})`,
    pool: "ranked",
    source: "https://www.ncbi.nlm.nih.gov/books/NBK537337/",
    check,
    ...extra,
  };
}

function without(obj: Record<string, unknown>, key: string) {
  const copy = { ...obj };
  delete copy[key];
  return copy;
}

describe("import-questions --file with ranked drafts", () => {
  test("valid ranked items on every allowed host plus practice items pass --dry", () => {
    const items = [
      ranked("rk-ncbi"),
      ranked("rk-nih", { source: "https://nih.gov/health" }),
      ranked("rk-sub", { source: "https://www.nhlbi.nih.gov/health/heart" }),
      ranked("rk-cdc", { source: "https://www.cdc.gov/heartdisease/" }),
      ranked("rk-openstax", { source: "https://openstax.org/books/anatomy-and-physiology-2e" }),
      ranked("rk-medline", { source: "https://medlineplus.gov/heartdiseases.html" }),
      { ...good, id: "pr-default", prompt: `${good.prompt} (default)` },
      { ...good, id: "pr-explicit", prompt: `${good.prompt} (explicit)`, pool: "practice" },
    ];
    const r = runImporter(["--file", tmpJson("ok.json", JSON.stringify(items)), "--dry"]);
    expect(r.out).not.toMatch(/Missing NOTION_TOKEN/);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/\b8 valid draft\(s\) \(dry run\)/);
  }, 60_000);

  test("each bad ranked item or bad pool is rejected by id and nothing passes", () => {
    const bad: Record<string, Record<string, unknown>> = {
      "bad-host": ranked("bad-host", { source: "https://example.com/heart" }),
      "bad-lookalike": ranked("bad-lookalike", { source: "https://evilnih.gov/heart" }),
      "bad-suffix": ranked("bad-suffix", { source: "https://nih.gov.evil.com/heart" }),
      "bad-http": ranked("bad-http", { source: "http://www.cdc.gov/heart" }),
      "bad-notaurl": ranked("bad-notaurl", { source: "not a url" }),
      "bad-nosource": without(ranked("bad-nosource"), "source"),
      "bad-nocheck": without(ranked("bad-nocheck"), "check"),
      "bad-agrees": ranked("bad-agrees", { check: { ...check, agrees: false } }),
      "bad-truthy": ranked("bad-truthy", { check: { ...check, source_supports: "yes" } }),
      "bad-nokey": ranked("bad-nokey", { check: without(check, "solved_without_key") }),
      "bad-nodate": ranked("bad-nodate", { check: without(check, "date") }),
      "bad-date": ranked("bad-date", { check: { ...check, date: "someday" } }),
      "bad-pool": { ...good, id: "bad-pool", prompt: `${good.prompt} (pool)`, pool: "live" },
    };
    const items = [ranked("fine-one"), ...Object.values(bad)];
    const r = runImporter(["--file", tmpJson("bad.json", JSON.stringify(items)), "--dry"]);
    expect(r.out).not.toMatch(/Missing NOTION_TOKEN/);
    expect(r.status, r.out).not.toBe(0);
    for (const id of Object.keys(bad)) expect(r.out, id).toContain(`${id}:`);
    expect(r.out).not.toContain("fine-one:");
    expect(r.out).not.toMatch(/\d+ valid draft\(s\)/);
  }, 60_000);

  test("a single bad-host ranked item fails the whole file", () => {
    const r = runImporter([
      "--file",
      tmpJson("one.json", JSON.stringify([ranked("solo-bad", { source: "https://wikipedia.org/wiki/Heart" })])),
      "--dry",
    ]);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toContain("solo-bad");
  }, 60_000);

  test("the file upsert writes the validated pool and never source or check", () => {
    const src = readFileSync(SCRIPT, "utf8");
    const start = src.lastIndexOf('.from("questions").upsert(');
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("onConflict", start);
    const row = src.slice(start, end);
    expect(row).toMatch(/\bpool\b/);
    expect(row).not.toMatch(/pool:\s*"practice"\s*,/);
    expect(row).not.toMatch(/\bsource\b/);
    expect(row).not.toMatch(/\bcheck\b/);
    expect(row).toMatch(/active:\s*false/);
  });
});

describe("docs", () => {
  test("docs/medicine-section.md documents pool, source hosts and check", () => {
    const p = join(ROOT, "docs/medicine-section.md");
    expect(existsSync(p)).toBe(true);
    const md = readFileSync(p, "utf8");
    expect(md).toMatch(/\bpool\b/);
    expect(md).toContain("ranked");
    expect(md).toContain("source");
    expect(md).toContain("solved_without_key");
    expect(md).toContain("source_supports");
    for (const host of ["nih.gov", "ncbi.nlm.nih.gov", "cdc.gov", "openstax.org", "medlineplus.gov"]) {
      expect(md, host).toContain(host);
    }
  });
});
