import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const status = JSON.parse(
  execFileSync(process.execPath, ["node_modules/supabase/dist/supabase.js", "status", "-o", "json"], {
    encoding: "utf8",
  }),
);
const url = status.API_URL;
if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("Local Supabase only.");
const anon = status.ANON_KEY;
const service = status.SERVICE_ROLE_KEY;
if (!anon || !service) throw new Error("Local status must include anon and service-role keys.");
const existing = existsSync(".env.local") ? readFileSync(".env.local", "utf8") : "";
const oldUrl = existing.match(/^NEXT_PUBLIC_SUPABASE_URL=(.*)$/m)?.[1]?.trim();
if (oldUrl && !["127.0.0.1", "localhost"].includes(new URL(oldUrl).hostname))
  throw new Error("Refusing to replace a hosted environment.");
const password = existing.match(/^LOCAL_TEST_PASSWORD=(.*)$/m)?.[1]?.trim() || randomBytes(24).toString("hex");
const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
const check = (result) => {
  if (result.error) throw result.error;
  return result.data;
};
const users = check(await admin.auth.admin.listUsers({ perPage: 1000 })).users;
const ids = {};
for (const username of ["alice", "bob", "ghost"]) {
  const email = username + "@erudent.test";
  let user = users.find((u) => u.email === email);
  if (!user) user = check(await admin.auth.admin.createUser({ email, password, email_confirm: true })).user;
  else check(await admin.auth.admin.updateUserById(user.id, { password, email_confirm: true }));
  ids[username] = user.id;
  const profile = check(await admin.from("profiles").select("id").eq("id", user.id).maybeSingle());
  if (!profile) check(await admin.from("profiles").insert({ id: user.id, username, elo: 900 }));
  const code_hash = createHash("sha256")
    .update("erudent-local-test:" + user.id)
    .digest("hex");
  check(
    await admin
      .from("access_codes")
      .upsert(
        {
          code_hash,
          note: "Local development test account",
          redeemed_by: user.id,
          redeemed_at: new Date().toISOString(),
        },
        { onConflict: "code_hash" },
      ),
  );
}
const questions = [];
for (const pool of ["ranked", "practice"])
  for (let tier = 1; tier <= 6; tier++)
    for (let i = 1; i <= 12; i++) {
      const a = tier * 10 + i,
        b = i + 2;
      questions.push({
        notion_id: "local-report:" + pool + ":" + tier + ":" + i,
        tier,
        pool,
        topic: "Arithmetic",
        prompt: "Calculate " + a + " + " + b + ".",
        answer: String(a + b),
        solution: a + " + " + b + " = " + (a + b) + ".",
        active: true,
      });
    }
check(await admin.from("questions").upsert(questions, { onConflict: "notion_id" }));
const ghostNotionIds = [10, 11, 12].map((i) => "local-report:ranked:3:" + i);
const ghostQuestions = check(
  await admin.from("questions").select("id, notion_id, answer").in("notion_id", ghostNotionIds),
);
if (ghostQuestions.length < 3) throw new Error("Missing tier-3 ranked questions for the ghost run.");
const ghostQuestion = (i) => ghostQuestions.find((q) => q.notion_id === ghostNotionIds[i]);
const hash = createHash("sha256").update("erudent-local-ghost-run").digest("hex");
const matchId = [
  hash.slice(0, 8),
  hash.slice(8, 12),
  "4" + hash.slice(13, 16),
  "8" + hash.slice(17, 20),
  hash.slice(20, 32),
].join("-");
const startedMs = Date.now() - 10 * 60 * 1000;
const started_at = new Date(startedMs).toISOString();
const ends_at = new Date(startedMs + 5 * 60 * 1000).toISOString();
const finished_at = new Date(startedMs + 3 * 60 * 1000).toISOString();
check(
  await admin
    .from("matches")
    .upsert(
      { id: matchId, mode: "ranked", status: "finished", avg_elo: 900, started_at, ends_at, finished_at },
      { onConflict: "id" },
    ),
);
// Both rows carry the same keys: postgrest-js sends the union of keys and NULLs missing ones.
check(
  await admin.from("match_players").upsert(
    [
      {
        match_id: matchId,
        user_id: ids.ghost,
        elo_before: 900,
        elo_after: 900,
        score: 6,
        tiebreak_ms: 95000,
        result: "win",
        is_ghost: false,
      },
      {
        match_id: matchId,
        user_id: ids.bob,
        elo_before: 900,
        elo_after: 900,
        score: 0,
        tiebreak_ms: 0,
        result: "loss",
        is_ghost: false,
      },
    ],
    { onConflict: "match_id,user_id" },
  ),
);
const slots = ["A", "B", "C"];
check(
  await admin
    .from("match_questions")
    .upsert(
      slots.map((slot, i) => ({ match_id: matchId, slot, question_id: ghostQuestion(i).id, points: i + 1 })),
      { onConflict: "match_id,slot" },
    ),
);
const solveMs = [25000, 55000, 95000];
check(
  await admin.from("submissions").upsert(
    slots.map((slot, i) => ({
      match_id: matchId,
      user_id: ids.ghost,
      slot,
      answer: ghostQuestion(i).answer,
      correct: true,
      ms_from_start: solveMs[i],
    })),
    { onConflict: "match_id,user_id,slot" },
  ),
);
let env = existing;
for (const [key, value] of Object.entries({
  NEXT_PUBLIC_SUPABASE_URL: url,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: anon,
  LOCAL_TEST_PASSWORD: password,
})) {
  const re = new RegExp("^" + key + "=.*$", "m");
  env = re.test(env) ? env.replace(re, key + "=" + value) : env + "\n" + key + "=" + value;
}
writeFileSync(".env.local", env.trim() + "\n");
console.log("Created local Alice, Bob and a ~900 Elo ghost run, seeded 144 questions, and configured .env.local.");
console.log("Start npm run dev, then open http://127.0.0.1:3000/dev-login");
