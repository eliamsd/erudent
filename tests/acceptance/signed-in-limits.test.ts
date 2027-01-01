import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";
import { createDb, makeUser, rpc, seedQuestions, type Db } from "../db/harness";

// Per-user limits on signed-in RPCs. Contract: practice limits are at most 600 per window,
// the others at most 120, each window at least 1 minute. Floods go past 2x that so a window
// boundary can't hide the limit.

let db: Db;
let alice: string;
let bob: string;

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db, 5, "practice");
  alice = await makeUser(db, "alice");
  bob = await makeUser(db, "bob");
}, 180_000);

async function errorOf(p: Promise<unknown>): Promise<Error | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e as Error;
  }
}

async function flood(max: number, once: (i: number) => Promise<unknown>) {
  for (let i = 0; i < max; i++) {
    const err = await errorOf(once(i));
    if (err) return err;
  }
  return null;
}

const currentQuestion = async (uid: string) =>
  (
    await db.query<{ id: string; answer: string }>(
      `select q.id, q.answer from practice_state s join questions q on q.id = s.current_question_id
        where s.user_id = $1 and s.discipline = 'math'`,
      [uid],
    )
  ).rows[0];

const START = `select public.sprint_start($1::uuid, $2::text, $3::text::jsonb, $4::text, $5::int) as v`;
async function sprintStart(uid: string) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role service_role`);
    return (await tx.query<{ v: { id: string } }>(START, [uid, "seed", JSON.stringify(DEFAULT_SPRINT_SETTINGS), "zetamac", 120])).rows[0].v;
  });
}

describe("floods are refused", () => {
  test("next_practice_question", async () => {
    const err = await flood(1250, () => rpc(db, alice, "next_practice_question", [1, null, null]));
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
  }, 300_000);

  test("submit_practice_answer", async () => {
    await rpc(db, alice, "next_practice_question", [1, null, null]);
    const q = await currentQuestion(alice);
    const err = await flood(1250, async () => {
      await db.query(`update practice_state set current_question_id = $2 where user_id = $1 and discipline = 'math'`, [alice, q.id]);
      return rpc(db, alice, "submit_practice_answer", ["999999"]);
    });
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
  }, 300_000);

  test("report_practice_question", async () => {
    await rpc(db, alice, "next_practice_question", [1, null, null]);
    const q = await currentQuestion(alice);
    await rpc(db, alice, "submit_practice_answer", [q.answer]);
    const err = await flood(260, async (i) => {
      await rpc(db, alice, "report_practice_question", [q.id, `wrong answer ${i}`]);
      // Staff resolved it, so the next report is a new one.
      await db.query(`update reports set resolved = true where reporter_id = $1`, [alice]);
    });
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
  }, 300_000);

  test("update_profile_style, per user", async () => {
    const err = await flood(260, (i) => rpc(db, alice, "update_profile_style", ["grid", i % 7, null]));
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
    expect(await errorOf(rpc(db, bob, "update_profile_style", ["mountain", 2, "hi"]))).toBeNull();
  }, 300_000);

  test("log_event", async () => {
    const err = await flood(260, () => rpc(db, alice, "log_event", ["visit"]));
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
    expect(await errorOf(rpc(db, bob, "log_event", ["visit"]))).toBeNull();
  }, 300_000);
});

describe("normal play passes", () => {
  test("a 30-question practice session, a few profile saves and events, and a Sprint start", async () => {
    for (let i = 0; i < 30; i++) {
      expect(await errorOf(rpc(db, alice, "next_practice_question", [null, null, null])), `next #${i}`).toBeNull();
      const q = await currentQuestion(alice);
      const res = await rpc<{ status: string }>(db, alice, "submit_practice_answer", [i % 3 === 0 ? "999999" : q.answer]);
      expect(res.status, `submit #${i}`).not.toBe("no_question");
    }
    for (let i = 0; i < 3; i++) {
      expect(await errorOf(rpc(db, alice, "log_event", ["visit"]))).toBeNull();
      expect(await errorOf(rpc(db, alice, "update_profile_style", ["solid", i, null]))).toBeNull();
    }
    const run = await sprintStart(alice);
    expect(run.id).toMatch(/^[0-9a-f-]{36}$/);
  }, 300_000);
});

describe("scope", () => {
  test("the migration exists and leaves heartbeat, join_queue and submit_answer alone", () => {
    const file = join(__dirname, "../../supabase/migrations/20261230153000_signed_in_limits.sql");
    expect(existsSync(file)).toBe(true);
    const sql = readFileSync(file, "utf8");
    expect(sql).toMatch(/private\.rate_limit\(/);
    expect(sql).not.toMatch(/function\s+(public\.)?(heartbeat|join_queue|submit_answer)\s*\(/i);
  });

  test("grants are unchanged", async () => {
    const signedIn = [
      "public.submit_practice_answer(text,text)",
      "public.next_practice_question(int,int,int,text)",
      "public.report_question(uuid,text,text)",
      "public.report_practice_question(uuid,text)",
      "public.rename_username(text)",
      "public.update_profile_style(text,int,text)",
      "public.log_event(text)",
    ];
    for (const sig of signedIn) {
      const r = await db.query<{ anon: boolean; authd: boolean }>(
        `select has_function_privilege('anon', $1, 'execute') as anon, has_function_privilege('authenticated', $1, 'execute') as authd`,
        [sig],
      );
      expect(r.rows[0], sig).toEqual({ anon: false, authd: true });
    }
    const s = await db.query<{ authd: boolean; svc: boolean }>(
      `select has_function_privilege('authenticated', 'public.sprint_start(uuid,text,jsonb,text,int)', 'execute') as authd,
              has_function_privilege('service_role', 'public.sprint_start(uuid,text,jsonb,text,int)', 'execute') as svc`,
    );
    expect(s.rows[0]).toEqual({ authd: false, svc: true });
  });
});
