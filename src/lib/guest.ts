import { createHash, createHmac, randomUUID } from "node:crypto";

/**
 * Guest matches (/try): a signed-out visitor plays one short round.
 *
 * The server needs GUEST_IP_SALT (a long random secret) in its environment. The visitor's IP is
 * only ever sent to the database as an HMAC keyed with it, and the guest-session cookie only as a
 * SHA-256 hash, so neither raw value leaves the server.
 */

export type GuestQuestion = { idx: number; prompt: string; choices: unknown };
export type GuestStart = { matchId: string; questions: GuestQuestion[] };
export type GuestAnswer = { status: string; correct?: boolean; answer?: string };
export type GuestResult = { score: number; totalMs: number; comparedTo: number; beatPct: number | null };
export type GuestActionResult<T> = { ok: true; data: T } | { ok: false; message: string };

export const GUEST_COOKIE = "erudent_guest";

/** httpOnly, Secure, SameSite=Lax, gone after a day. Same shape as INVITE_COOKIE_OPTIONS. */
export const GUEST_COOKIE_OPTIONS = { httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 60 * 60 * 24 } as const;

export const GUEST_RATE_LIMITED_MESSAGE = "You've played a lot of guest rounds. Try again in an hour, or sign in to keep playing.";
export const GUEST_GENERIC_MESSAGE = "Something went wrong. Please try again.";
export const GUEST_UNAVAILABLE_MESSAGE = "Guest play isn't available right now.";

/** HMAC-SHA256 hex of the IP, keyed with GUEST_IP_SALT (read at call time). */
export function hashIp(ip: string, salt = process.env.GUEST_IP_SALT): string {
  if (!salt) throw new Error("GUEST_IP_SALT is not set");
  return createHmac("sha256", salt).update(ip).digest("hex");
}

/** SHA-256 hex of the guest-session token. */
export function hashSession(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** First entry of x-forwarded-for, else x-real-ip, else "unknown". */
export function getClientIp(h: Headers): string {
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  const real = h.get("x-real-ip")?.trim();
  return real || "unknown";
}

/** A plain random UUID. The RPCs' session_hash check is the only ownership check. */
export function newSessionToken(): string {
  return randomUUID();
}

/** Never echoes the raw error text. */
export function mapGuestError(message: string): string {
  return message.includes("rate_limited") ? GUEST_RATE_LIMITED_MESSAGE : GUEST_GENERIC_MESSAGE;
}

type RawQuestion = { idx: number; prompt: string; choices: unknown };
type RawStart = { match_id: string; questions?: RawQuestion[] | null };

/** Copies only idx, prompt and choices, so answers can never reach the client. */
export function toGuestStart(raw: unknown): GuestStart {
  const r = raw as RawStart;
  return {
    matchId: String(r.match_id),
    questions: (r.questions ?? []).map((q) => ({ idx: q.idx, prompt: q.prompt, choices: q.choices })),
  };
}

type RawResult = { score: number; total_ms: number; compared_to: number; beat_pct: number | null };

export function toGuestResult(raw: unknown): GuestResult {
  const r = raw as RawResult;
  return { score: r.score, totalMs: r.total_ms, comparedTo: r.compared_to, beatPct: r.beat_pct ?? null };
}
