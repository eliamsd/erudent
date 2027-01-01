import { useSyncExternalStore } from "react";

/**
 * Device-level preferences (theme, sound), kept in localStorage.
 * They belong to this browser, not the account, so they need no database change.
 * Used by the Settings page; the root layout reads THEME_KEY before first paint.
 */

export const THEME_KEY = "erudent-theme";
export const SOUND_KEY = "erudent-sound";

/** The six themes in tokens.css. Black is the default; Paper is the light one. */
export type ThemeId = "black" | "slate" | "moss" | "clay" | "plum" | "paper";

/** "system" follows the device (Black unless the device asks for light, then Paper). */
export type ThemeChoice = "system" | ThemeId;

/** Swatch colors equal each theme's --bg, --surface and --accent in src/app/tokens.css. */
export const THEMES: readonly { id: ThemeId; label: string; swatch: { bg: string; surface: string; accent: string } }[] = [
  { id: "black", label: "Black", swatch: { bg: "#0b0b0d", surface: "#0f0f12", accent: "#d42b20" } },
  { id: "slate", label: "Slate", swatch: { bg: "#0e1116", surface: "#131820", accent: "#3b6fd8" } },
  { id: "moss", label: "Moss", swatch: { bg: "#0c100d", surface: "#111611", accent: "#3f7d4e" } },
  { id: "clay", label: "Clay", swatch: { bg: "#120e0c", surface: "#181210", accent: "#b8532e" } },
  { id: "plum", label: "Plum", swatch: { bg: "#100c12", surface: "#161019", accent: "#8a4fbf" } },
  { id: "paper", label: "Paper", swatch: { bg: "#f4f1ea", surface: "#ebe7dd", accent: "#d42b20" } },
];

/**
 * Turns a stored value into a theme choice. Legacy "dark"/"light" map to Black/Paper.
 * Anything else (wrong case, padding, prototype keys, non-strings) gives null.
 */
export function normalizeTheme(raw: unknown): ThemeChoice | null {
  switch (raw) {
    case "dark":
      return "black";
    case "light":
      return "paper";
    case "system":
    case "black":
    case "slate":
    case "moss":
    case "clay":
    case "plum":
    case "paper":
      return raw;
    default:
      return null;
  }
}

// ── Tiny store, so components re-render when a preference changes ──
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  window.addEventListener("storage", onChange); // another tab changed it
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage blocked (some private windows)
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the choice still applies until the page reloads.
  }
  emit();
}

// ── Theme ──

/** Puts the choice on <html data-theme>, which tokens.css switches on. */
export function applyTheme(choice: ThemeChoice) {
  const id: ThemeId =
    choice !== "system" ? choice : matchMedia("(prefers-color-scheme: light)").matches ? "paper" : "black";
  document.documentElement.dataset.theme = id;
}

export function setTheme(choice: ThemeChoice) {
  write(THEME_KEY, choice === "system" ? null : choice);
  applyTheme(choice);
}

export function useTheme(): ThemeChoice {
  const saved = useSyncExternalStore(subscribe, () => read(THEME_KEY), () => null);
  return normalizeTheme(saved) ?? "system";
}

// ── Sound ──
// Nothing plays yet. When sounds are added, check isSoundOn() before playing one.

export const isSoundOn = () => read(SOUND_KEY) !== "off";

export function setSoundOn(on: boolean) {
  write(SOUND_KEY, on ? null : "off");
}

export function useSoundOn(): boolean {
  return useSyncExternalStore(subscribe, isSoundOn, () => true);
}
