// Pure local-only Supabase URL guard. No imports, so vitest can load it without Playwright.
const LOCAL_HOSTS = ["127.0.0.1", "localhost"];

export function isLocalSupabaseUrl(url: string): boolean {
  if (!url) return false;
  try {
    return LOCAL_HOSTS.includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function assertLocalSupabaseUrl(url: string): string {
  if (!isLocalSupabaseUrl(url)) {
    throw new Error("e2e refuses non-local Supabase URL: only localhost or 127.0.0.1 is allowed");
  }
  return url;
}
