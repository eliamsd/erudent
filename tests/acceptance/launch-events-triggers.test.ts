import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { createDb, makeUser, rpc, type Db } from "../db/harness";

// Ticket 604: triggers log first_duel (ranked/async match -> finished, non-ghost players)
// and first_sprint (sprint_runs -> verified), once per user.

const MIGRATION = join(__dirname, "../../supabase/migrations/20261228160000_launch_events_triggers.sql");

let db: Db;

beforeEach(async () => {
  db = await createDb();
}, 180_000);

const count = async (uid: string, name: string) =>
  Number(
    (
      await db.query<{ n: number }>(`select count(*)::int as n from public.events where user_id = $1 and name = $2`, [
        uid,
        name,
      ])
    ).rows[0].n,
  );

async function newMatch(mode: "ranked" | "friend" | "async", players: { id: string; ghost?: boolean }[]) {
  const m = await db.query<{ id: string }>(
    `insert into public.matches (mode, status, started_at, ends_at) values ($1, 'active', now(), now() + interval '5 minutes') returning id`,
    [mode],
  );
  const id = m.rows[0].id;
  for (const p of players) {
    await db.query(`insert into public.match_players (match_id, user_id, elo_before, is_ghost) values ($1, $2, 900, $3)`, [
      id,
      p.id,
      p.ghost ?? false,
    ]);
  }
  return id;
}

const setMatchStatus = (id: string, status: string) =>
  db.query(`update public.matches set status = $2, finished_at = now() where id = $1`, [id, status]);

async function newRun(uid: string) {
  const r = await db.query<{ id: string }>(
    `insert into public.sprint_runs (user_id, seed, settings, preset, duration_sec) values ($1, 's', '{}'::jsonb, 'zetamac', 120) returning id`,
    [uid],
  );
  return r.rows[0].id;
}

const setRunStatus = (id: string, status: string) =>
  db.query(`update public.sprint_runs set status = $2 where id = $1`, [id, status]);

describe("migration file", () => {
  test("exists and does not redefine any existing function", () => {
    expect(existsSync(MIGRATION)).toBe(true);
    const sql = readFileSync(MIGRATION, "utf8");
    expect(sql).toMatch(/create\s+trigger/i);
    expect(sql).not.toMatch(/function\s+(public|private)\.(finish_match|log_event)\b/i);
    expect(sql).not.toMatch(/function\s+(public|private)\.\w*(finish|verify)\w*\s*\(/i);
  });
});

describe("first_duel", () => {
  test("finishing a first ranked match logs one first_duel per player; later matches add none", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bobby");
    const m1 = await newMatch("ranked", [{ id: a }, { id: b }]);
    expect(await count(a, "first_duel")).toBe(0);
    await setMatchStatus(m1, "finished");
    expect(await count(a, "first_duel")).toBe(1);
    expect(await count(b, "first_duel")).toBe(1);

    const m2 = await newMatch("ranked", [{ id: a }, { id: b }]);
    await setMatchStatus(m2, "finished");
    expect(await count(a, "first_duel")).toBe(1);
    expect(await count(b, "first_duel")).toBe(1);
  });

  test("async match logs the live player only, never the ghost", async () => {
    const a = await makeUser(db, "alice");
    const g = await makeUser(db, "ghosty");
    const m = await newMatch("async", [{ id: a }, { id: g, ghost: true }]);
    await setMatchStatus(m, "finished");
    expect(await count(a, "first_duel")).toBe(1);
    expect(await count(g, "first_duel")).toBe(0);
  });

  test("friend and void matches don't log first_duel", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bobby");
    const f = await newMatch("friend", [{ id: a }, { id: b }]);
    await setMatchStatus(f, "finished");
    const v = await newMatch("ranked", [{ id: a }, { id: b }]);
    await setMatchStatus(v, "void");
    expect(await count(a, "first_duel")).toBe(0);
    expect(await count(b, "first_duel")).toBe(0);

    const r = await newMatch("ranked", [{ id: a }, { id: b }]);
    await setMatchStatus(r, "finished");
    expect(await count(a, "first_duel")).toBe(1);
  });

  test("an earlier client-logged first_duel isn't duplicated", async () => {
    const a = await makeUser(db, "alice");
    const b = await makeUser(db, "bobby");
    await rpc(db, a, "log_event", ["first_duel"]);
    const m = await newMatch("ranked", [{ id: a }, { id: b }]);
    await setMatchStatus(m, "finished");
    expect(await count(a, "first_duel")).toBe(1);
    expect(await count(b, "first_duel")).toBe(1);
  });
});

describe("first_sprint", () => {
  test("verifying a first run logs exactly one first_sprint; later runs add none", async () => {
    const a = await makeUser(db, "alice");
    const r1 = await newRun(a);
    expect(await count(a, "first_sprint")).toBe(0);
    await setRunStatus(r1, "verified");
    expect(await count(a, "first_sprint")).toBe(1);

    const r2 = await newRun(a);
    await setRunStatus(r2, "verified");
    expect(await count(a, "first_sprint")).toBe(1);
  });

  test("rejected and expired runs don't log first_sprint", async () => {
    const a = await makeUser(db, "alice");
    await setRunStatus(await newRun(a), "rejected");
    await setRunStatus(await newRun(a), "expired");
    expect(await count(a, "first_sprint")).toBe(0);

    await setRunStatus(await newRun(a), "verified");
    expect(await count(a, "first_sprint")).toBe(1);
  });
});
