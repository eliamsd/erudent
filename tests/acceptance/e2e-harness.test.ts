import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for #624: Playwright 1.58.2 harness, config and a local-only Supabase URL guard.

const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const pkg = () => JSON.parse(readFileSync(root("package.json"), "utf8"));

type GuardMod = {
  assertLocalSupabaseUrl: (url: string) => string;
  isLocalSupabaseUrl: (url: string) => boolean;
};

async function loadGuard(): Promise<GuardMod> {
  const file = root("e2e/local-guard.ts");
  expect(existsSync(file), "e2e/local-guard.ts should exist").toBe(true);
  const mod = (await import(/* @vite-ignore */ file)) as GuardMod;
  expect(typeof mod.assertLocalSupabaseUrl).toBe("function");
  expect(typeof mod.isLocalSupabaseUrl).toBe("function");
  return mod;
}

describe("package.json", () => {
  test("@playwright/test is pinned exactly to 1.58.2 in devDependencies", () => {
    const p = pkg();
    expect(p.devDependencies?.["@playwright/test"]).toBe("1.58.2");
    expect(p.dependencies?.["@playwright/test"]).toBeUndefined();
  });

  test("an e2e script runs playwright test", () => {
    expect(pkg().scripts?.e2e).toBe("playwright test");
  });
});

describe("vitest config", () => {
  test("vitest include only covers tests/, never e2e/", async () => {
    const mod = await import(/* @vite-ignore */ root("vitest.config.mts"));
    const include: string[] = mod.default?.test?.include ?? [];
    expect(include.length).toBeGreaterThan(0);
    for (const pattern of include) {
      expect(pattern.startsWith("tests/"), `include pattern ${pattern} must stay under tests/`).toBe(true);
      expect(pattern).not.toContain("e2e");
    }
  });
});

describe("harness files", () => {
  test("playwright.config.ts targets e2e/, has a 390px project and runs next dev", () => {
    const file = root("playwright.config.ts");
    expect(existsSync(file), "playwright.config.ts should exist").toBe(true);
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/testDir:\s*["'`]\.?\/?e2e\/?["'`]/);
    expect(src).toMatch(/\b390\b/);
    expect(src).toMatch(/webServer/);
    expect(src).toMatch(/next dev|npm run dev/);
    expect(src).not.toMatch(/next build|npm run build/);
  });

  test("e2e/helpers.ts exists", () => {
    expect(existsSync(root("e2e/helpers.ts")), "e2e/helpers.ts should exist").toBe(true);
  });

  test("e2e/output/ is gitignored", () => {
    const gi = readFileSync(root(".gitignore"), "utf8");
    expect(gi).toMatch(/^\/?e2e\/output\/?\s*$/m);
  });
});

describe("local Supabase URL guard", () => {
  test("accepts localhost and 127.0.0.1", async () => {
    const g = await loadGuard();
    for (const url of ["http://127.0.0.1:54321", "http://localhost:54321", "http://localhost", "https://127.0.0.1:54321/"]) {
      expect(g.isLocalSupabaseUrl(url), url).toBe(true);
      expect(() => g.assertLocalSupabaseUrl(url), url).not.toThrow();
      expect(g.assertLocalSupabaseUrl(url)).toBe(url);
    }
  });

  test("rejects real and lookalike hosts", async () => {
    const g = await loadGuard();
    const bad = [
      "https://abcdefgh.supabase.co",
      "https://example.com",
      "http://localhost.evil.com:54321",
      "http://127.0.0.1.evil.com",
      "http://evil.com/localhost",
      "http://evil.com?h=127.0.0.1",
      "http://localhost@evil.com",
      "http://10.0.0.5:54321",
    ];
    for (const url of bad) {
      expect(g.isLocalSupabaseUrl(url), url).toBe(false);
      expect(() => g.assertLocalSupabaseUrl(url), url).toThrow();
    }
  });

  test("rejects empty and malformed URLs", async () => {
    const g = await loadGuard();
    for (const url of ["", "not a url", "localhost:54321x//"]) {
      expect(g.isLocalSupabaseUrl(url), JSON.stringify(url)).toBe(false);
      expect(() => g.assertLocalSupabaseUrl(url), JSON.stringify(url)).toThrow();
    }
  });
});
