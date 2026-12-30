"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import {
  GUEST_COOKIE,
  GUEST_COOKIE_OPTIONS,
  GUEST_GENERIC_MESSAGE,
  GUEST_UNAVAILABLE_MESSAGE,
  getClientIp,
  hashIp,
  hashSession,
  mapGuestError,
  newSessionToken,
  toGuestResult,
  toGuestStart,
  type GuestActionResult,
  type GuestAnswer,
  type GuestResult,
  type GuestStart,
} from "@/lib/guest";

export async function start(): Promise<GuestActionResult<GuestStart>> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (user) redirect("/play");

  const svc = createServiceClient();
  if (!svc) return { ok: false, message: GUEST_UNAVAILABLE_MESSAGE };

  const p_ip_hash = hashIp(getClientIp(await headers()));
  const store = await cookies();
  let token = store.get(GUEST_COOKIE)?.value;
  if (!token) {
    token = newSessionToken();
    store.set(GUEST_COOKIE, token, GUEST_COOKIE_OPTIONS);
  }

  const { data, error } = await svc.rpc("guest_start", { p_ip_hash, p_session_hash: hashSession(token) });
  if (error) return { ok: false, message: mapGuestError(error.message) };
  return { ok: true, data: toGuestStart(data) };
}

export async function answer(matchId: string, idx: number, answer: string): Promise<GuestActionResult<GuestAnswer>> {
  const token = (await cookies()).get(GUEST_COOKIE)?.value;
  if (!token) return { ok: false, message: GUEST_GENERIC_MESSAGE };
  const svc = createServiceClient();
  if (!svc) return { ok: false, message: GUEST_UNAVAILABLE_MESSAGE };
  const { data, error } = await svc.rpc("guest_answer", {
    p_match: matchId,
    p_session_hash: hashSession(token),
    p_idx: idx,
    p_answer: answer,
  });
  if (error) return { ok: false, message: mapGuestError(error.message) };
  const r = data as GuestAnswer;
  const out: GuestAnswer = { status: r.status };
  if (r.correct !== undefined) out.correct = r.correct;
  if (r.answer !== undefined) out.answer = r.answer;
  return { ok: true, data: out };
}

export async function finish(matchId: string): Promise<GuestActionResult<GuestResult>> {
  const token = (await cookies()).get(GUEST_COOKIE)?.value;
  if (!token) return { ok: false, message: GUEST_GENERIC_MESSAGE };
  const svc = createServiceClient();
  if (!svc) return { ok: false, message: GUEST_UNAVAILABLE_MESSAGE };
  const { data, error } = await svc.rpc("guest_finish", { p_match: matchId, p_session_hash: hashSession(token) });
  if (error) return { ok: false, message: mapGuestError(error.message) };
  return { ok: true, data: toGuestResult(data) };
}
