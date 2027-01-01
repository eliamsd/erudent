/**
 * Delete your own account. All the logic lives here, with the database, storage and auth passed in,
 * so it runs in both Deno and the tests. index.ts is the Deno adapter.
 *
 * Every step is idempotent, so a client can simply retry after a 500.
 */

/** A username fits in far less; this only keeps parsing safe. */
const MAX_BODY_BYTES = 4 * 1024;
/** Storage remove batch size. */
const BATCH = 100;

const BUCKETS = ["avatars", "banners", "media-pending"] as const;

export type DeleteAccountDeps = {
  getUserId(jwt: string): Promise<string | null>;
  getUsername(userId: string): Promise<string | null>;
  hasLiveDuel(userId: string): Promise<boolean>;
  deleteAccountData(userId: string): Promise<void>;
  listFiles(bucket: string, userId: string): Promise<string[]>;
  removeFiles(bucket: string, paths: string[]): Promise<void>;
  deleteAuthUser(userId: string): Promise<void>;
};

const ERROR_STATUS = {
  bad_request: 400,
  username_mismatch: 400,
  not_signed_in: 401,
  live_duel: 409,
  payload_too_large: 413,
  internal: 500,
} as const;
type ErrorCode = keyof typeof ERROR_STATUS;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const fail = (code: ErrorCode) => json(ERROR_STATUS[code], { error: code });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const normalize = (s: string) => s.trim().toLowerCase();

async function route(req: Request, deps: DeleteAccountDeps): Promise<Response> {
  if (req.method !== "POST") return fail("bad_request");

  const jwt = /^Bearer +(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  const userId = jwt ? await deps.getUserId(jwt) : null;
  if (!userId) return fail("not_signed_in");
  // From here on, the user id comes only from the token; ids in the body are ignored.

  if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) return fail("payload_too_large");
  const text = await req.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return fail("payload_too_large");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail("bad_request");
  }
  if (!isRecord(body) || typeof body.username !== "string") return fail("bad_request");

  // null means the profile is already gone: a retry after the data delete succeeded. The valid token
  // for an auth user that still exists is then the gate.
  const username = await deps.getUsername(userId);
  if (username !== null && normalize(username) !== normalize(body.username)) return fail("username_mismatch");

  if (await deps.hasLiveDuel(userId)) return fail("live_duel");

  try {
    // The RPC repeats the live-duel check atomically under a lock on the profile row, which closes the
    // race between the check above and the delete.
    await deps.deleteAccountData(userId);
  } catch (e) {
    if (e instanceof Error && e.message === "live_duel") return fail("live_duel");
    throw e;
  }

  const prefix = `${userId}/`;
  for (const bucket of BUCKETS) {
    const paths = (await deps.listFiles(bucket, userId)).filter((p) => p.startsWith(prefix));
    for (let i = 0; i < paths.length; i += BATCH) await deps.removeFiles(bucket, paths.slice(i, i + BATCH));
  }

  await deps.deleteAuthUser(userId);
  return json(200, { deleted: true });
}

export async function handleDeleteAccount(req: Request, deps: DeleteAccountDeps): Promise<Response> {
  try {
    return await route(req, deps);
  } catch {
    return fail("internal");
  }
}
