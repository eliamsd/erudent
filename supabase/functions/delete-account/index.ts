/**
 * Deno adapter for the delete-account Edge Function. The logic and its tests are in handler.ts; this file
 * only connects it to Supabase. tsc and eslint skip it, because it needs Deno's globals.
 *
 * It calls delete_account_data(p_uid uuid) from supabase/migrations/20261230160000_account_deletion.sql with
 * service_role (the only role granted). It is idempotent and raises 'live_duel' when the user is in one.
 *
 * A live duel is a non-ghost match_players row in a match with status active, the same rule as the RPC.
 *
 * Deploy: supabase functions deploy delete-account
 */

import { createClient } from "@supabase/supabase-js";
import { handleDeleteAccount, type DeleteAccountDeps } from "./handler.ts";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};

// The buckets handler.ts walks: "avatars", "banners", "media-pending". Files live under <uid>/<name>.
const PAGE = 100;

function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function createDeps(): DeleteAccountDeps {
  const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return {
    async getUserId(jwt) {
      const { data } = await sb.auth.getUser(jwt);
      return data.user?.id ?? null;
    },
    async getUsername(userId) {
      const { data, error } = await sb.from("profiles").select("username").eq("id", userId).maybeSingle();
      if (error) throw new Error(error.message);
      return data?.username ?? null;
    },
    async hasLiveDuel(userId) {
      const { data, error } = await sb
        .from("match_players")
        .select("match_id, matches!inner(status)")
        .eq("user_id", userId)
        .eq("is_ghost", false)
        .eq("matches.status", "active")
        .limit(1);
      if (error) throw new Error(error.message);
      return (data ?? []).length > 0;
    },
    async deleteAccountData(userId) {
      const { error } = await sb.rpc("delete_account_data", { p_uid: userId });
      if (error) throw new Error(error.message);
    },
    async listFiles(bucket, userId) {
      const paths: string[] = [];
      for (let offset = 0; ; offset += PAGE) {
        const { data, error } = await sb.storage.from(bucket).list(userId, { limit: PAGE, offset });
        if (error) throw new Error(error.message);
        if (!data) break;
        for (const f of data) if (f.id) paths.push(`${userId}/${f.name}`);
        if (data.length < PAGE) break;
      }
      return paths;
    },
    async removeFiles(bucket, paths) {
      const { error } = await sb.storage.from(bucket).remove(paths);
      if (error) throw new Error(error.message);
    },
    async deleteAuthUser(userId) {
      const { error } = await sb.auth.admin.deleteUser(userId);
      if (!error) return;
      const status = (error as { status?: number }).status;
      if (status === 404 || /user not found/i.test(error.message)) return;
      throw new Error(error.message);
    },
  };
}

// Made on the first request, so a missing variable is a 500 and not a crash at boot.
let deps: DeleteAccountDeps | undefined;

async function respond(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  try {
    deps ??= createDeps();
    return await handleDeleteAccount(req, deps);
  } catch {
    return Response.json({ error: "internal" }, { status: 500 });
  }
}

Deno.serve(async (req) => {
  const res = await respond(req);
  for (const [name, value] of Object.entries(CORS)) res.headers.set(name, value);
  return res;
});
