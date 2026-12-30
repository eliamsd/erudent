import { beforeEach, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, rpc, type Db } from "../db/harness";

// Ticket 603: public.events + public.log_event(p_name) with dedupe, caller-only writes, no player reads.

let db: Db;

beforeEach(async () => {
  db = await createDb();
}, 180_000);

async function errorOf(p: Promise<unknown>): Promise<Error | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e as Error;
  }
}

const count = async (uid: string, name?: string) =>
  Number(
    (
      await db.query<{ n: number }>(
        `select count(*)::int as n from public.events where user_id = $1 and ($2::text is null or name = $2)`,
        [uid, name ?? null],
      )
    ).rows[0].n,
  );

const logEventExists = async () =>
  (await db.query<{ p: string | null }>(`select to_regprocedure('public.log_event(text)')::text as p`)).rows[0].p !== null;

describe("schema and security surface", () => {
  test("events table has exactly id, user_id, name, created_at with RLS on", async () => {
    const cols = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'events' order by column_name`,
    );
    expect(cols.rows.map((r) => r.column_name)).toEqual(["created_at", "id", "name", "user_id"]);
    const rls = await db.query<{ r: boolean }>(
      `select relrowsecurity as r from pg_class where oid = to_regclass('public.events')`,
    );
    expect(rls.rows[0]?.r).toBe(true);
  });

  test("log_event is security definer with a pinned search_path, executable by authenticated only", async () => {
    const res = await db.query<{ secdef: boolean; cfg: string[] | null; nargs: number }>(
      `select prosecdef as secdef, proconfig as cfg, pronargs::int as nargs
         from pg_proc where oid = to_regprocedure('public.log_event(text)')`,
    );
    expect(res.rows.length).toBe(1);
    expect(res.rows[0].secdef).toBe(true);
    expect((res.rows[0].cfg ?? []).some((c) => c.startsWith("search_path="))).toBe(true);
    expect(res.rows[0].nargs).toBe(1);
    const priv = await db.query<{ anon: boolean; auth: boolean }>(
      `select has_function_privilege('anon', 'public.log_event(text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.log_event(text)', 'execute') as auth`,
    );
    expect(priv.rows[0]).toEqual({ anon: false, auth: true });
  });
});

describe("log_event behavior", () => {
  test("one-time events are stored once per user, repeat calls are no-ops", async () => {
    const a = await makeUser(db, "alice");
    for (const name of ["signup", "first_duel", "first_sprint"]) {
      expect(await errorOf(rpc(db, a, "log_event", [name]))).toBeNull();
      expect(await errorOf(rpc(db, a, "log_event", [name]))).toBeNull();
      expect(await count(a, name)).toBe(1);
    }
    expect(await count(a)).toBe(3);
  });

  test("visit is stored at most once per user per UTC day", async () => {
    const a = await makeUser(db, "alice");
    expect(await errorOf(rpc(db, a, "log_event", ["visit"]))).toBeNull();
    expect(await errorOf(rpc(db, a, "log_event", ["visit"]))).toBeNull();
    expect(await count(a, "visit")).toBe(1);

    await db.query(`update public.events set created_at = now() - interval '1 day' where user_id = $1`, [a]);
    expect(await errorOf(rpc(db, a, "log_event", ["visit"]))).toBeNull();
    expect(await count(a, "visit")).toBe(2);
    expect(await errorOf(rpc(db, a, "log_event", ["visit"]))).toBeNull();
    expect(await count(a, "visit")).toBe(2);
  });

  test("rows are recorded only for the caller", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bobby");
    expect(await errorOf(rpc(db, a, "log_event", ["signup"]))).toBeNull();
    expect(await count(a, "signup")).toBe(1);
    expect(await count(b)).toBe(0);
    // No way to pass another user's id.
    const err = await errorOf(asUser(db, a, `select public.log_event('signup', $1::uuid)`, [b]));
    expect(err).not.toBeNull();
    expect(await count(b)).toBe(0);
  });

  test("anon can't call log_event", async () => {
    expect(await logEventExists()).toBe(true);
    const err = await errorOf(asUser(db, null, `select public.log_event('visit')`));
    expect(err).not.toBeNull();
    expect(err!.message).toMatch(/permission denied/i);
  });

  test("unknown event names raise and store nothing", async () => {
    expect(await logEventExists()).toBe(true);
    const a = await makeUser(db, "alice");
    const err = await errorOf(rpc(db, a, "log_event", ["purchase"]));
    expect(err).not.toBeNull();
    expect(await count(a)).toBe(0);
  });

  test("players can't read or write the events table directly", async () => {
    const a = await makeUser(db, "alice");
    expect(await errorOf(rpc(db, a, "log_event", ["signup"]))).toBeNull();
    expect(await count(a)).toBe(1);

    let readable: unknown[] = [];
    const readErr = await errorOf(
      asUser(db, a, `select * from public.events`).then((rows) => {
        readable = rows;
      }),
    );
    if (readErr) expect(readErr.message).toMatch(/permission denied/i);
    else expect(readable).toEqual([]);

    const writeErr = await errorOf(
      asUser(db, a, `insert into public.events (user_id, name) values ($1, 'first_duel')`, [a]),
    );
    expect(writeErr).not.toBeNull();
    expect(await count(a, "first_duel")).toBe(0);
  });
});
