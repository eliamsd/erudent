import { isMedicineEnabled } from "@/lib/medicine";

export type SubjectStatus = "live" | "soon";
export type Subject = { id: "math" | "code" | "medicine" | "physics"; name: string; status: SubjectStatus };

/** Read literally so Next can inline it in client bundles; same parsing as the medicine flag. */
export function isCodeEnabled(): boolean {
  const value = (process.env.NEXT_PUBLIC_FEATURE_CODE ?? "").trim().toLowerCase();
  return value === "true" || value === "1";
}

export function getSubjects(): Subject[] {
  return [
    { id: "math", name: "Math", status: "live" },
    { id: "code", name: "Code", status: isCodeEnabled() ? "live" : "soon" },
    { id: "medicine", name: "Medicine", status: isMedicineEnabled() ? "live" : "soon" },
    { id: "physics", name: "Physics", status: "soon" },
  ];
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const names = (status: SubjectStatus) =>
  getSubjects()
    .filter((s) => s.status === status)
    .map((s) => s.name.toLowerCase());

export function siteTitle(): string {
  return `Erudent — ranked ${joinList(names("live"))} duels`;
}

export function siteDescription(): string {
  return `Timed 1v1 ${joinList(names("live"))} duels on competition problems. One global rank.`;
}

export function footerLine(): string {
  const live = names("live");
  const soon = names("soon");
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  if (soon.length === 0) return `${cap(joinList(live))} live.`;
  if (live.length === 1) return `${cap(live[0])} first. ${cap(joinList(soon))} next.`;
  return `${cap(joinList(live))} live. ${cap(joinList(soon))} next.`;
}
