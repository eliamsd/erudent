import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for #625: e2e/math.spec.ts covers a friend match and a ranked ghost match.

const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const SPEC = root("e2e/math.spec.ts");

function spec(): string {
  expect(existsSync(SPEC), "e2e/math.spec.ts should exist").toBe(true);
  return readFileSync(SPEC, "utf8");
}

describe("e2e/math.spec.ts", () => {
  test("uses the shared harness helpers", () => {
    const src = spec();
    expect(src).toMatch(/from\s+["']\.\/helpers(?:\.ts)?["']/);
    for (const name of ["test", "step", "loginAs", "requireLocalSupabase"]) {
      expect(src, `should use ${name} from ./helpers`).toMatch(new RegExp(`\\b${name}\\b`));
    }
    expect(src).toMatch(/\bstep\(/);
    expect((src.match(/\bstep\(/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });

  test("imports only harness helpers, Playwright, Supabase clients and node builtins", () => {
    const src = spec();
    const specifiers = [...src.matchAll(/(?:import|export)[^"';]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)].map(
      (m) => m[1] ?? m[2],
    );
    expect(specifiers.length).toBeGreaterThan(0);
    for (const s of specifiers) {
      const ok =
        /^\.\/(helpers|local-guard)(\.ts)?$/.test(s) ||
        s === "@playwright/test" ||
        s === "@supabase/ssr" ||
        s === "@supabase/supabase-js" ||
        s.startsWith("node:");
      expect(ok, `unexpected import ${s}`).toBe(true);
    }
  });

  test("has a friend match test and a ranked match test", () => {
    const src = spec();
    expect(src).toMatch(/\btest\(\s*["'`][^"'`]*friend/i);
    expect(src).toMatch(/\btest\(\s*["'`][^"'`]*ranked/i);
    expect(src).not.toMatch(/\.only\(/);
  });

  test("friend match: Bob joins by code in a second browser context", () => {
    const src = spec();
    expect(src).toMatch(/newContext\(/);
    expect(src).toContain("bob@erudent.test");
    expect(src).toContain("/join/");
    expect(src).toMatch(/\/match\//);
  });

  test("ranked match: timeout covers the 30s ghost wait and the profile is checked", () => {
    const src = spec();
    const values = [...src.matchAll(/(?:setTimeout\(\s*|timeout:\s*)([\d_]+)/g)].map((m) => Number(m[1].replace(/_/g, "")));
    expect(values.length, "spec should set explicit timeouts").toBeGreaterThan(0);
    expect(Math.max(...values)).toBeGreaterThanOrEqual(60_000);
    expect(src).toMatch(/\/u\//);
  });

  test("service-role key comes from the environment, never hardcoded", () => {
    const src = spec();
    expect(src).toContain("SERVICE_ROLE_KEY");
    expect(src).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/);
    expect(src).not.toMatch(/sb_secret_[A-Za-z0-9]/);
  });
});
