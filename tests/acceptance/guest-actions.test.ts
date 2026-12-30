import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";

// Guest server actions (/try): start / answer / finish call the guest_* RPCs with hashes only.

const jar = new Map<string, string>();
const cookieOptions = new Map<string, Record<string, unknown> | undefined>();
let ip = "203.0.113.7";

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    has: (name: string) => jar.has(name),
    set: (name: string, value: string, options?: Record<string, unknown>) => {
      jar.set(name, value);
      cookieOptions.set(name, options);
    },
    delete: (name: string) => void jar.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": `${ip}, 10.0.0.1`, "x-real-ip": ip }),
}));

type Call = { fn: string; args: Record<string, unknown> };
const calls: Call[] = [];
let user: { id: string } | null = null;
let startError: string | null = null;

const client = {
  auth: { getUser: async () => ({ data: { user }, error: null }) },
  rpc: async (fn: string, args?: Record<string, unknown>) => {
    calls.push({ fn, args: args ?? {} });
    if (fn === "guest_start") {
      if (startError) return { data: null, error: { message: startError, code: "P0001" } };
      return {
        data: {
          match_id: "m-1",
          questions: [
            { idx: 0, prompt: "What is 6 x 7?", choices: null, answer: "ANSWER-SECRET-0" },
            { idx: 1, prompt: "What is 2 + 2?", choices: null, answer: "ANSWER-SECRET-1" },
            { idx: 2, prompt: "Pick one", choices: ["a", "b"], answer: "ANSWER-SECRET-2" },
          ],
        },
        error: null,
      };
    }
    if (fn === "guest_answer") return { data: { status: "ok", correct: true, answer: "42" }, error: null };
    if (fn === "guest_finish") return { data: { score: 1, total_ms: 1000, compared_to: 0, beat_pct: null }, error: null };
    return { data: null, error: { message: `unexpected rpc ${fn}` } };
  },
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => client }));

const redirect = vi.fn((to: string) => {
  throw new Error(`REDIRECT ${to}`);
});
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

type Result = { ok: true; data: unknown } | { ok: false; message: string };
type Actions = {
  start: () => Promise<Result>;
  answer: (matchId: string, idx: number, answer: string) => Promise<Result>;
  finish: (matchId: string) => Promise<Result>;
};

const root = process.cwd();
async function load(): Promise<{ actions: Actions; GUEST_COOKIE: string }> {
  expect(existsSync(join(root, "src/lib/guest.ts"))).toBe(true);
  expect(existsSync(join(root, "src/app/try/actions.ts"))).toBe(true);
  const actions = (await import("@/app/try/actions")) as unknown as Actions;
  const lib = (await import("@/lib/guest")) as unknown as { GUEST_COOKIE: string };
  expect(typeof actions.start).toBe("function");
  expect(typeof actions.answer).toBe("function");
  expect(typeof actions.finish).toBe("function");
  expect(typeof lib.GUEST_COOKIE).toBe("string");
  return { actions, GUEST_COOKIE: lib.GUEST_COOKIE };
}

const startArgs = () => calls.filter((c) => c.fn === "guest_start").map((c) => c.args);

beforeEach(() => {
  jar.clear();
  cookieOptions.clear();
  calls.length = 0;
  redirect.mockClear();
  user = null;
  startError = null;
  ip = "203.0.113.7";
  process.env.GUEST_IP_SALT = "test-salt-one";
});

describe("guest start", () => {
  test("sets an httpOnly lax 24h cookie and sends only hashes, never the raw IP or token", async () => {
    const { actions, GUEST_COOKIE } = await load();
    const res = await actions.start();
    expect(res.ok).toBe(true);

    const token = jar.get(GUEST_COOKIE);
    expect(token).toBeTruthy();
    expect(cookieOptions.get(GUEST_COOKIE)).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 });

    const [args] = startArgs();
    expect(args).toBeDefined();
    const ipHash = args.p_ip_hash as string;
    const sessionHash = args.p_session_hash as string;
    expect(typeof ipHash).toBe("string");
    expect(ipHash.length).toBeGreaterThanOrEqual(32);
    expect(typeof sessionHash).toBe("string");
    expect(sessionHash.length).toBeGreaterThanOrEqual(32);
    expect(sessionHash).not.toBe(token);
    expect(sessionHash).not.toContain(token!);

    const sent = JSON.stringify(calls);
    expect(sent).not.toContain("203.0.113.7");
    expect(sent).not.toContain("10.0.0.1");
    expect(sent).not.toContain(token!);
  });

  test("the IP hash is stable per IP, differs across IPs and depends on GUEST_IP_SALT", async () => {
    const { actions } = await load();
    await actions.start();
    await actions.start();
    ip = "198.51.100.9";
    await actions.start();
    ip = "203.0.113.7";
    process.env.GUEST_IP_SALT = "test-salt-two";
    await actions.start();

    const hashes = startArgs().map((a) => a.p_ip_hash);
    expect(hashes).toHaveLength(4);
    expect(hashes[0]).toBe(hashes[1]);
    expect(hashes[2]).not.toBe(hashes[0]);
    expect(hashes[3]).not.toBe(hashes[0]);
  });

  test("the start payload never carries answers", async () => {
    const { actions } = await load();
    const res = await actions.start();
    expect(res.ok).toBe(true);
    const out = JSON.stringify(res);
    expect(out).toContain("What is 6 x 7?");
    expect(out).toContain("m-1");
    expect(out).not.toContain("ANSWER-SECRET");
    expect(out).not.toMatch(/"answer"/);
  });

  test("rate_limited maps to a friendly message; other errors stay generic", async () => {
    const { actions } = await load();
    startError = "rate_limited";
    const limited = await actions.start();
    expect(limited.ok).toBe(false);
    const limitedMsg = (limited as { message: string }).message;
    expect(typeof limitedMsg).toBe("string");
    expect(limitedMsg.length).toBeGreaterThan(0);
    expect(limitedMsg).not.toContain("rate_limited");

    startError = "no_questions";
    const other = await actions.start();
    expect(other.ok).toBe(false);
    const otherMsg = (other as { message: string }).message;
    expect(typeof otherMsg).toBe("string");
    expect(otherMsg.length).toBeGreaterThan(0);
    expect(otherMsg).not.toContain("no_questions");
    expect(otherMsg).not.toBe(limitedMsg);
  });

  test("a signed-in user is redirected to /play before any RPC", async () => {
    const { actions } = await load();
    user = { id: "player-1" };
    await expect(actions.start()).rejects.toThrow("REDIRECT /play");
    expect(redirect).toHaveBeenCalledWith("/play");
    expect(calls).toHaveLength(0);
  });
});

describe("guest answer and finish", () => {
  test("use the same session hash as start and pass the match, slot and answer through", async () => {
    const { actions } = await load();
    await actions.start();
    const sessionHash = startArgs()[0].p_session_hash;

    const a = await actions.answer("m-1", 0, "42");
    expect(a.ok).toBe(true);
    const answerCall = calls.find((c) => c.fn === "guest_answer");
    expect(answerCall?.args).toMatchObject({ p_match: "m-1", p_session_hash: sessionHash, p_idx: 0, p_answer: "42" });

    const f = await actions.finish("m-1");
    expect(f.ok).toBe(true);
    const finishCall = calls.find((c) => c.fn === "guest_finish");
    expect(finishCall?.args).toMatchObject({ p_match: "m-1", p_session_hash: sessionHash });
  });

  test("without a guest cookie they fail without calling an RPC", async () => {
    const { actions } = await load();
    const a = await actions.answer("m-1", 0, "42");
    const f = await actions.finish("m-1");
    expect(a.ok).toBe(false);
    expect(f.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
