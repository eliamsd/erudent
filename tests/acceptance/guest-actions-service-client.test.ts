import { beforeEach, describe, expect, test, vi } from "vitest";

// Definition of done: the /try server actions call guest_start / guest_answer / guest_finish
// through the service client only, keep the cookie client for the signed-in check, and fail
// closed with a friendly message when the service key is missing.

const s = vi.hoisted(() => {
  type Via = "server" | "service";
  const state = {
    jar: new Map<string, string>(),
    ip: "198.51.100.23",
    user: null as { id: string } | null,
    serviceAvailable: true,
    serviceCreated: 0,
    calls: [] as { via: Via; fn: string; args: Record<string, unknown> }[],
    rpc(via: Via) {
      return async (fn: string, args: Record<string, unknown> = {}) => {
        state.calls.push({ via, fn, args });
        if (fn === "guest_start")
          return { data: { match_id: "m-7", questions: [{ idx: 0, prompt: "2 + 2?", choices: null, answer: "4" }] }, error: null };
        if (fn === "guest_answer") return { data: { status: "ok", correct: true, answer: "4" }, error: null };
        if (fn === "guest_finish") return { data: { score: 1, total_ms: 900, compared_to: 0, beat_pct: null }, error: null };
        return { data: null, error: { message: `unexpected rpc ${fn}` } };
      };
    },
  };
  return state;
});

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (s.jar.has(name) ? { name, value: s.jar.get(name)! } : undefined),
    getAll: () => [...s.jar].map(([name, value]) => ({ name, value })),
    has: (name: string) => s.jar.has(name),
    set: (name: string, value: string) => void s.jar.set(name, value),
    delete: (name: string) => void s.jar.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": `${s.ip}, 10.9.9.9`, "x-real-ip": s.ip }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: s.user }, error: null }) },
    rpc: s.rpc("server"),
  }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => {
    s.serviceCreated++;
    return s.serviceAvailable ? { rpc: s.rpc("service") } : null;
  },
}));

type Result = { ok: true; data: unknown } | { ok: false; message: string };
const actions = (await import("@/app/try/actions")) as unknown as {
  start: () => Promise<Result>;
  answer: (m: string, idx: number, a: string) => Promise<Result>;
  finish: (m: string) => Promise<Result>;
};
const guest = (await import("@/lib/guest")) as unknown as {
  GUEST_COOKIE: string;
  hashIp: (ip: string) => string;
  hashSession: (t: string) => string;
};

const UNAVAILABLE = /guest play isn['\u2019]t available right now/i;

beforeEach(() => {
  s.jar.clear();
  s.calls.length = 0;
  s.user = null;
  s.serviceAvailable = true;
  s.serviceCreated = 0;
  s.ip = "198.51.100.23";
  process.env.GUEST_IP_SALT = "acceptance-salt";
  vi.restoreAllMocks();
});

describe("guest actions use the service client", () => {
  test("start, answer and finish call their RPCs through the service client, never the cookie client", async () => {
    expect((await actions.start()).ok).toBe(true);
    expect((await actions.answer("m-7", 0, "4")).ok).toBe(true);
    expect((await actions.finish("m-7")).ok).toBe(true);

    expect(s.calls.filter((c) => c.via === "server")).toEqual([]);
    expect(s.calls.filter((c) => c.via === "service").map((c) => c.fn)).toEqual(["guest_start", "guest_answer", "guest_finish"]);
    expect(s.serviceCreated).toBeGreaterThanOrEqual(3);
  });

  test("a signed-in visitor is redirected before the service client is created", async () => {
    s.user = { id: "player-1" };
    await expect(actions.start()).rejects.toThrow("REDIRECT /play");
    expect(s.serviceCreated).toBe(0);
    expect(s.calls).toEqual([]);
  });
});

describe("missing SUPABASE_SERVICE_ROLE_KEY", () => {
  test("each action returns the friendly message, calls no RPC, and logs no IP, token or hash", async () => {
    s.serviceAvailable = false;
    const logged: unknown[][] = [];
    for (const m of ["error", "warn", "log", "info", "debug"] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a));
    }

    const st = await actions.start();
    expect(st.ok).toBe(false);
    expect((st as { message: string }).message).toMatch(UNAVAILABLE);

    s.jar.set(guest.GUEST_COOKIE, "tok-acceptance-123");
    const an = await actions.answer("m-7", 0, "4");
    expect(an.ok).toBe(false);
    expect((an as { message: string }).message).toMatch(UNAVAILABLE);

    const fi = await actions.finish("m-7");
    expect(fi.ok).toBe(false);
    expect((fi as { message: string }).message).toMatch(UNAVAILABLE);

    expect(s.calls).toEqual([]);

    const out = JSON.stringify(logged);
    const token = s.jar.get(guest.GUEST_COOKIE)!;
    for (const secret of [s.ip, "tok-acceptance-123", token, guest.hashIp(s.ip), guest.hashSession(token), guest.hashSession("tok-acceptance-123")]) {
      expect(out).not.toContain(secret);
    }
  });
});
