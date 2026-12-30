import { beforeEach, describe, expect, test, vi } from "vitest";

// Guest server actions with the cookie jar, headers and database stubbed out.

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
  }),
  headers: async () => new Headers({ "x-forwarded-for": "192.0.2.44, 10.1.1.1" }),
}));

let user: { id: string } | null;
let startError: string | null;
const calls: { fn: string; args: Record<string, unknown> }[] = [];

const client = {
  auth: { getUser: async () => ({ data: { user } }) },
  rpc: async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    if (startError) return { data: null, error: { message: startError } };
    return {
      data: { match_id: "m-9", questions: [{ idx: 0, prompt: "1 + 1?", choices: null, answer: "2", extra: "x" }] },
      error: null,
    };
  },
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => client }));

const redirect = vi.fn((to: string) => {
  throw new Error(`REDIRECT ${to}`);
});
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

const { start } = await import("@/app/try/actions");
const { GUEST_RATE_LIMITED_MESSAGE } = await import("@/lib/guest");

beforeEach(() => {
  jar.clear();
  calls.length = 0;
  redirect.mockClear();
  user = null;
  startError = null;
  process.env.GUEST_IP_SALT = "unit-test-salt";
});

describe("guest start", () => {
  test("rate_limited maps to the friendly message", async () => {
    startError = 'new row violates: rate_limited';
    const res = await start();
    expect(res).toEqual({ ok: false, message: GUEST_RATE_LIMITED_MESSAGE });
  });

  test("the raw IP appears nowhere in the RPC args", async () => {
    await start();
    expect(calls).toHaveLength(1);
    const sent = JSON.stringify(calls[0].args);
    expect(sent).not.toContain("192.0.2.44");
    expect(sent).not.toContain("10.1.1.1");
  });

  test("the start payload has no answer key even when the RPC adds one", async () => {
    const res = await start();
    expect(res).toEqual({ ok: true, data: { matchId: "m-9", questions: [{ idx: 0, prompt: "1 + 1?", choices: null }] } });
  });

  test("a signed-in user is redirected to /play with no RPC call", async () => {
    user = { id: "p1" };
    await expect(start()).rejects.toThrow("REDIRECT /play");
    expect(redirect).toHaveBeenCalledWith("/play");
    expect(calls).toHaveLength(0);
  });
});
