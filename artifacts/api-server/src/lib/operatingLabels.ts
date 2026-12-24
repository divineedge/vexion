export const OPERATING_ITEM_KEYS = [
  "coreValues",
  "coreFocus",
  "tenYearTarget",
  "fiveYearPicture",
  "threeYearPicture",
  "oneYearPlan",
  "marketingStrategy",
  "quarterPriorities",
  "issues",
  "meetings",
  "assignments",
  "yearlyCheckup",
  "quarterView",
  "meetingRating",
  "customLabels",
] as const;

export type OperatingItemKey = (typeof OPERATING_ITEM_KEYS)[number];

export const DEFAULT_OPERATING_LABELS: Record<OperatingItemKey, string> = {
  coreValues: "Core values",
  coreFocus: "Core focus",
  tenYearTarget: "10-year target",
  fiveYearPicture: "5-year picture",
  threeYearPicture: "3-year picture",
  oneYearPlan: "1-year plan",
  marketingStrategy: "Marketing strategy",
  quarterPriorities: "Quarter priorities",
  issues: "Issues",
  meetings: "Meetings",
  assignments: "Assignments",
  yearlyCheckup: "Yearly checkup",
  quarterView: "Quarter view",
  meetingRating: "Meeting rating",
  customLabels: "Custom labels",
};

const BLOCKED_LABEL = /\b(eos|entrepreneurial operating system|traction|v\/to|vision\/traction organizer|level 10|l10|rocks|ids|accountability chart|people analyzer|organizational checkup|meeting pulse|90-day world|gwc|quarterly pulsing)\b/i;

export function isOperatingItemKey(value: string): value is OperatingItemKey {
  return (OPERATING_ITEM_KEYS as readonly string[]).includes(value);
}

export function sanitizeHiddenItems(value: unknown): OperatingItemKey[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is OperatingItemKey => typeof item === "string" && isOperatingItemKey(item)))];
}

export function sanitizeCustomLabels(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const next: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isOperatingItemKey(key) || typeof raw !== "string") continue;
    const label = raw.trim().slice(0, 60);
    if (!label || BLOCKED_LABEL.test(label)) continue;
    next[key] = label;
  }
  return next;
}

export function resolvedLabels(custom: Record<string, string> | null | undefined, hidden: string[]): Record<OperatingItemKey, string> {
  const labels = { ...DEFAULT_OPERATING_LABELS };
  if (hidden.includes("customLabels")) return labels;
  for (const key of OPERATING_ITEM_KEYS) {
    const customLabel = custom?.[key]?.trim();
    if (customLabel && !BLOCKED_LABEL.test(customLabel)) labels[key] = customLabel;
  }
  return labels;
}

export function currentQuarter(now = new Date()): string {
  const quarter = Math.floor(now.getUTCMonth() / 3) + 1;
  return `${now.getUTCFullYear()}-Q${quarter}`;
}
