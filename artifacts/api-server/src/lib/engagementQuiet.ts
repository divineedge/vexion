/** Days or years with no update before a lead or customer moves down one stage. */
export type QuietUnit = "days" | "years";
export type QuietSetting = { amount: number; unit: QuietUnit };

const MAX_QUIET_AMOUNT = 10000;

export function parseQuietSetting(amount: unknown, unit: unknown): QuietSetting | null {
  if (amount == null || amount === "") return null;
  const value = typeof amount === "number" ? amount : typeof amount === "string" ? Number(amount) : NaN;
  if (!Number.isInteger(value) || value < 1 || value > MAX_QUIET_AMOUNT) return null;
  if (unit !== "days" && unit !== "years") return null;
  return { amount: value, unit };
}

/** Settings write. `invalid` rejects the request. An omitted field is left unchanged. */
export function readQuietSettingUpdate(body: {
  engagementQuietAmount?: unknown;
  engagementQuietUnit?: unknown;
}): { invalid: string } | { amount?: number | null; unit?: QuietUnit } {
  const update: { amount?: number | null; unit?: QuietUnit } = {};
  if (body.engagementQuietAmount !== undefined) {
    if (body.engagementQuietAmount === null) update.amount = null;
    else if (!parseQuietSetting(body.engagementQuietAmount, "days")) {
      return { invalid: "Choose a whole number of days or years from 1 to 10000" };
    } else {
      update.amount = parseQuietSetting(body.engagementQuietAmount, "days")!.amount;
    }
  }
  if (body.engagementQuietUnit !== undefined) {
    if (body.engagementQuietUnit !== "days" && body.engagementQuietUnit !== "years") {
      return { invalid: "Choose days or years" };
    }
    update.unit = body.engagementQuietUnit;
  }
  return update;
}

/** The instant a person must have been updated after to stay in their stage. */
export function quietCutoff(now: Date, setting: QuietSetting): Date {
  const cutoff = new Date(now.getTime());
  if (setting.unit === "years") cutoff.setUTCFullYear(cutoff.getUTCFullYear() - setting.amount);
  else cutoff.setUTCDate(cutoff.getUTCDate() - setting.amount);
  return cutoff;
}

/** Active becomes warm. Warm becomes cold. Cold stays cold. */
export function nextQuietStage(engagement: string): "warm" | "cold" | null {
  if (engagement === "active") return "warm";
  if (engagement === "warm") return "cold";
  return null;
}

export type QuietPerson = {
  id: number;
  recordKind: string;
  engagement: string;
  updatedAt: Date;
  archivedAt?: Date | null;
  mergedIntoCustomerId?: number | null;
};

/**
 * One stage down for leads and customers whose last update is outside the window.
 * Archived and merged people stay put. A null or invalid setting moves nobody.
 * The returned copy sets updatedAt to now so a later pass does not move them again.
 */
export function applyQuietMoves(people: QuietPerson[], now: Date, amount: unknown, unit: unknown): QuietPerson[] {
  const setting = parseQuietSetting(amount, unit);
  if (!setting) return people.map(person => ({ ...person }));
  const cutoff = quietCutoff(now, setting).getTime();
  return people.map(person => {
    if (person.archivedAt || person.mergedIntoCustomerId != null) return { ...person };
    const next = nextQuietStage(person.engagement);
    if (!next || person.updatedAt.getTime() > cutoff) return { ...person };
    return { ...person, engagement: next, updatedAt: now };
  });
}
