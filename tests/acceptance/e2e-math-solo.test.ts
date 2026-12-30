import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for #626: e2e/math-solo.spec.ts covers practice, a full sprint run, and the profile/rankings/settings pages.

const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const SPEC = "e2e/math-solo.spec.ts";

function spec(): string {
  const file = root(SPEC);
  expect(existsSync(file), `${SPEC} should exist`).toBe(true);
  return readFileSync(file, "utf8");
}

/** Source without comments, so checks look at code only. */
const code = () =>
  spec()
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");

describe("math-solo spec wiring", () => {
  test("imports test, expect, loginAs, step and requireLocalSupabase from ./helpers", () => {
    const src = code();
    const imports = [...src.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["']\.\/helpers(?:\.ts)?["']/g)]
      .flatMap((m) => m[1].split(","))
      .map((s) => s.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, ""))
      .filter(Boolean);
    for (const name of ["test", "expect", "loginAs", "step", "requireLocalSupabase"]) {
      expect(imports, `${name} should be imported from ./helpers`).toContain(name);
    }
    expect(src).not.toMatch(/import\s*\{[^}]*\b(test|expect)\b[^}]*\}\s*from\s*["']@playwright\/test["']/);
  });

  test("uses the local guard and signs in as alice", () => {
    const src = code();
    expect(src).toMatch(/requireLocalSupabase\(\s*\)/);
    expect(src).toMatch(/loginAs\(\s*page\s*,\s*["']alice["']/);
    expect(src).toMatch(/\bstep\(\s*page\b/);
  });

  test("no Supabase clients, credentials, eval or skipped tests", () => {
    const src = code();
    expect(src).not.toMatch(/@supabase\//);
    expect(src).not.toMatch(/createClient/);
    expect(src).not.toMatch(/service_role|SERVICE_ROLE|SUPABASE_[A-Z_]*KEY|LOCAL_TEST_PASSWORD/);
    expect(src).not.toMatch(/\beval\s*\(/);
    expect(src).not.toMatch(/new\s+Function\b/);
    expect(src).not.toMatch(/\.(only|fixme)\s*\(/);
    expect(src).not.toMatch(/\btest\.skip\s*\(|describe\.skip\s*\(/);
  });
});

describe("coverage", () => {
  test("practice: right, wrong, skip, with the outcome checked", () => {
    const src = code();
    expect(src).toMatch(/["'`]\/practice/);
    expect(src).toMatch(/skip/i);
    expect(src).toMatch(/Correct/);
    expect(src).toMatch(/Not quite/);
    expect(src).toMatch(/Skipped/);
  });

  test("sprint: full-length run, checked as saved and verified", () => {
    const src = code();
    expect(src).toMatch(/["'`]\/sprint/);
    expect(src).toMatch(/test\.setTimeout\(|timeout\s*:/);
    // The run must end naturally: no custom short duration and no fake clock.
    expect(src).not.toMatch(/erudent-sprint-custom|SPRINT_SETTINGS_KEY|durationSec|\.clock\./);
    expect(src).toMatch(/verified/);
    expect(src).toMatch(/sprint_runs|\/sprint\/history/);
    expect(src).toMatch(/runId/);
  });

  test("profile, rankings and settings pages", () => {
    const src = code();
    expect(src).toMatch(/["'`]\/u\//);
    expect(src).toMatch(/["'`]\/rankings/);
    expect(src).toMatch(/["'`]\/settings/);
  });
});
