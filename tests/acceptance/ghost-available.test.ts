import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, test } from "vitest";
import * as erudent from "@/lib/erudent";
import { answerFor, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "../db/harness";

// public.ghost_available(): signed-in only, rate limited, returns one boolean that matches
// private.find_ghost_source for the caller's Elo. api.ghostAvailable resolves false on any error.

let db: Db;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db);
}, 180_000);

const count = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ n: number }>(`select count(*)::int n from ${sql}`, params)).rows[0].n;

/** Call ghost_available as `uid`; returns the value or the error message. */
async function ask(uid: string): Promise<{ v: unknown; err: string | null }> {
  try {
    return { v: await rpc(db, uid, "ghost_available"), err: null };
  } catch (e) {
    return { v: undefined, err: (e as Error).message };
  }
}

/** A finished ranked duel. Each player answers the first N slots (wrong for the second player). */
async function recordedDuel(aElo: number, bElo: number, aAnswers: number, bAnswers: number) {
  const a = await makeUser(db, "alice", aElo);
  const b = await makeUser(db, "bob", bElo);
  expect(await rpc(db, a, "join_queue")).toBeNull();
  await db.query(`update queue set joined_at = now() - interval '20 seconds' where user_id = $1`, [a]);
  const mid = await rpc<string>(db, b, "join_queue");
  expect(mid).toBeTruthy();
  await startedAgo(db, mid, 60);
  const slots = ["A", "B", "C"];
  for (const slot of slots.slice(0, aAnswers)) {
    await rpc(db, a, "submit_answer", [mid, slot, await answerFor(db, mid, slot)]);
  }
  for (const slot of slots.slice(0, bAnswers)) {
    const ans = await answerFor(db, mid, slot);
    await rpc(db, b, "submit_answer", [mid, slot, String(Number(ans) + 1)]);
  }
  await startedAgo(db, mid, 400);
  await rpc(db, a, "finish_match", [mid]);
  return { a, b, mid };
}

const sourceExists = async (uid: string, elo: number) =>
  (await db.query(`select * from private.find_ghost_source($1, $2)`, [uid, elo])).rows.length > 0;

describe("ghost_available()", () => {
  test("is a security definer function returning boolean with a pinned search_path", async () => {
    const r = await db.query<{ ret: string; secdef: boolean; cfg: string[] | null }>(
      `select p.prorettype::regtype::text as ret, p.prosecdef as secdef, p.proconfig as cfg
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'ghost_available'`,
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].ret).toBe("boolean");
    expect(r.rows[0].secdef).toBe(true);
    expect((r.rows[0].cfg ?? []).some((c) => c.startsWith("search_path="))).toBe(true);
  });

  test("only authenticated can execute it; anon and public cannot", async () => {
    const g = await db.query<{ anon: boolean | null; authd: boolean | null; pub: boolean | null }>(
      `select bool_or(has_function_privilege('anon', p.oid, 'execute')) as anon,
              bool_or(has_function_privilege('authenticated', p.oid, 'execute')) as authd,
              bool_or(exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                               where x.grantee = 0 and x.privilege_type = 'EXECUTE')) as pub
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'ghost_available'`,
    );
    expect(g.rows[0]).toEqual({ anon: false, authd: true, pub: false });
  });

  test("true when a recorded run fits the caller, and it changes nothing", async () => {
    await recordedDuel(900, 1100, 3, 1);
    const carl = await makeUser(db, "carl", 1450); // bob is 350 away and answered once
    const before = await count(`matches`);
    expect(await ask(carl)).toEqual({ v: true, err: null });
    expect(await count(`matches`)).toBe(before);
    expect(await count(`queue where user_id = $1`, [carl])).toBe(0);
  });

  test("false when no recorded run fits", async () => {
    const lonely = await makeUser(db, "lonely", 1000);
    expect(await ask(lonely)).toEqual({ v: false, err: null }); // empty pool
    await recordedDuel(900, 1100, 3, 3);
    const carl = await makeUser(db, "carl", 1600); // bob 500 away, alice 700 away
    expect(await ask(carl)).toEqual({ v: false, err: null });
  });

  test("matches the real ghost search for the same caller", async () => {
    const { mid } = await recordedDuel(1000, 1200, 3, 0); // bob gave zero answers: only alice is usable
    const cases: [string, number][] = [
      ["carl", 1000],
      ["dana", 1450],
      ["erin", 1401],
      ["fred", 1500],
    ];
    for (const [name, elo] of cases) {
      const u = await makeUser(db, name, elo);
      const res = await ask(u);
      expect(res.err, name).toBeNull();
      expect(res.v, name).toBe(await sourceExists(u, elo));
    }
    // a caller who has seen the only usable run's questions gets false, like the real search
    const gina = await makeUser(db, "gina", 1000);
    await db.query(
      `insert into seen_questions (user_id, question_id)
       select $1, question_id from match_questions where match_id = $2 on conflict do nothing`,
      [gina, mid],
    );
    expect(await sourceExists(gina, 1000)).toBe(false);
    expect(await ask(gina)).toEqual({ v: false, err: null });
  });

  test("anon is denied", async () => {
    const err = await db
      .transaction(async (tx) => {
        await tx.query(`select set_config('request.jwt.claim.sub', '', true)`);
        await tx.exec(`set local role anon`);
        await tx.query(`select public.ghost_available() as v`);
        return null;
      })
      .catch((e: Error) => e.message);
    expect(err).toMatch(/permission denied/);
  });

  test("rate limits each caller with rate_limited", async () => {
    await recordedDuel(900, 1100, 3, 1);
    const carl = await makeUser(db, "carl", 1450);
    const dana = await makeUser(db, "dana", 1450);
    // one transaction so now() (and the rate-limit window) can't roll over mid-test
    const out = await db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [carl]);
      await tx.exec(`set local role authenticated`);
      const res: (string | null)[] = [];
      for (let i = 0; i < 200; i++) {
        await tx.exec("savepoint call");
        try {
          await tx.query(`select public.ghost_available() as v`);
          await tx.exec("release savepoint call");
          res.push(null);
        } catch (e) {
          await tx.exec("rollback to savepoint call");
          res.push((e as Error).message);
        }
      }
      return res;
    });
    expect(out.slice(0, 20).every((e) => e === null)).toBe(true);
    const first = out.findIndex((e) => e !== null);
    expect(first).toBeGreaterThan(-1);
    expect(out[first]).toMatch(/rate_limited/);
    expect(out.slice(first).every((e) => e !== null && /rate_limited/.test(e))).toBe(true);
    // another caller is not affected
    expect(await ask(dana)).toEqual({ v: true, err: null });
  });
});

describe("api.ghostAvailable", () => {
  const api = erudent.api as unknown as Record<string, unknown>;
  const fake = (impl: (fn: string, args?: unknown) => unknown) => ({ rpc: impl }) as unknown as SupabaseClient;

  test("calls ghost_available and resolves true only for true", async () => {
    expect(typeof api.ghostAvailable).toBe("function");
    const ghostAvailable = api.ghostAvailable as (sb: SupabaseClient) => Promise<boolean>;
    const calls: string[] = [];
    const yes = fake(async (fn) => {
      calls.push(fn);
      return { data: true, error: null };
    });
    await expect(ghostAvailable(yes)).resolves.toBe(true);
    expect(calls).toEqual(["ghost_available"]);
    await expect(ghostAvailable(fake(async () => ({ data: false, error: null })))).resolves.toBe(false);
    await expect(ghostAvailable(fake(async () => ({ data: null, error: null })))).resolves.toBe(false);
  });

  test("resolves false on any error", async () => {
    expect(typeof api.ghostAvailable).toBe("function");
    const ghostAvailable = api.ghostAvailable as (sb: SupabaseClient) => Promise<boolean>;
    const limited = fake(async () => ({ data: null, error: { message: "rate_limited", details: "" } }));
    await expect(ghostAvailable(limited)).resolves.toBe(false);
    const denied = fake(async () => ({ data: null, error: { message: "permission denied for function ghost_available", details: "" } }));
    await expect(ghostAvailable(denied)).resolves.toBe(false);
    const throws = fake(() => {
      throw new Error("network down");
    });
    await expect(ghostAvailable(throws)).resolves.toBe(false);
  });
});

describe("db tests", () => {
  test("tests/db/ghost_available.test.ts exists and covers the rules", () => {
    const file = join(__dirname, "../db/ghost_available.test.ts");
    expect(existsSync(file)).toBe(true);
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/ghost_available/);
    expect(src).toMatch(/rate_limited/);
    expect(src).toMatch(/find_ghost_source/);
    expect(src).toMatch(/anon/);
  });
});
