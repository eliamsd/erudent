import { test as base, expect, type Page, type TestInfo } from "@playwright/test";
import { assertLocalSupabaseUrl, isLocalSupabaseUrl } from "./local-guard";

export { assertLocalSupabaseUrl, isLocalSupabaseUrl, expect };

const SETUP_HINT = "Run: npm run local:start && npm run local:setup";

/**
 * Throws if NEXT_PUBLIC_SUPABASE_URL points at a non-local host.
 * Skips the test when local Supabase (Docker) is missing or unreachable.
 */
export async function requireLocalSupabase(): Promise<string> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  if (url) assertLocalSupabaseUrl(url);
  let reachable = false;
  if (url && process.env.LOCAL_TEST_PASSWORD) {
    try {
      const res = await fetch(`${url.replace(/\/+$/, "")}/auth/v1/health`, { signal: AbortSignal.timeout(2000) });
      reachable = res.ok;
    } catch {
      reachable = false;
    }
  }
  base.skip(!reachable, `Local Supabase/Docker not reachable at ${url || "(NEXT_PUBLIC_SUPABASE_URL unset)"}. ${SETUP_HINT}`);
  return url;
}

/**
 * Signs in through /dev-login. Only Alice can sign in in the browser. Bob is the
 * local opponent that the "duel" flow joins server-side, so use
 * loginAs(page, "alice", "duel") to get a match against Bob.
 */
export async function loginAs(page: Page, who: "alice" | "bob", mode: "lobby" | "duel" = "lobby"): Promise<void> {
  if (who !== "alice") {
    throw new Error('Bob cannot sign in through /dev-login. He is Alice\'s opponent: use loginAs(page, "alice", "duel").');
  }
  await page.goto("/dev-login");
  await page.locator(`button[name="mode"][value="${mode}"]`).click();
  await page.waitForURL(mode === "duel" ? /\/match\/[^/?#]+/ : /\/play(?:[?#]|$)/);
}

export const test = base.extend({
  page: async ({ page }, provide, testInfo) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
    });
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("requestfailed", (req) =>
      errors.push(`requestfailed: ${req.method()} ${req.url()} ${req.failure()?.errorText ?? ""}`),
    );

    await provide(page);

    if (testInfo.project.use.viewport?.width === 390 && !page.isClosed()) {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow, "page overflows horizontally at 390px").toBe(false);
    }
    expect(errors).toEqual([]);
  },
});

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "untitled";

const stepCounters = new WeakMap<TestInfo, number>();

/** Runs a test step and saves exactly one screenshot to e2e/output/<test-slug>/<NN>-<step-slug>.png. */
export async function step<T>(
  page: Page,
  testInfo: TestInfo,
  name: string,
  body?: () => Promise<T>,
): Promise<T | undefined> {
  const n = (stepCounters.get(testInfo) ?? 0) + 1;
  stepCounters.set(testInfo, n);
  return test.step(name, async () => {
    const result = body ? await body() : undefined;
    const dir = `e2e/output/${slug(`${testInfo.title} ${testInfo.project.name}`)}`;
    await page.screenshot({ path: `${dir}/${String(n).padStart(2, "0")}-${slug(name)}.png`, fullPage: true });
    return result;
  });
}
