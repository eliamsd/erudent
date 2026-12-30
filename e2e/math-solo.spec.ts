import type { Page, Response } from "@playwright/test";
import { expect, loginAs, requireLocalSupabase, step, test } from "./helpers";

// Solo math against the local stack: Practice, a full Sprint run, and the profile, rankings and settings pages.

/** Answer to a Sprint problem such as "12 × 3 =". Accepts only `a op b`, never evaluates text. */
function solveProblemText(text: string): number {
  const m = /^\s*(-?\d+)\s*([+−\-×x*÷/])\s*(-?\d+)\s*=?\s*$/.exec(text);
  if (!m) throw new Error(`Unrecognised sprint problem: ${JSON.stringify(text)}`);
  const a = Number(m[1]);
  const b = Number(m[3]);
  switch (m[2]) {
    case "+":
      return a + b;
    case "−":
    case "-":
      return a - b;
    case "×":
    case "x":
    case "*":
      return a * b;
    default:
      if (b === 0) throw new Error(`Division by zero in ${JSON.stringify(text)}`);
      return a / b;
  }
}

/** Answer to a seeded practice prompt like "Calculate 23 + 5.", or null when it is not a known shape. */
function solvePractice(prompt: string): number | null {
  const m = /^Calculate (-?\d+) ([+−-]) (-?\d+)\.$/.exec(prompt.trim());
  if (!m) return null;
  return m[2] === "+" ? Number(m[1]) + Number(m[3]) : Number(m[1]) - Number(m[3]);
}

const problem = (page: Page) => page.locator('section[aria-label="Problem"]');
const outcome = (page: Page) => problem(page).locator("h2").first();

async function readPrompt(page: Page): Promise<string> {
  const p = problem(page).locator("> p").first();
  await expect(p).toBeVisible();
  return ((await p.textContent()) ?? "").trim();
}

async function readAnswer(page: Page): Promise<string> {
  const span = problem(page).locator("p", { hasText: /^ANSWER/ }).locator("span").first();
  await expect(span).toBeVisible();
  return ((await span.textContent()) ?? "").trim();
}

async function answerPractice(page: Page, value: string): Promise<void> {
  await page.getByLabel("Your answer", { exact: true }).fill(value);
  await page.getByRole("button", { name: "Submit", exact: true }).click();
}

async function skipPractice(page: Page, seen: Map<string, string>): Promise<void> {
  const prompt = await readPrompt(page);
  await page.getByRole("button", { name: "Skip and show the answer" }).click();
  await expect(outcome(page)).toHaveText("Skipped");
  seen.set(prompt, await readAnswer(page));
  await expect(problem(page).getByText("PROOF")).toBeVisible();
}

async function nextProblem(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Next problem" }).click();
  await expect(page.getByLabel("Your answer", { exact: true })).toBeVisible();
}

/** Polls the history page's own sprint_runs response until this run is no longer pending. */
async function expectRunFinished(page: Page, runId: string, score: number): Promise<void> {
  let row: Record<string, unknown> | undefined;
  for (let i = 0; i < 10; i++) {
    const [res] = await Promise.all([
      page.waitForResponse((r: Response) => r.url().includes("/rest/v1/sprint_runs") && r.request().method() === "GET"),
      page.goto("/sprint/history"),
    ]);
    const rows = (await res.json()) as Record<string, unknown>[];
    row = rows.find((r) => r.id === runId);
    if (row && row.status !== "pending") break;
    await page.waitForTimeout(1500);
  }
  expect(row, `run ${runId} should be listed in the history`).toBeDefined();
  expect(row?.status).toBe("verified");
  expect(row?.ended_at).not.toBeNull();
  expect(typeof row?.score).toBe("number");
  expect(row?.score).toBe(score);
}

test.beforeEach(async ({ page }) => {
  await requireLocalSupabase();
  await loginAs(page, "alice");
});

test.describe("Practice", () => {
  test("skip, wrong, then right", async ({ page }, testInfo) => {
    const seen = new Map<string, string>();
    await page.goto("/practice");
    await expect(page.getByLabel("Your answer", { exact: true })).toBeVisible();

    await step(page, testInfo, "skip one", async () => {
      await skipPractice(page, seen);
    });
    await nextProblem(page);

    await step(page, testInfo, "wrong answer", async () => {
      const prompt = await readPrompt(page);
      const known = seen.get(prompt);
      const wrong = known !== undefined && /^-?\d+$/.test(known) ? String(Number(known) + 1) : "-987654321";
      await answerPractice(page, wrong);
      await expect(outcome(page)).toHaveText("Not quite");
      await expect(problem(page).getByText(/^ANSWER/)).toBeVisible();
      await expect(problem(page).getByText(/^YOURS/)).toBeVisible();
      await expect(problem(page).getByText("PROOF")).toBeVisible();
      seen.set(prompt, await readAnswer(page));
    });
    await nextProblem(page);

    await step(page, testInfo, "right answer", async () => {
      for (let i = 0; i < 15; i++) {
        const prompt = await readPrompt(page);
        const answer = seen.get(prompt) ?? solvePractice(prompt);
        if (answer === null || answer === undefined) {
          await skipPractice(page, seen);
          await nextProblem(page);
          continue;
        }
        await answerPractice(page, String(answer));
        await expect(outcome(page)).toHaveText("Correct");
        return;
      }
      throw new Error("No solvable practice prompt appeared in 15 problems");
    });
  });
});

test.describe("Sprint", () => {
  test("a full run is saved as verified with a score", async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    await page.goto("/sprint");
    const run = page.locator('section[aria-label="Run"]');

    const isSprintPost = (r: Response, action: string) =>
      r.url().includes("/functions/v1/sprint") &&
      r.request().method() === "POST" &&
      (r.request().postData() ?? "").includes(`"action":"${action}"`);
    const started = page.waitForResponse((r) => isSprintPost(r, "start"), { timeout: 60_000 });
    const submitted = page
      .waitForResponse((r) => isSprintPost(r, "submit"), { timeout: 240_000 })
      .catch((e: unknown) => e as Error);

    await step(page, testInfo, "start the run", async () => {
      await page.getByRole("button", { name: "Start", exact: true }).first().click();
    });
    const startBody = (await (await started).json()) as { runId?: string };
    const runId = startBody.runId;
    expect(typeof runId, "start response has a runId").toBe("string");

    const score = run.locator('p:text-is("Score") + p');
    const problemText = run.locator('p[aria-hidden="true"]').filter({ hasText: "=" });
    const input = run.locator("input");

    await step(page, testInfo, "answer ten problems", async () => {
      for (let i = 0; i < 10; i++) {
        await expect(problemText).toBeVisible({ timeout: 30_000 });
        const text = (await problemText.textContent()) ?? "";
        const answer = solveProblemText(text);
        await input.pressSequentially(String(answer), { delay: 60 });
        await expect(score).toHaveText(String(i + 1), { timeout: 15_000 });
      }
    });

    await expect(page.locator("h2#sprint-results")).toBeVisible({ timeout: 180_000 });
    await step(page, testInfo, "results");

    const res = await submitted;
    if (res instanceof Error) throw res;
    const body = (await res.json()) as { score?: unknown; status?: unknown };
    expect(body.status).toBe("verified");
    expect(typeof body.score).toBe("number");
    expect(body.score).toBe(10);

    await step(page, testInfo, "history lists the run", async () => {
      await expectRunFinished(page, runId as string, body.score as number);
    });
  });
});

test.describe("Pages", () => {
  for (const [path, heading] of [
    ["/u/alice", /./],
    ["/rankings", /Rankings/],
    ["/settings", /Settings/],
  ] as const) {
    test(`${path} loads cleanly`, async ({ page }, testInfo) => {
      const res = await page.goto(path);
      expect(res?.status() ?? 0).toBeLessThan(400);
      await expect(page.getByRole("heading", { level: 1 }).first()).toContainText(heading);
      await step(page, testInfo, `${path} loaded`);
    });
  }
});
