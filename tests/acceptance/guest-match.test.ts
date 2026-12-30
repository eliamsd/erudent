import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { answerKeysIn, asUser, createDb, makeUser, seedQuestions, type Db } from "../db/harness";

// Guest matches: service_role-only RPCs guest_start / guest_answer / guest_finish. Practice pool (math, active) only.
// Rate limit: 10 guest_start per ip_hash per hour.

let db: Db;
const IP = "ip-hash-a";
const SESS = "session-hash-a";

type Start = { match_id: string; questions: { idx: number; prompt: string; choices: unknown }[] };
type Answer = { status: string; correct?: boolean; answer?: string };
type Finish = { score: number; total_ms: number; compared_to: number; beat_pct: number | null };

beforeEach(async () => {
  db = await createDb();
  await seedQuestions(db, 5, "ranked");
  await seedQuestions(db, 1, "practice"); // 6 active math practice questions
}, 180_000);

async function anon<T = unknown>(fn: string, args: unknown[]): Promise<T> {
  const ph = args.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await db.transaction(async (tx) => {
    await tx.exec("set local role service_role");
    return (await tx.query<{ v: T }>(`select public.${fn}(${ph}) as v`, args)).rows;
  });
  return rows[0].v;
}
const start = (ip = IP, s = SESS) => anon<Start>("guest_start", [ip, s]);
const answer = (m: string, idx: number, a: string, s = SESS) => anon<Answer>("guest_answer", [m, s, idx, a]);
const finish = (m: string, s = SESS) => anon<Finish>("guest_finish", [m, s]);

async function row(m: string) {
  const r = await db.query<{ question_ids: string[]; answers: (string | null)[]; correct: (boolean | null)[]; ms: (number | null)[]; finished_at: unknown }>(
    `select question_ids, answers, correct, ms, finished_at from guest_matches where id = $1`,
    [m],
  );
  return r.rows[0];
}
async function answerAt(m: string, idx: number) {
  const r = await db.query<{ answer: string }>(
    `select q.answer from guest_matches g join questions q on q.id = g.question_ids[$2::int + 1] where g.id = $1`,
    [m, idx],
  );
  return r.rows[0].answer;
}
const count = async (table: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n;

describe("guest_start", () => {
  test("returns a match id and 3 prompts in order, never answers", async () => {
    const r = await start();
    expect(r.match_id).toBeTruthy();
    expect(r.questions).toHaveLength(3);
    expect(r.questions.map((q) => q.idx)).toEqual([0, 1, 2]);
    expect(answerKeysIn(r)).toEqual([]);
    expect(JSON.stringify(r)).not.toContain('"correct"');
    const g = await row(r.match_id);
    const prompts = await db.query<{ id: string; prompt: string }>(`select id, prompt from questions where id = any($1::uuid[])`, [g.question_ids]);
    const byId = new Map(prompts.rows.map((p) => [p.id, p.prompt]));
    expect(r.questions.map((q) => q.prompt)).toEqual(g.question_ids.map((id) => byId.get(id)));
    expect(g.answers).toEqual([null, null, null]);
  });

  test("uses only active math practice questions; ranked bank never used", async () => {
    await db.query(`insert into questions (tier, topic, prompt, answer, pool, discipline) values (1, 'Bio', 'Med practice', '7', 'practice', 'medicine')`);
    await db.query(`update questions set active = false where prompt = 'Tier 1 practice question 1'`);
    const used = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const r = await start(IP, `s${i}`);
      (await row(r.match_id)).question_ids.forEach((id) => used.add(id));
    }
    const bad = await db.query(
      `select id from questions where id = any($1::uuid[]) and (pool <> 'practice' or not active or discipline <> 'math')`,
      [[...used]],
    );
    expect(bad.rows).toEqual([]);
    expect(used.size).toBeGreaterThan(0);
  });

  test("fewer than 3 eligible questions: no_questions and no match row", async () => {
    await db.query(`update questions set active = false where pool = 'practice' and tier > 2`);
    await expect(start()).rejects.toThrow(/no_questions/);
    expect(await count("guest_matches")).toBe(0);
  });

  test("rate limit: 10 per ip_hash per hour, 11th raises rate_limited, other ips unaffected, window expires", async () => {
    for (let i = 0; i < 10; i++) await start(IP, `s${i}`);
    await expect(start(IP, "s10")).rejects.toThrow(/rate_limited/);
    expect(await count("guest_matches")).toBe(10);
    const other = await start("ip-hash-b", "sb");
    expect(other.match_id).toBeTruthy();
    await db.query(`update guest_rate_hits set created_at = created_at - interval '2 hours'`);
    const again = await start(IP, "s11");
    expect(again.match_id).toBeTruthy();
  });
});

describe("guest_answer", () => {
  test("full match: answers are marked on the server, then correctness and answer revealed", async () => {
    const { match_id } = await start();
    const a0 = await answerAt(match_id, 0);
    const a2 = await answerAt(match_id, 2);
    const r0 = await answer(match_id, 0, a0);
    expect(r0).toMatchObject({ status: "ok", correct: true, answer: a0 });
    expect(answerKeysIn(r0)).toEqual(["answer"]);
    const r1 = await answer(match_id, 1, "0");
    expect(r1).toMatchObject({ status: "ok", correct: false, answer: await answerAt(match_id, 1) });
    const r2 = await answer(match_id, 2, a2);
    expect(r2.correct).toBe(true);
    const g = await row(match_id);
    expect(g.correct).toEqual([true, false, true]);
    expect(g.answers).toEqual([a0, "0", a2]);
    for (const ms of g.ms) expect(typeof ms === "number" && ms >= 0).toBe(true);
    const f = await finish(match_id);
    expect(f.score).toBe(2);
    expect(f.total_ms).toBeGreaterThanOrEqual(0);
    expect((await row(match_id)).finished_at).not.toBeNull();
  });

  test("invalid format reveals nothing and does not use the attempt", async () => {
    const { match_id } = await start();
    const r = await answer(match_id, 0, "abc");
    expect(r.status).toBe("invalid_format");
    expect(answerKeysIn(r)).toEqual([]);
    expect((await row(match_id)).answers[0]).toBeNull();
    expect((await answer(match_id, 0, await answerAt(match_id, 0))).correct).toBe(true);
  });

  test("rejects wrong session, bad idx, repeats and answers after finish", async () => {
    const { match_id } = await start();
    await expect(answer(match_id, 0, "1", "someone-else")).rejects.toThrow();
    expect((await row(match_id)).answers).toEqual([null, null, null]);
    await expect(answer(match_id, 3, "1")).rejects.toThrow(/invalid_idx/);
    await expect(answer(match_id, -1, "1")).rejects.toThrow(/invalid_idx/);
    await answer(match_id, 0, "0");
    await expect(answer(match_id, 0, await answerAt(match_id, 0))).rejects.toThrow(/already_answered/);
    expect((await row(match_id)).answers[0]).toBe("0");
    await finish(match_id);
    await expect(answer(match_id, 1, "1")).rejects.toThrow(/match_finished/);
  });
});

describe("guest_finish", () => {
  test("compares with recorded runs; empty baseline is fine; repeat finish adds nothing", async () => {
    const m1 = (await start(IP, "s1")).match_id;
    const f1 = await finish(m1, "s1");
    expect(f1).toMatchObject({ score: 0, compared_to: 0, beat_pct: null });
    expect(await count("guest_recorded_runs")).toBe(1);

    const m2 = (await start(IP, "s2")).match_id;
    for (let i = 0; i < 3; i++) await answer(m2, i, await answerAt(m2, i), "s2");
    const f2 = await finish(m2, "s2");
    expect(f2).toMatchObject({ score: 3, compared_to: 1, beat_pct: 100 });
    expect(await count("guest_recorded_runs")).toBe(2);

    const again = await finish(m2, "s2");
    expect(again.score).toBe(3);
    expect(again.total_ms).toBe(f2.total_ms);
    expect(await count("guest_recorded_runs")).toBe(2);
    await expect(finish(m1, "wrong")).rejects.toThrow();
  });
});

describe("isolation and security", () => {
  test("no Elo, profile or match writes", async () => {
    await makeUser(db, "alice", 1234, 7);
    const snap = async () => ({
      profiles: (await db.query(`select * from profiles order by id`)).rows,
      matches: await count("matches"),
      match_players: await count("match_players"),
      submissions: await count("submissions"),
      practice_attempts: await count("practice_attempts"),
      seen_questions: await count("seen_questions"),
    });
    const before = await snap();
    const { match_id } = await start();
    for (let i = 0; i < 3; i++) await answer(match_id, i, await answerAt(match_id, i));
    await finish(match_id);
    expect(await snap()).toEqual(before);
  });

  test("RLS on, no direct table access, recorded runs hold no hashes", async () => {
    for (const t of ["guest_matches", "guest_rate_hits", "guest_recorded_runs"]) {
      const rls = await db.query<{ r: boolean }>(`select relrowsecurity as r from pg_class where oid = $1::regclass`, [`public.${t}`]);
      expect(rls.rows[0].r).toBe(true);
      await expect(asUser(db, null, `select * from public.${t}`)).rejects.toThrow(/permission denied/);
    }
    const cols = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'guest_recorded_runs'`,
    );
    const names = cols.rows.map((c) => c.column_name);
    expect(names).toEqual(expect.arrayContaining(["score", "total_ms"]));
    expect(names).not.toContain("session_hash");
    expect(names).not.toContain("ip_hash");
  });

  test("RPCs are security definer, pinned search_path, not executable by anon; purge is private", async () => {
    const fns = await db.query<{ proname: string; prosecdef: boolean; proconfig: string[] | null; anon: boolean }>(
      `select p.proname, p.prosecdef, p.proconfig, has_function_privilege('anon', p.oid, 'execute') as anon
         from pg_proc p where p.pronamespace = 'public'::regnamespace
          and p.proname in ('guest_start', 'guest_answer', 'guest_finish') order by p.proname`,
    );
    expect(fns.rows.map((f) => f.proname)).toEqual(["guest_answer", "guest_finish", "guest_start"]);
    for (const f of fns.rows) {
      expect(f.prosecdef).toBe(true);
      expect((f.proconfig ?? []).some((c) => c.startsWith("search_path="))).toBe(true);
      expect(f.anon).toBe(false);
    }
    const purge = await db.query<{ anon: boolean }>(
      `select has_function_privilege('anon', 'private.purge_guest()', 'execute') as anon`,
    );
    expect(purge.rows[0].anon).toBe(false);
  });

  test("purge deletes only rows older than 24h and is scheduled", async () => {
    const oldM = (await start(IP, "old")).match_id;
    const newM = (await start(IP, "new")).match_id;
    await db.query(`update guest_matches set started_at = now() - interval '25 hours' where id = $1`, [oldM]);
    await db.query(`update guest_rate_hits set created_at = now() - interval '25 hours' where session_hash = 'old'`);
    await db.query(`select private.purge_guest()`);
    const ids = (await db.query<{ id: string }>(`select id from guest_matches`)).rows.map((r) => r.id);
    expect(ids).toEqual([newM]);
    const hits = (await db.query<{ session_hash: string }>(`select session_hash from guest_rate_hits`)).rows.map((r) => r.session_hash);
    expect(hits).toEqual(["new"]);
    const jobs = await db.query(`select 1 from cron.job where command like '%purge_guest%'`);
    expect(jobs.rows).toHaveLength(1);
  });
});

describe("db tests", () => {
  test("tests/db/guest_match.test.ts exists and covers the RPCs and rate limit", () => {
    const file = join(__dirname, "../db/guest_match.test.ts");
    expect(existsSync(file)).toBe(true);
    const src = readFileSync(file, "utf8");
    for (const s of ["guest_start", "guest_answer", "guest_finish", "rate_limited"]) expect(src).toContain(s);
  });
});
