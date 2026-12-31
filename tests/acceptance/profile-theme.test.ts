import { beforeEach, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, rpc, type Db } from "../db/harness";

// Definition of done for #701: private profiles.theme column, set_my_theme RPC, my_player returns theme.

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

const hasColumn = async () =>
  (
    await db.query<{ n: number }>(
      `select count(*)::int as n from information_schema.columns
        where table_schema = 'public' and table_name = 'profiles' and column_name = 'theme' and is_nullable = 'YES'`,
    )
  ).rows[0].n === 1;

const hasFn = async () =>
  (await db.query<{ p: string | null }>(`select to_regprocedure('public.set_my_theme(text)')::text as p`)).rows[0].p !==
  null;

const themeOf = async (uid: string) =>
  (await db.query<{ theme: string | null }>(`select theme from public.profiles where id = $1`, [uid])).rows[0].theme;

const IDS = ["black", "slate", "moss", "clay", "plum", "paper"];

describe("profiles.theme column", () => {
  test("nullable and null by default", async () => {
    expect(await hasColumn()).toBe(true);
    const a = await makeUser(db, "alice");
    expect(await themeOf(a)).toBeNull();
  });

  test("check constraint refuses values outside the six ids, even for direct writes", async () => {
    expect(await hasColumn()).toBe(true);
    const a = await makeUser(db, "alice");
    const err = await errorOf(db.query(`update public.profiles set theme = 'dark' where id = $1`, [a]));
    expect(err?.message ?? "").toMatch(/check|violat/i);
    await db.query(`update public.profiles set theme = 'slate' where id = $1`, [a]);
    expect(await themeOf(a)).toBe("slate");
  });

  test("authenticated can't update the column directly", async () => {
    expect(await hasColumn()).toBe(true);
    const a = await makeUser(db, "alice");
    const err = await errorOf(asUser(db, a, `update public.profiles set theme = 'black' where id = $1`, [a]));
    expect(err).not.toBeNull();
    expect(await themeOf(a)).toBeNull();
  });
});

describe("set_my_theme", () => {
  test("security definer, pinned search_path, authenticated only", async () => {
    expect(await hasFn()).toBe(true);
    const res = await db.query<{ secdef: boolean; cfg: string[] | null }>(
      `select prosecdef as secdef, proconfig as cfg from pg_proc where oid = to_regprocedure('public.set_my_theme(text)')`,
    );
    expect(res.rows[0].secdef).toBe(true);
    expect((res.rows[0].cfg ?? []).some((c) => c.startsWith("search_path="))).toBe(true);
    const priv = await db.query<{ anon: boolean; auth: boolean }>(
      `select has_function_privilege('anon', 'public.set_my_theme(text)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.set_my_theme(text)', 'execute') as auth`,
    );
    expect(priv.rows[0]).toEqual({ anon: false, auth: true });
  });

  test("anon gets permission denied", async () => {
    expect(await hasFn()).toBe(true);
    const err = await errorOf(asUser(db, null, `select public.set_my_theme('black')`));
    expect(err?.message ?? "").toMatch(/permission denied/i);
  });

  test("requires auth.uid()", async () => {
    expect(await hasFn()).toBe(true);
    const err = await errorOf(
      db.transaction(async (tx) => {
        await tx.exec(`set local role authenticated`);
        await tx.query(`select public.set_my_theme('black')`);
      }),
    );
    expect(err).not.toBeNull();
  });

  test("saves only the caller's row and returns the stored value", async () => {
    expect(await hasFn()).toBe(true);
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bobby");
    expect(await rpc(db, a, "set_my_theme", ["moss"])).toBe("moss");
    expect(await themeOf(a)).toBe("moss");
    expect(await themeOf(b)).toBeNull();
  });

  test("accepts all six ids and null clears it", async () => {
    expect(await hasFn()).toBe(true);
    const a = await makeUser(db, "alice");
    for (const id of IDS) {
      expect(await rpc(db, a, "set_my_theme", [id])).toBe(id);
      expect(await themeOf(a)).toBe(id);
    }
    expect(await rpc(db, a, "set_my_theme", [null])).toBeNull();
    expect(await themeOf(a)).toBeNull();
  });

  test("refuses bad values and leaves the stored theme alone", async () => {
    expect(await hasFn()).toBe(true);
    const a = await makeUser(db, "alice");
    await rpc(db, a, "set_my_theme", ["clay"]);
    for (const bad of ["Black", " black", "", "x", "dark", "light", "system"]) {
      const err = await errorOf(rpc(db, a, "set_my_theme", [bad]));
      expect(err, JSON.stringify(bad)).not.toBeNull();
    }
    expect(await themeOf(a)).toBe("clay");
  });
});

describe("read paths", () => {
  test("my_player returns theme as its last column, keeping the old columns", async () => {
    expect(await hasFn()).toBe(true);
    const a = await makeUser(db, "alice");
    await rpc(db, a, "set_my_theme", ["slate"]);
    const rows = await asUser<Record<string, unknown>>(db, a, `select * from public.my_player()`);
    expect(rows.length).toBe(1);
    const keys = Object.keys(rows[0]);
    expect(keys[keys.length - 1]).toBe("theme");
    for (const k of ["id", "username", "elo", "needs_rename", "avatar_path", "avatar_review", "banner_review"]) {
      expect(keys).toContain(k);
    }
    expect(rows[0].theme).toBe("slate");
    expect(rows[0].username).toBe("alice");
  });

  test("my_player stays authenticated only", async () => {
    expect(await hasFn()).toBe(true);
    const priv = await db.query<{ anon: boolean; auth: boolean }>(
      `select has_function_privilege('anon', 'public.my_player()', 'execute') as anon,
              has_function_privilege('authenticated', 'public.my_player()', 'execute') as auth`,
    );
    expect(priv.rows[0]).toEqual({ anon: false, auth: true });
  });

  test("get_profile does not expose theme, and only my_player returns a theme column", async () => {
    expect(await hasFn()).toBe(true);
    const a = await makeUser(db, "alice");
    await rpc(db, a, "set_my_theme", ["plum"]);
    const rows = await asUser<Record<string, unknown>>(db, null, `select * from public.get_profile('alice')`);
    expect(rows.length).toBe(1);
    expect(Object.keys(rows[0])).not.toContain("theme");
    expect(JSON.stringify(rows[0])).not.toContain("plum");
    const fns = await db.query<{ proname: string }>(
      `select distinct p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proargnames is not null and p.proargmodes is not null
          and exists (select 1 from unnest(p.proargnames, p.proargmodes::text[]) as a(name, mode)
                       where a.name = 'theme' and a.mode in ('o', 't', 'b'))`,
    );
    expect(fns.rows.map((r) => r.proname)).toEqual(["my_player"]);
  });
});
