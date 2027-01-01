import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// Definition of done for the delete-account Edge Function (handler logic with fake deps).

const path = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const HANDLER = path("supabase/functions/delete-account/handler.ts");
const INDEX = path("supabase/functions/delete-account/index.ts");
const DENO = path("supabase/functions/delete-account/deno.json");
const CONFIG = path("supabase/config.toml");
const MIGRATION = path("supabase/migrations/20261230160000_account_deletion.sql");

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const BUCKETS = ["avatars", "banners", "media-pending"];

type Deps = {
  getUserId(jwt: string): Promise<string | null>;
  getUsername(userId: string): Promise<string | null>;
  hasLiveDuel(userId: string): Promise<boolean>;
  deleteAccountData(userId: string): Promise<void>;
  listFiles(bucket: string, userId: string): Promise<string[]>;
  removeFiles(bucket: string, paths: string[]): Promise<void>;
  deleteAuthUser(userId: string): Promise<void>;
};
type Mod = { handleDeleteAccount: (req: Request, deps: Deps) => Promise<Response> };

async function load(): Promise<Mod> {
  expect(existsSync(HANDLER), "supabase/functions/delete-account/handler.ts should exist").toBe(true);
  const mod = (await import(/* @vite-ignore */ HANDLER)) as Partial<Mod>;
  expect(typeof mod.handleDeleteAccount).toBe("function");
  return mod as Mod;
}

type Call = [string, ...unknown[]];

/** A tiny in-memory world: one profile, files per bucket, an auth user. */
function makeWorld(opts: { live?: boolean; failRemoveOnce?: string; rpcError?: string } = {}) {
  const state = {
    profile: "Alice" as string | null,
    authUser: true,
    files: {
      avatars: [`${ME}/a1.png`],
      banners: [`${ME}/b1.jpg`, `${ME}/b2.jpg`],
      "media-pending": [`${ME}/avatar-x.png`],
    } as Record<string, string[]>,
    otherFiles: [`${OTHER}/a.png`],
    failRemoveOnce: opts.failRemoveOnce ?? null,
  };
  const calls: Call[] = [];
  const deps: Deps = {
    async getUserId(jwt) {
      calls.push(["getUserId", jwt]);
      return jwt === "good" && state.authUser ? ME : null;
    },
    async getUsername(userId) {
      calls.push(["getUsername", userId]);
      return userId === ME ? state.profile : "bob";
    },
    async hasLiveDuel(userId) {
      calls.push(["hasLiveDuel", userId]);
      return !!opts.live;
    },
    async deleteAccountData(userId) {
      calls.push(["deleteAccountData", userId]);
      if (opts.rpcError) throw new Error(opts.rpcError);
      if (userId === ME) state.profile = null;
    },
    async listFiles(bucket, userId) {
      calls.push(["listFiles", bucket, userId]);
      return userId === ME ? [...(state.files[bucket] ?? [])] : [...state.otherFiles];
    },
    async removeFiles(bucket, paths) {
      calls.push(["removeFiles", bucket, [...paths]]);
      if (state.failRemoveOnce === bucket) {
        state.failRemoveOnce = null;
        throw new Error("storage exploded");
      }
      state.files[bucket] = (state.files[bucket] ?? []).filter((p) => !paths.includes(p));
    },
    async deleteAuthUser(userId) {
      calls.push(["deleteAuthUser", userId]);
      if (userId === ME) state.authUser = false;
    },
  };
  return { state, calls, deps };
}

const post = (body: unknown, headers: Record<string, string> = { authorization: "Bearer good" }) =>
  new Request("http://localhost/delete-account", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

async function call(mod: Mod, deps: Deps, body: unknown, headers?: Record<string, string>) {
  const res = await mod.handleDeleteAccount(post(body, headers), deps);
  return { status: res.status, body: await res.json() };
}

const DESTRUCTIVE = ["deleteAccountData", "removeFiles", "deleteAuthUser"];
const destructive = (calls: Call[]) => calls.filter((c) => DESTRUCTIVE.includes(c[0]));
const firstIndex = (calls: Call[], name: string) => calls.findIndex((c) => c[0] === name);

describe("normal delete", () => {
  test("deletes data, every file under <uid>/ in all three buckets, then the auth user, in that order", async () => {
    const mod = await load();
    const { state, calls, deps } = makeWorld();
    const res = await call(mod, deps, { username: "alice" });
    expect(res).toEqual({ status: 200, body: { deleted: true } });

    for (const b of BUCKETS) expect(state.files[b]).toEqual([]);
    expect(state.authUser).toBe(false);

    const rpc = firstIndex(calls, "deleteAccountData");
    const firstRemove = firstIndex(calls, "removeFiles");
    const authDel = firstIndex(calls, "deleteAuthUser");
    expect(firstIndex(calls, "getUsername")).toBeLessThan(rpc);
    expect(firstIndex(calls, "hasLiveDuel")).toBeLessThan(rpc);
    expect(rpc).toBeGreaterThanOrEqual(0);
    expect(rpc).toBeLessThan(firstRemove);
    expect(firstRemove).toBeLessThan(authDel);
    const lastRemove = calls.map((c) => c[0]).lastIndexOf("removeFiles");
    expect(lastRemove).toBeLessThan(authDel);
  });

  test("typed username is matched after trimming and ignoring case", async () => {
    const mod = await load();
    const { state, deps } = makeWorld();
    const res = await call(mod, deps, { username: "  ALICE " });
    expect(res.status).toBe(200);
    expect(state.authUser).toBe(false);
  });

  test("wrong username is username_mismatch and nothing is deleted", async () => {
    const mod = await load();
    const { calls, deps } = makeWorld();
    const res = await call(mod, deps, { username: "alicia" });
    expect(res).toEqual({ status: 400, body: { error: "username_mismatch" } });
    expect(destructive(calls)).toEqual([]);
  });
});

describe("attempt to delete another account", () => {
  test("any id in the body is ignored; only the token's user is touched", async () => {
    const mod = await load();
    const { calls, deps } = makeWorld();
    const res = await call(mod, deps, { username: "alice", userId: OTHER, user_id: OTHER, id: OTHER });
    expect(res.status).toBe(200);
    for (const c of calls) {
      if (c[0] === "getUserId") continue;
      if (c[0] === "removeFiles") {
        for (const p of c[2] as string[]) expect(p.startsWith(`${ME}/`)).toBe(true);
        continue;
      }
      const userArg = c[0] === "listFiles" ? c[2] : c[1];
      expect(userArg).toBe(ME);
    }
  });

  test("typing another user's name does not delete anything", async () => {
    const mod = await load();
    const { calls, deps } = makeWorld();
    const res = await call(mod, deps, { username: "bob", userId: OTHER });
    expect(res).toEqual({ status: 400, body: { error: "username_mismatch" } });
    expect(destructive(calls)).toEqual([]);
  });

  test.each<[string, Record<string, string>]>([
    ["no header", {}],
    ["bad token", { authorization: "Bearer bad" }],
    ["empty bearer", { authorization: "Bearer" }],
    ["other scheme", { authorization: "Basic good" }],
  ])("401 not_signed_in with %s", async (_name, headers) => {
    const mod = await load();
    const { calls, deps } = makeWorld();
    const res = await call(mod, deps, { username: "alice" }, headers);
    expect(res).toEqual({ status: 401, body: { error: "not_signed_in" } });
    expect(destructive(calls)).toEqual([]);
  });

  test.each<[string, unknown]>([
    ["non-JSON body", "not json"],
    ["missing username", { userId: ME }],
    ["non-string username", { username: 42 }],
    ["array body", ["alice"]],
  ])("400 bad_request for %s", async (_name, body) => {
    const mod = await load();
    const { calls, deps } = makeWorld();
    const res = await call(mod, deps, body);
    expect(res).toEqual({ status: 400, body: { error: "bad_request" } });
    expect(destructive(calls)).toEqual([]);
  });
});

describe("live duel", () => {
  test("refuses with 409 live_duel and deletes nothing", async () => {
    const mod = await load();
    const { state, calls, deps } = makeWorld({ live: true });
    const res = await call(mod, deps, { username: "alice" });
    expect(res).toEqual({ status: 409, body: { error: "live_duel" } });
    expect(destructive(calls)).toEqual([]);
    expect(state.authUser).toBe(true);
  });

  test("a live_duel error raised by delete_account_data is also 409 and stops before storage and auth", async () => {
    const mod = await load();
    const { calls, deps } = makeWorld({ rpcError: "live_duel" });
    const res = await call(mod, deps, { username: "alice" });
    expect(res).toEqual({ status: 409, body: { error: "live_duel" } });
    expect(firstIndex(calls, "removeFiles")).toBe(-1);
    expect(firstIndex(calls, "deleteAuthUser")).toBe(-1);
  });

  test("any other RPC error is a 500 internal without leaking the message", async () => {
    const mod = await load();
    const { calls, deps } = makeWorld({ rpcError: "permission denied for table secrets" });
    const res = await call(mod, deps, { username: "alice" });
    expect(res).toEqual({ status: 500, body: { error: "internal" } });
    expect(firstIndex(calls, "deleteAuthUser")).toBe(-1);
  });
});

describe("failure halfway then retry", () => {
  test("a storage failure returns 500 and keeps the auth user; the retry finishes without a profile", async () => {
    const mod = await load();
    const world = makeWorld({ failRemoveOnce: "banners" });
    const first = await call(mod, world.deps, { username: "alice" });
    expect(first).toEqual({ status: 500, body: { error: "internal" } });
    expect(world.state.authUser).toBe(true);
    expect(firstIndex(world.calls, "deleteAuthUser")).toBe(-1);
    // The RPC already ran, so the profile is gone now.
    expect(world.state.profile).toBeNull();

    world.calls.length = 0;
    const retry = await call(mod, world.deps, { username: "alice" });
    expect(retry).toEqual({ status: 200, body: { deleted: true } });
    for (const b of BUCKETS) expect(world.state.files[b]).toEqual([]);
    expect(world.state.authUser).toBe(false);
  });

  test("with no files left, no storage step fails and the auth user is still deleted", async () => {
    const mod = await load();
    const world = makeWorld();
    for (const b of BUCKETS) world.state.files[b] = [];
    const res = await call(mod, world.deps, { username: "alice" });
    expect(res.status).toBe(200);
    expect(world.state.authUser).toBe(false);
    for (const c of world.calls.filter((c) => c[0] === "removeFiles")) {
      expect((c[2] as string[]).length).toBeGreaterThan(0);
    }
  });
});

describe("wiring", () => {
  test("config.toml registers delete-account with verify_jwt = true", () => {
    const toml = readFileSync(CONFIG, "utf8");
    expect(toml).toMatch(/\[functions\.delete-account\]\s*\n\s*verify_jwt\s*=\s*true/);
  });

  test("index.ts and deno.json exist and the adapter uses the RPC, the three buckets and admin deleteUser", () => {
    expect(existsSync(INDEX), "index.ts should exist").toBe(true);
    expect(existsSync(DENO), "deno.json should exist").toBe(true);
    const src = readFileSync(INDEX, "utf8");
    expect(src).toContain("delete_account_data");
    for (const b of BUCKETS) expect(src).toContain(`"${b}"`);
    expect(src).toMatch(/auth\.admin\.deleteUser/);
    expect(src).toContain("is_ghost");
    expect(src).toContain("handleDeleteAccount");
    const deno = JSON.parse(readFileSync(DENO, "utf8"));
    expect(deno.imports["@supabase/supabase-js"]).toMatch(/^npm:@supabase\/supabase-js@/);
  });

  test("the rpc call uses the parameter name from the existing migration (p_uid)", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const param = sql.match(/function\s+public\.delete_account_data\s*\(\s*(\w+)\s+uuid\s*\)/)?.[1];
    expect(param).toBe("p_uid");
    expect(existsSync(INDEX), "index.ts should exist").toBe(true);
    const src = readFileSync(INDEX, "utf8");
    expect(src).toMatch(new RegExp(`rpc\\(\\s*["']delete_account_data["']\\s*,\\s*\\{\\s*${param}\\s*:`));
    expect(src).not.toContain("p_user");
  });

  test("the live-duel check matches the RPC: active, non-ghost, no ends_at filter; no stale 'does not exist' note", () => {
    expect(existsSync(INDEX), "index.ts should exist").toBe(true);
    const src = readFileSync(INDEX, "utf8");
    expect(src).toContain("\"active\"");
    expect(src).not.toContain("ends_at");
    expect(src).not.toMatch(/does not exist/i);
    expect(src).toContain("20261230160000_account_deletion.sql");
  });
});
