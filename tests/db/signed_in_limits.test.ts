import { beforeEach, describe, expect, test } from "vitest";
import { DEFAULT_SPRINT_SETTINGS } from "@/lib/sprint";
import { answerFor, createDb, makeUser, rpc, seedQuestions, startedAgo, type Db } from "./harness";

// Per-user rate limits on signed-in RPCs (20261230153000_signed_in_limits.sql).
// Floods go past 2x each limit so a fixed-window boundary can't hide it.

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

async function rankedMatch() {
  await seedQuestions(db, 5, "ranked");
  expect(await rpc(db, alice, "join_queue")).toBeNull();
  const mid = await rpc<string>(db, bob, "join_queue");
  expect(mid).toBeTruthy();
  await startedAgo(db, mid, 60);
  return mid;
}

const flag = (uid: string) => db.query(`insert into private.username_flags (user_id) values ($1) on conflict do nothing`, [uid]);

describe("floods are refused with rate_limited", () => {
  test("next_practice_question (600 / 10 min), per user", async () => {
    const err = await flood(1250, () => rpc(db, alice, "next_practice_question", [1, null, null]));
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
    expect(await errorOf(rpc(db, bob, "next_practice_question", [1, null, null]))).toBeNull();
  }, 300_000);

  test("submit_practice_answer (600 / 10 min)", async () => {
    await rpc(db, alice, "next_practice_question", [1, null, null]);
    const q = await currentQuestion(alice);
    const err = await flood(1250, async () => {
      await db.query(`update practice_state set current_question_id = $2 where user_id = $1 and discipline = 'math'`, [alice, q.id]);
      return rpc(db, alice, "submit_practice_answer", ["999999"]);
    });
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
  }, 300_000);

  test("report_question (30 / hour); a duplicate report uses no quota", async () => {
    const mid = await rankedMatch();
    // One real report, then many duplicates: those return quietly and count nothing.
    for (let i = 0; i < 100; i++) await rpc(db, alice, "report_question", [mid, "A", "same reason"]);
    // So 29 more distinct reports still fit in the 30.
    for (let i = 0; i < 29; i++) {
      expect(await errorOf(rpc(db, alice, "report_question", [mid, "A", `reason ${i}`])), `report #${i}`).toBeNull();
    }
    const err = await flood(60, (i) => rpc(db, alice, "report_question", [mid, "B", `flood ${i}`]));
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
    expect(await errorOf(rpc(db, bob, "report_question", [mid, "A", "bob's report"]))).toBeNull();
  }, 300_000);

  test("report_practice_question (30 / hour)", async () => {
    await rpc(db, alice, "next_practice_question", [1, null, null]);
    const q = await currentQuestion(alice);
    await rpc(db, alice, "submit_practice_answer", [q.answer]);
    // Duplicates while one is open use no quota.
    for (let i = 0; i < 50; i++) await rpc(db, alice, "report_practice_question", [q.id, "wrong answer"]);
    const err = await flood(260, async (i) => {
      await db.query(`update reports set resolved = true where reporter_id = $1`, [alice]);
      await rpc(db, alice, "report_practice_question", [q.id, `wrong answer ${i}`]);
    });
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
  }, 300_000);

  test("rename_username (20 / hour); a rejected name uses no quota", async () => {
    await flag(alice);
    for (let i = 0; i < 50; i++) {
      await expect(rpc(db, alice, "rename_username", ["bob"])).rejects.toThrow("username_taken");
    }
    const err = await flood(60, async (i) => {
      await flag(alice);
      await rpc(db, alice, "rename_username", [`Renamed${i}`]);
    });
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
    // Only valid renames counted: at least 20 of them went through before the refusal.
    const name = (await db.query<{ username: string }>(`select username from profiles where id = $1`, [alice])).rows[0].username;
    expect(Number(name.replace("Renamed", ""))).toBeGreaterThanOrEqual(19);

    await flag(bob);
    expect(await errorOf(rpc(db, bob, "rename_username", ["Bobby"]))).toBeNull();
  }, 300_000);

  test("update_profile_style (60 / hour), per user", async () => {
    const err = await flood(260, (i) => rpc(db, alice, "update_profile_style", ["grid", i % 7, null]));
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
    expect(await errorOf(rpc(db, bob, "update_profile_style", ["mountain", 2, "hi"]))).toBeNull();
  }, 300_000);

  test("log_event (120 / 10 min) counts repeats, per user", async () => {
    const err = await flood(260, () => rpc(db, alice, "log_event", ["visit"]));
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
    expect(await errorOf(rpc(db, bob, "log_event", ["visit"]))).toBeNull();
  }, 300_000);

  test("sprint_start (120 / hour) on top of the 60 runs / hour check", async () => {
    // Clearing runs sidesteps the runs-per-hour check, so only the new bucket can refuse.
    const err = await flood(260, async () => {
      await db.query(`delete from sprint_runs where user_id = $1`, [alice]);
      return sprintStart(alice);
    });
    expect(err?.message ?? "not refused").toMatch(/rate_limited/);
    expect((await sprintStart(bob)).id).toMatch(/^[0-9a-f-]{36}$/);
  }, 300_000);
});

describe("normal play passes", () => {
  test("30 practice questions, a few saves and events, and a Sprint start", async () => {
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
    expect((await sprintStart(alice)).id).toMatch(/^[0-9a-f-]{36}$/);
  }, 300_000);
});

describe("heartbeat, join_queue and submit_answer stay unlimited", () => {
  test("their bodies have no rate_limit", async () => {
    const r = await db.query<{ proname: string }>(
      `select proname from pg_proc where pronamespace = 'public'::regnamespace
         and proname in ('heartbeat', 'join_queue', 'submit_answer') and prosrc like '%rate_limit%'`,
    );
    expect(r.rows).toEqual([]);
  });

  test("a burst of heartbeats and repeat answers is never refused", async () => {
    const mid = await rankedMatch();
    const ans = await answerFor(db, mid, "A");
    const err = await flood(300, async (i) => {
      await rpc(db, alice, "heartbeat", [mid]);
      if (i % 2 === 0) await rpc(db, alice, "submit_answer", [mid, "A", ans]);
    });
    expect(err).toBeNull();
  }, 300_000);
});
