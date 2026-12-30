import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Page, TestInfo } from "@playwright/test";
import { assertLocalSupabaseUrl, expect, loginAs, requireLocalSupabase, step, test } from "./helpers";

// Full math duels against the local stack: a friend match (alice vs bob in two browser contexts)
// and a ranked match against the seeded ~900 Elo recorded ghost run.

// ── Env bootstrap (Playwright doesn't load .env.local) ──────────────
if (existsSync(".env.local")) {
  for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, "$2");
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

const GHOST_RUN_ID = (() => {
  const h = createHash("sha256").update("erudent-local-ghost-run").digest("hex");
  return [h.slice(0, 8), h.slice(8, 12), "4" + h.slice(13, 16), "8" + h.slice(17, 20), h.slice(20, 32)].join("-");
})();

/** Service-role key: from the environment, else from `supabase status`. Never logged. */
function serviceRoleKey(url: string): string {
  assertLocalSupabaseUrl(url);
  const fromEnv = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (fromEnv) return fromEnv;
  let key: unknown;
  try {
    const out = execFileSync(process.execPath, ["node_modules/supabase/dist/supabase.js", "status", "-o", "json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    key = (JSON.parse(out) as Record<string, unknown>).SERVICE_ROLE_KEY;
  } catch {
    throw new Error("Could not read the local service-role key from `supabase status`. Is local Supabase running?");
  }
  if (typeof key !== "string" || !key) throw new Error("`supabase status` returned no SERVICE_ROLE_KEY.");
  return key;
}

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set. Run: npm run local:setup`);
  return v;
}

let adminClient: SupabaseClient | null = null;
function admin(): SupabaseClient {
  if (!adminClient) {
    const url = env("NEXT_PUBLIC_SUPABASE_URL");
    adminClient = createClient(url, serviceRoleKey(url), { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return adminClient;
}

function ok<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}

async function userId(username: string): Promise<string> {
  const row = ok(await admin().from("profiles").select("id").eq("username", username).maybeSingle(), `profile ${username}`);
  if (!row) throw new Error(`No profile for ${username}. Run: npm run local:setup`);
  return (row as { id: string }).id;
}

async function profileOf(username: string): Promise<{ elo: number; matches_played: number }> {
  const row = ok(await admin().from("profiles").select("elo, matches_played").eq("username", username).single(), `profile ${username}`);
  return row as { elo: number; matches_played: number };
}

async function matchRow(matchId: string): Promise<Record<string, unknown>> {
  return ok(await admin().from("matches").select("*").eq("id", matchId).single(), "match") as Record<string, unknown>;
}

/** slot → { answer, points } for a match, read through the service role. */
async function questionsFor(matchId: string): Promise<Record<string, { answer: string; points: number }>> {
  const mq = ok(await admin().from("match_questions").select("slot, question_id, points").eq("match_id", matchId), "match_questions") as {
    slot: string;
    question_id: string;
    points: number;
  }[];
  expect(mq.length, "match should have three questions").toBe(3);
  const qs = ok(
    await admin()
      .from("questions")
      .select("id, answer")
      .in(
        "id",
        mq.map((r) => r.question_id),
      ),
    "questions",
  ) as { id: string; answer: string }[];
  return Object.fromEntries(
    mq.map((r) => [r.slot, { answer: String(qs.find((q) => q.id === r.question_id)?.answer ?? ""), points: r.points }]),
  );
}

// ── Serialization: one worker at a time owns alice and bob ──────────
const LOCK_DIR = "e2e/output/.math-e2e-lock";
const LOCK_STALE_MS = 10 * 60 * 1000;
let holdsLock = false;

async function acquireLock(): Promise<void> {
  mkdirSync("e2e/output", { recursive: true });
  const deadline = Date.now() + 5 * 60 * 1000;
  for (;;) {
    try {
      mkdirSync(LOCK_DIR, { recursive: false });
      holdsLock = true;
      return;
    } catch {
      try {
        if (Date.now() - statSync(LOCK_DIR).mtimeMs > LOCK_STALE_MS) rmSync(LOCK_DIR, { recursive: true, force: true });
      } catch {
        // The holder released it between our checks: try again.
      }
      if (Date.now() > deadline) throw new Error("Timed out waiting for the math e2e lock");
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

function releaseLock(): void {
  if (!holdsLock) return;
  holdsLock = false;
  rmSync(LOCK_DIR, { recursive: true, force: true });
}

/** Leaves alice and bob with no queue row, no live match, and a fresh ghost search. */
async function resetPlayers(): Promise<void> {
  const ids = [await userId("alice"), await userId("bob")];
  ok(await admin().from("queue").delete().in("user_id", ids), "reset queue");
  const seats = ok(await admin().from("match_players").select("match_id").in("user_id", ids), "reset seats") as { match_id: string }[];
  const matchIds = [...new Set(seats.map((s) => s.match_id))].filter((id) => id !== GHOST_RUN_ID);
  if (matchIds.length) {
    ok(
      await admin()
        .from("matches")
        .update({ status: "finished", finished_at: new Date().toISOString() })
        .in("id", matchIds)
        .in("status", ["waiting", "active"]),
      "reset matches",
    );
  }
  // The ghost search skips runs whose questions alice has already seen.
  const ghostQs = ok(await admin().from("match_questions").select("question_id").eq("match_id", GHOST_RUN_ID), "ghost questions") as {
    question_id: string;
  }[];
  if (ghostQs.length) {
    ok(
      await admin()
        .from("seen_questions")
        .delete()
        .eq("user_id", ids[0])
        .in(
          "question_id",
          ghostQs.map((q) => q.question_id),
        ),
      "reset seen_questions",
    );
  }
}

// ── Bob: an SSR cookie session injected into a second context ───────
async function bobCookies(domain: string): Promise<{ name: string; value: string; domain: string; path: string; sameSite: "Lax" }[]> {
  const jar = new Map<string, string>();
  const sb = createServerClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("NEXT_PUBLIC_SUPABASE_ANON_KEY"), {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => {
        for (const c of cookies) {
          if (c.value) jar.set(c.name, c.value);
          else jar.delete(c.name);
        }
      },
    },
  });
  const { error } = await sb.auth.signInWithPassword({ email: "bob@erudent.test", password: env("LOCAL_TEST_PASSWORD") });
  if (error) throw new Error(`bob sign-in failed: ${error.message}`);
  await expect.poll(() => [...jar.keys()].some((n) => /^sb-.*-auth-token/.test(n)), { timeout: 10_000 }).toBe(true);
  return [...jar].map(([name, value]) => ({ name, value, domain, path: "/", sameSite: "Lax" as const }));
}

/** Answers the three problems in whatever order the UI shows them, reading the slot from the input's label. */
async function answerAll(page: Page, answers: Record<string, { answer: string }>): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const input = page.getByLabel(/^Your answer to [ABC]$/);
    await expect(input).toBeVisible({ timeout: 30_000 });
    const label = (await input.getAttribute("aria-label")) ?? "";
    const slot = label.slice(-1);
    const answer = answers[slot]?.answer;
    expect(answer, `answer for slot ${slot}`).toBeTruthy();
    await input.fill(answer);
    await page.getByRole("button", { name: "Submit", exact: true }).click();
    await expect(page.getByLabel(`Your answer to ${slot}`)).toBeHidden({ timeout: 15_000 });
  }
}

function watchErrors(page: Page, label: string): string[] {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`${label} console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => errors.push(`${label} pageerror: ${err.message}`));
  return errors;
}

function finding(testInfo: TestInfo, text: string): void {
  testInfo.annotations.push({ type: "finding", description: text });
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async () => {
  test.setTimeout(240_000);
  await requireLocalSupabase();
  await acquireLock();
  await resetPlayers();
});

test.afterEach(() => {
  releaseLock();
});

test("friend match: alice and bob play a full math duel", async ({ page, browser }, testInfo) => {
  const before = { alice: await profileOf("alice"), bob: await profileOf("bob") };
  const baseURL = testInfo.project.use.baseURL ?? "http://127.0.0.1:3000";
  const bobCtx = await browser.newContext({ viewport: testInfo.project.use.viewport, baseURL });
  try {
    await bobCtx.addCookies(await bobCookies(new URL(baseURL).hostname));
    const bobPage = await bobCtx.newPage();
    const bobErrors = watchErrors(bobPage, "bob");

    await step(page, testInfo, "alice signs in to the lobby", async () => {
      await loginAs(page, "alice", "lobby");
      await bobPage.goto("/play");
      await expect(bobPage).not.toHaveURL(/\/login/);
      await expect(bobPage).toHaveURL(/\/play/);
    });

    const code = (await step(page, testInfo, "alice creates a game", async () => {
      await page.getByRole("button", { name: "Unranked", exact: true }).click();
      await page.getByRole("button", { name: "Create a game" }).click();
      const text = await page.locator("p", { hasText: "Your code" }).first().textContent();
      const found = /Your code\s*([A-Za-z0-9]+)/.exec(text ?? "")?.[1];
      expect(found, "invite code is shown").toBeTruthy();
      return found as string;
    })) as string;

    let matchId = "";
    await step(page, testInfo, "bob joins by code", async () => {
      await bobPage.goto(`/join/${code}`);
      await bobPage.waitForURL(/\/match\//, { timeout: 30_000 });
      matchId = /\/match\/([^/?#]+)/.exec(bobPage.url())?.[1] ?? "";
      expect(matchId).not.toBe("");
      try {
        await page.waitForURL(/\/match\//, { timeout: 20_000 });
      } catch {
        finding(testInfo, "Alice's lobby did not move to the match after Bob joined; navigated her by hand.");
        await page.goto(`/match/${matchId}`);
      }
      await expect(page).toHaveURL(new RegExp(`/match/${matchId}`));
    });

    const qs = await questionsFor(matchId);
    const total = Object.values(qs).reduce((n, q) => n + q.points, 0);

    await step(page, testInfo, "alice answers all three", () => answerAll(page, qs));
    await step(bobPage, testInfo, "bob answers all three afterwards", () => answerAll(bobPage, qs));

    await step(page, testInfo, "results", async () => {
      const score = new RegExp(`Duel complete\\s*·\\s*${total}\\s*[–-]\\s*${total}`);
      await expect(page.getByText(score)).toBeVisible({ timeout: 30_000 });
      await expect(bobPage.getByText(score)).toBeVisible({ timeout: 30_000 });
      // The ticket expects "±0"; the friend results header says "Unrated." instead.
      const unrated = page.getByText(/±0|Unrated\./).first();
      await expect(unrated).toBeVisible();
      if (!/±0/.test((await unrated.textContent()) ?? "")) {
        finding(testInfo, "Friend results show \"Unrated.\" rather than an Elo change of \"±0\" (src/components/MatchRoom.tsx Results).");
      }
    });

    await expect
      .poll(async () => (await matchRow(matchId)).status, { timeout: 30_000, message: "friend match should finish" })
      .toBe("finished");
    expect((await matchRow(matchId)).forfeited_by).toBeNull();
    expect(await profileOf("alice")).toEqual(before.alice);
    expect(await profileOf("bob")).toEqual(before.bob);
    expect(bobErrors).toEqual([]);
  } finally {
    await bobCtx.close();
  }
});

test("ranked match vs recorded ghost: alice plays the ~900 Elo run", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const before = await profileOf("alice");
  const ghostId = await userId("ghost");

  await step(page, testInfo, "alice signs in to the lobby", () => loginAs(page, "alice", "lobby"));

  await step(page, testInfo, "alice starts the ranked search", async () => {
    await page.getByRole("button", { name: "Ranked", exact: true }).click();
    await page.getByRole("button", { name: "Find match" }).click();
    await expect(page.getByText(/SEARCHING/)).toBeVisible();
  });

  let matchId = "";
  await step(page, testInfo, "the ghost match opens", async () => {
    await page.waitForURL(/\/match\//, { timeout: 90_000 });
    matchId = /\/match\/([^/?#]+)/.exec(page.url())?.[1] ?? "";
    expect(matchId).not.toBe("");
    const match = await matchRow(matchId);
    expect(match.mode, "ranked ghost matches use mode async or ranked").toMatch(/^(async|ranked)$/);
    expect(match.source_match_id).toBe(GHOST_RUN_ID);
    expect(match.ghost_user_id).toBe(ghostId);
    const seats = ok(await admin().from("match_players").select("user_id, is_ghost").eq("match_id", matchId), "seats") as {
      user_id: string;
      is_ghost: boolean;
    }[];
    expect(seats.find((s) => s.user_id === ghostId)?.is_ghost).toBe(true);
  });

  const qs = await questionsFor(matchId);

  await step(page, testInfo, "alice answers all three", () => answerAll(page, qs));

  let shown = { sign: "", delta: 0, elo: 0 };
  await step(page, testInfo, "results", async () => {
    await expect(page.getByText(/Duel complete/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/Against @ghost, a recorded run/)).toBeVisible();
    const line = page.locator("p.font-mono").filter({ hasText: /Elo\s*·/ }).first();
    await expect(line).toBeVisible();
    const m = /([+−±])(\d+)\s*Elo\s*·\s*([\d,]+)/.exec((await line.textContent()) ?? "");
    expect(m, "results show an Elo change").not.toBeNull();
    shown = { sign: m![1], delta: Number(m![2]), elo: Number(m![3].replace(/,/g, "")) };
  });

  await expect
    .poll(async () => (await matchRow(matchId)).status, { timeout: 30_000, message: "ranked match should finish" })
    .toBe("finished");
  const after = await profileOf("alice");
  const signed = shown.sign === "−" ? -shown.delta : shown.delta;
  expect(after.elo - before.elo).toBe(signed);
  expect(after.elo).toBe(shown.elo);
  expect(after.matches_played).toBe(before.matches_played + 1);

  await step(page, testInfo, "alice's profile shows the new Elo", async () => {
    await page.goto("/u/alice");
    await expect(page.getByText(after.elo.toLocaleString("en-US")).first()).toBeVisible();
  });
});
