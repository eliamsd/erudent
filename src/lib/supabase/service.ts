import "server-only";

import { createClient } from "@supabase/supabase-js";

const MISSING_KEY_MESSAGE = "[service] SUPABASE_SERVICE_ROLE_KEY is not set; guest play disabled";

/**
 * Service-role Supabase client.
 *
 * ONLY for the guest_start / guest_answer / guest_finish calls in the /try server actions
 * (src/app/try/actions.ts). No other feature may use it: it bypasses RLS.
 *
 * Reads the env on every call (so `next build` works without the key) and builds a fresh
 * client each time. Returns null when the URL or key is missing; never falls back to the anon key.
 */
export function createServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) {
    console.error(MISSING_KEY_MESSAGE);
    return null;
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
