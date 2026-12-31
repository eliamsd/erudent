import { beforeEach, describe, expect, test } from "vitest";
import { asUser, createDb, makeUser, rpc, type Db } from "./harness";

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

const themeOf = async (uid: string) =>
  (await db.query<{ theme: string | null }>(`select theme from public.profiles where id = $1`, [uid])).rows[0].theme;

const IDS = ["black", "slate", "moss", "clay", "plum", "paper"];

describe("profiles.theme", () => {
  test("defaults to null", async () => {
    const a = await makeUser(db, "alice");
    expect(await themeOf(a)).toBeNull();
  });

  test("set_my_theme changes only the caller's row and returns the value", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bobby");
    expect(await rpc(db, a, "set_my_theme", ["plum"])).toBe("plum");
    expect(await themeOf(a)).toBe("plum");
    expect(await themeOf(b)).toBeNull();
  });

  test("null clears the theme", async () => {
    const a = await makeUser(db, "alice");
    await rpc(db, a, "set_my_theme", ["moss"]);
    expect(await rpc(db, a, "set_my_theme", [null])).toBeNull();
    expect(await themeOf(a)).toBeNull();
  });

  test("accepts all six ids", async () => {
    const a = await makeUser(db, "alice");
    for (const id of IDS) {
      expect(await rpc(db, a, "set_my_theme", [id])).toBe(id);
      expect(await themeOf(a)).toBe(id);
    }
  });

  test("refuses bad values and keeps the stored one", async () => {
    const a = await makeUser(db, "alice");
    await rpc(db, a, "set_my_theme", ["paper"]);
    for (const bad of ["Black", " black", "black ", "", "x", "dark", "device"]) {
      const err = await errorOf(rpc(db, a, "set_my_theme", [bad]));
      expect(err, JSON.stringify(bad)).not.toBeNull();
      expect(await themeOf(a)).toBe("paper");
    }
  });

  test("my_player returns theme as its last column", async () => {
    const a = await makeUser(db, "alice");
    let rows = await asUser<Record<string, unknown>>(db, a, `select * from public.my_player()`);
    expect(rows.length).toBe(1);
    const keys = Object.keys(rows[0]);
    expect(keys[keys.length - 1]).toBe("theme");
    expect(keys.slice(0, -1)).toEqual([
      "id",
      "username",
      "elo",
      "matches_played",
      "wins",
      "losses",
      "draws",
      "needs_rename",
      "banner",
      "accent",
      "tagline",
      "avatar_path",
      "banner_path",
      "avatar_review",
      "banner_review",
    ]);
    expect(rows[0].theme).toBeNull();

    await rpc(db, a, "set_my_theme", ["clay"]);
    rows = await asUser<Record<string, unknown>>(db, a, `select * from public.my_player()`);
    expect(rows[0].theme).toBe("clay");
  });

  test("anon can't call set_my_theme", async () => {
    const err = await errorOf(asUser(db, null, `select public.set_my_theme('black')`));
    expect(err?.message ?? "").toMatch(/permission denied/i);
  });

  test("a direct UPDATE as authenticated fails", async () => {
    const a = await makeUser(db, "alice");
    const err = await errorOf(asUser(db, a, `update public.profiles set theme = 'slate' where id = $1`, [a]));
    expect(err).not.toBeNull();
    expect(await themeOf(a)).toBeNull();
  });

  test("get_profile has no theme key", async () => {
    const a = await makeUser(db, "alice");
    await rpc(db, a, "set_my_theme", ["black"]);
    const rows = await asUser<Record<string, unknown>>(db, null, `select * from public.get_profile('alice')`);
    expect(rows.length).toBe(1);
    expect(Object.keys(rows[0])).not.toContain("theme");
  });
});
