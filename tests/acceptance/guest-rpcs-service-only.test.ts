import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { asUser, createDb, seedQuestions, type Db } from "../db/harness";

// Definition of done: guest RPCs are service_role only, and a server-only service client exists.

const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const SERVICE = root("src/lib/supabase/service.ts");
const MIGRATIONS = root("supabase/migrations");

const mocks = vi.hoisted(() => ({
  createClient: vi.fn((...args: unknown[]) => ({ args })),
}));
vi.mock("server-only", () => ({}));
vi.mock("@supabase/supabase-js", () => ({ createClient: (...a: unknown[]) => mocks.createClient(...a) }));

type ServiceMod = { createServiceClient: () => unknown };

async function loadService(): Promise<ServiceMod> {
  expect(existsSync(SERVICE), "src/lib/supabase/service.ts should exist").toBe(true);
  const mod = (await import(/* @vite-ignore */ SERVICE)) as ServiceMod;
  expect(typeof mod.createServiceClient).toBe("function");
  return mod;
}

describe("migration", () => {
  test("a new migration after 20261228150000 revokes the guest RPCs; the live migration is untouched", () => {
    const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && f > "20261228150000");
    const hit = files.find((f) => /guest_start/.test(readFileSync(join(MIGRATIONS, f), "utf8")));
    expect(hit, "a migration dated after 20261228150000 should mention guest_start").toBeTruthy();
    const sql = readFileSync(join(MIGRATIONS, hit!), "utf8").toLowerCase();
    expect(sql).toMatch(/revoke[\s\S]*guest_start\s*\(\s*text\s*,\s*text\s*\)/);
    expect(sql).not.toMatch(/create\s+(or\s+replace\s+)?function/);
    const live = readFileSync(join(MIGRATIONS, "20261228120000_guest_match.sql"), "utf8");
    expect(live).toContain("grant execute on function public.guest_start(text, text) to anon, authenticated, service_role;");
  });
});

describe("guest RPC privileges", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createDb();
    await seedQuestions(db, 1, "practice");
  }, 180_000);

  async function asService<T>(sql: string, args: unknown[] = []): Promise<T[]> {
    return db.transaction(async (tx) => {
      await tx.exec("set local role service_role");
      return (await tx.query<T>(sql, args)).rows;
    });
  }

  test("anon gets permission denied on all three functions", async () => {
    const id = randomUUID();
    await expect(asUser(db, null, `select public.guest_start($1, $2)`, ["ip", "s"])).rejects.toThrow(/permission denied/);
    await expect(asUser(db, null, `select public.guest_answer($1::uuid, $2, $3::int, $4)`, [id, "s", 0, "1"])).rejects.toThrow(/permission denied/);
    await expect(asUser(db, null, `select public.guest_finish($1::uuid, $2)`, [id, "s"])).rejects.toThrow(/permission denied/);
  });

  test("authenticated gets permission denied on all three functions", async () => {
    const uid = randomUUID();
    const id = randomUUID();
    await expect(asUser(db, uid, `select public.guest_start($1, $2)`, ["ip", "s"])).rejects.toThrow(/permission denied/);
    await expect(asUser(db, uid, `select public.guest_answer($1::uuid, $2, $3::int, $4)`, [id, "s", 0, "1"])).rejects.toThrow(/permission denied/);
    await expect(asUser(db, uid, `select public.guest_finish($1::uuid, $2)`, [id, "s"])).rejects.toThrow(/permission denied/);
  });

  test("privileges: anon, authenticated and PUBLIC have no execute; service_role does", async () => {
    const rows = await db.query<{ proname: string; anon: boolean; authed: boolean; svc: boolean; acl: string | null }>(
      `select p.proname,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authed,
              has_function_privilege('service_role', p.oid, 'execute') as svc,
              p.proacl::text as acl
         from pg_proc p where p.pronamespace = 'public'::regnamespace
          and p.proname in ('guest_start', 'guest_answer', 'guest_finish') order by p.proname`,
    );
    expect(rows.rows.map((r) => r.proname)).toEqual(["guest_answer", "guest_finish", "guest_start"]);
    for (const r of rows.rows) {
      expect(r.anon, `${r.proname} anon`).toBe(false);
      expect(r.authed, `${r.proname} authenticated`).toBe(false);
      expect(r.svc, `${r.proname} service_role`).toBe(true);
      // PUBLIC grants show up as an entry starting with "=" in the ACL.
      expect(r.acl ?? "").not.toMatch(/[{,]=/);
    }
  });

  test("service_role plays a full guest match", async () => {
    const [{ v: s }] = await asService<{ v: { match_id: string; questions: unknown[] } }>(
      `select public.guest_start($1, $2) as v`,
      ["ip-hash", "sess"],
    );
    expect(s.match_id).toBeTruthy();
    expect(s.questions).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      const key = await db.query<{ answer: string }>(
        `select q.answer from guest_matches g join questions q on q.id = g.question_ids[$2::int + 1] where g.id = $1`,
        [s.match_id, i],
      );
      const [{ v: a }] = await asService<{ v: { status: string; correct: boolean } }>(
        `select public.guest_answer($1::uuid, $2, $3::int, $4) as v`,
        [s.match_id, "sess", i, key.rows[0].answer],
      );
      expect(a).toMatchObject({ status: "ok", correct: true });
    }
    const [{ v: f }] = await asService<{ v: { score: number } }>(`select public.guest_finish($1::uuid, $2) as v`, [s.match_id, "sess"]);
    expect(f.score).toBe(3);
  });
});

describe("service client", () => {
  const saved = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
  beforeEach(() => {
    mocks.createClient.mockClear();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (saved.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = saved.url;
    if (saved.key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = saved.key;
  });

  test("starts with import 'server-only' and server-only is a dependency", () => {
    expect(existsSync(SERVICE), "src/lib/supabase/service.ts should exist").toBe(true);
    const code = readFileSync(SERVICE, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("//"));
    expect(code[0]).toMatch(/^import\s+["']server-only["'];?$/);
    const pkg = JSON.parse(readFileSync(root("package.json"), "utf8")) as { dependencies?: Record<string, string> };
    expect(pkg.dependencies?.["server-only"]).toBeTruthy();
  });

  test("missing key: returns null, logs on the server, never builds a client", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { createServiceClient } = await loadService();
    expect(createServiceClient()).toBeNull();
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalled();
  });

  test("reads the key at call time, session persistence off, fresh client per call", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { createServiceClient } = await loadService();
    process.env.SUPABASE_SERVICE_ROLE_KEY = "svc-test-key";
    const a = createServiceClient();
    const b = createServiceClient();
    expect(a).toBeTruthy();
    expect(mocks.createClient).toHaveBeenCalledTimes(2);
    expect(a).not.toBe(b);
    const [url, key, opts] = mocks.createClient.mock.calls[0] as [string, string, { auth?: Record<string, unknown> }];
    expect(url).toBe("https://example.supabase.co");
    expect(key).toBe("svc-test-key");
    expect(opts?.auth?.persistSession).toBe(false);
    expect(opts?.auth?.autoRefreshToken).toBe(false);
  });

  test("no client component imports it; only the guest actions may", () => {
    expect(existsSync(SERVICE), "src/lib/supabase/service.ts should exist").toBe(true);
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const p = join(dir, n);
        return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
      });
    const importers = walk(root("src")).filter((f) => /supabase\/service["']/.test(readFileSync(f, "utf8")));
    expect(importers.map((f) => f.replace(/\\/g, "/"))).toEqual([expect.stringMatching(/src\/app\/try\/actions\.ts$/)]);
    for (const f of importers) {
      expect(readFileSync(f, "utf8")).not.toMatch(/^\s*["']use client["']/m);
    }
  });
});
