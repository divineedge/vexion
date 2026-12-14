/**
 * Customer tenure for the office reports page.
 *
 * Recurring means a service plan, a repeating job, or an invoice for one of those.
 * One-time means a single job that is not on a repeating plan, and invoices for that job.
 * Stay, turn, cost, and customer acquisition cost are computed twice and never added together.
 *
 * Stay is how long customers who are still using that service type have been using it.
 * Turn is how long customers who stopped that service type during the period had kept using it.
 * Cost is what completed jobs of that type cost the business in the period.
 * Acquisition cost uses campaign budgets and acquisition rewards tied to the service type
 * the customer started first. Spend that cannot be tied to one type is left out of both.
 */

export type ServiceKind = "recurring" | "one_time";
export type TenureGrain = "month" | "year";

export interface TenureJob {
  id: number;
  customerId: number;
  customerName: string;
  title: string;
  kind: ServiceKind;
  status: string;
  completedOn: string | null;
  scheduledOn: string | null;
  cost: number;
}

export interface TenurePlan {
  id: number;
  customerId: number;
  customerName: string;
  startOn: string;
  /** Set only when the plan is cancelled. The date is the day it was cancelled. */
  cancelledOn: string | null;
}

export interface TenureInvoice {
  id: number;
  customerId: number;
  customerName: string;
  kind: ServiceKind;
  on: string;
}

export interface TenureReward {
  customerId: number;
  customerName: string;
  amount: number;
  earnedOn: string;
}

export interface TenureCampaign {
  id: number;
  budget: number;
  customers: { customerId: number; customerName: string }[];
}

export interface TenureInput {
  today: string;
  grain: TenureGrain;
  /** YYYY-MM, YYYY, or null for the current period. */
  period: string | null;
  jobs: TenureJob[];
  plans: TenurePlan[];
  invoices: TenureInvoice[];
  rewards: TenureReward[];
  campaigns: TenureCampaign[];
}

export interface TenurePersonRow {
  customerId: number;
  name: string;
  days: number;
  since: string;
  through?: string;
  stopped?: string;
}

export interface TenureCostRow {
  jobId: number;
  customerId: number;
  name: string;
  title: string;
  amount: number;
}

export interface TenureCacRow {
  customerId: number;
  name: string;
  spend: number;
  note: string;
}

export interface TenureSide {
  stay: { days: number | null; customers: number; rows: TenurePersonRow[] };
  turn: { days: number | null; customers: number; rows: TenurePersonRow[] };
  cost: { amount: number; jobs: number; rows: TenureCostRow[] };
  cac: { amount: number | null; spend: number; customers: number; rows: TenureCacRow[] };
}

export interface TenurePeriod {
  id: string;
  label: string;
  start: string;
  end: string;
  through: string;
}

export const TENURE_FORMULAS = {
  stay: "Average days from a customer's first use of this service type through the end of the period, for customers still using it. Recurring and one-time are averaged separately.",
  turn: "Average days from a customer's first use of this service type until they stopped during the period. Recurring stops when every service plan is cancelled and no later repeating work is booked. One-time stops on the last single job when no later single job is booked. The two averages are separate.",
  cost: "Labor, material purchase cost, fuel, other job costs, and pass-through internal cost on completed jobs in the period. Recurring jobs and one-time jobs are totaled separately.",
  cac: "Campaign budget shares and acquisition rewards tied to the service type a customer started first, divided by new customers of that type. Spend that is not tied to one type is left out of both figures.",
} as const;

export const UNASSIGNED_ACQUISITION_NOTE =
  "Some acquisition spend is not tied to a recurring or one-time customer, so it is left out of both customer acquisition costs.";

export interface TenureReport {
  grain: TenureGrain;
  period: TenurePeriod;
  periods: { id: string; label: string }[];
  recurring: TenureSide;
  oneTime: TenureSide;
  formulas: typeof TENURE_FORMULAS;
  excludedAcquisitionNote: string | null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ROW_CAP = 40;

export function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function jobBusinessCost(input: {
  clockLabor: number | null;
  revenue: number;
  partsSell: number;
  customSell: number;
  p4pPct: number;
  partsCost: number;
  customCost: number;
  fuelCost: number;
  otherCost: number;
}): number {
  const nonNegative = (value: number) => Math.max(0, Number.isFinite(value) ? value : 0);
  const clock = input.clockLabor != null && Number.isFinite(input.clockLabor) ? nonNegative(input.clockLabor) : null;
  const labor = clock != null
    ? clock
    : nonNegative(nonNegative(input.revenue) - nonNegative(input.partsSell) - nonNegative(input.customSell)) * nonNegative(input.p4pPct) / 100;
  return money(labor + nonNegative(input.partsCost) + nonNegative(input.customCost) + nonNegative(input.fuelCost) + nonNegative(input.otherCost));
}

export function tenantToday(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function isDate(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function monthEnd(year: number, month: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
}

function inclusiveDays(start: string, end: string): number {
  if (end < start) return 0;
  const span = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);
  return span + 1;
}

function shiftMonth(id: string, delta: number): string {
  const [year, month] = id.split("-").map(Number);
  const index = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(index / 12);
  const nextMonth = index % 12;
  return `${nextYear}-${String(nextMonth + 1).padStart(2, "0")}`;
}

function monthLabel(id: string): string {
  const [year, month] = id.split("-").map(Number);
  return `${MONTHS[month - 1]} ${year}`;
}

interface ResolvedPeriod {
  id: string;
  label: string;
  start: string;
  end: string;
}

export function resolveTenurePeriod(today: string, grain: TenureGrain, anchor: string | null): { ok: true; period: ResolvedPeriod } | { ok: false; error: string } {
  if (!isDate(today)) return { ok: false, error: "Company date is invalid." };
  const current = grain === "year" ? today.slice(0, 4) : today.slice(0, 7);
  const id = anchor == null || anchor === "" ? current : anchor;
  if (grain === "month") {
    if (!/^\d{4}-\d{2}$/.test(id)) return { ok: false, error: "Choose a month as YYYY-MM." };
    const [year, month] = id.split("-").map(Number);
    if (month < 1 || month > 12 || year < 1990 || year > 2100) return { ok: false, error: "Choose a real calendar month." };
    const start = `${id}-01`;
    if (start > today) return { ok: false, error: "That period is in the future." };
    return { ok: true, period: { id, label: monthLabel(id), start, end: monthEnd(year, month) } };
  }
  if (!/^\d{4}$/.test(id)) return { ok: false, error: "Choose a year as YYYY." };
  const year = Number(id);
  if (year < 1990 || year > 2100) return { ok: false, error: "Choose a real calendar year." };
  const start = `${id}-01-01`;
  if (start > today) return { ok: false, error: "That period is in the future." };
  return { ok: true, period: { id, label: id, start, end: `${id}-12-31` } };
}

interface CustomerBucket {
  id: number;
  name: string;
  recurringFinished: string[];
  recurringOpen: string[];
  oneTimeFinished: string[];
  oneTimeOpen: string[];
  plans: { start: string; cancelled: string | null }[];
}

function emptyBucket(id: number, name: string): CustomerBucket {
  return { id, name: name.trim() || `Customer ${id}`, recurringFinished: [], recurringOpen: [], oneTimeFinished: [], oneTimeOpen: [], plans: [] };
}

function rememberName(bucket: CustomerBucket, name: string) {
  const trimmed = name.trim();
  if (trimmed && bucket.name.startsWith("Customer ")) bucket.name = trimmed;
}

function average(days: number[]): number | null {
  if (days.length === 0) return null;
  return Math.round(days.reduce((sum, value) => sum + value, 0) / days.length);
}

function earliest(dates: string[]): string | null {
  return dates.length ? dates.reduce((min, date) => date < min ? date : min) : null;
}

function latest(dates: string[]): string | null {
  return dates.length ? dates.reduce((max, date) => date > max ? date : max) : null;
}

function inSpan(date: string, start: string, end: string): boolean {
  return date >= start && date <= end;
}

interface SideDraft {
  stay: TenurePersonRow[];
  turn: TenurePersonRow[];
  cost: TenureCostRow[];
  cacSpend: { customerId: number; name: string; spend: number; note: string }[];
  newCustomers: Set<number>;
}

function blankSide(): SideDraft {
  return { stay: [], turn: [], cost: [], cacSpend: [], newCustomers: new Set() };
}

function finishSide(draft: SideDraft): TenureSide {
  const stayRows = [...draft.stay].sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));
  const turnRows = [...draft.turn].sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));
  const costRows = [...draft.cost].sort((a, b) => b.amount - a.amount || a.title.localeCompare(b.title));
  const cacRows = [...draft.cacSpend].sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name));
  const spend = money(cacRows.reduce((sum, row) => sum + row.spend, 0));
  const newCount = draft.newCustomers.size;
  return {
    stay: { days: average(stayRows.map(row => row.days)), customers: stayRows.length, rows: stayRows.slice(0, ROW_CAP) },
    turn: { days: average(turnRows.map(row => row.days)), customers: turnRows.length, rows: turnRows.slice(0, ROW_CAP) },
    cost: { amount: money(costRows.reduce((sum, row) => sum + row.amount, 0)), jobs: costRows.length, rows: costRows.slice(0, ROW_CAP) },
    cac: {
      amount: newCount > 0 ? money(spend / newCount) : null,
      spend,
      customers: newCount,
      rows: cacRows.slice(0, ROW_CAP).map(row => ({ customerId: row.customerId, name: row.name, spend: money(row.spend), note: row.note })),
    },
  };
}

function periodChoices(today: string, grain: TenureGrain, earliest: string | null, selected: ResolvedPeriod): { id: string; label: string }[] {
  const choices: { id: string; label: string }[] = [];
  if (grain === "month") {
    const current = today.slice(0, 7);
    const floor = shiftMonth(current, -35);
    let start = earliest ? earliest.slice(0, 7) : shiftMonth(current, -1);
    if (start < floor) start = floor;
    if (start > current) start = shiftMonth(current, -1);
    for (let cursor = current, guard = 0; cursor >= start && guard < 36; cursor = shiftMonth(cursor, -1), guard += 1) {
      choices.push({ id: cursor, label: monthLabel(cursor) });
    }
  } else {
    const current = Number(today.slice(0, 4));
    const earliestYear = earliest ? Number(earliest.slice(0, 4)) : current - 1;
    const start = Math.max(current - 14, Math.min(earliestYear, current));
    for (let year = current; year >= start; year -= 1) choices.push({ id: String(year), label: String(year) });
  }
  const previous = grain === "month" ? shiftMonth(today.slice(0, 7), -1) : String(Number(today.slice(0, 4)) - 1);
  if (!choices.some(choice => choice.id === previous)) {
    choices.push({ id: previous, label: grain === "month" ? monthLabel(previous) : previous });
  }
  if (!choices.some(choice => choice.id === selected.id)) choices.push({ id: selected.id, label: selected.label });
  return choices.sort((a, b) => b.id.localeCompare(a.id));
}

export function buildTenureReport(input: TenureInput): { ok: true; report: TenureReport } | { ok: false; error: string } {
  const resolved = resolveTenurePeriod(input.today, input.grain, input.period);
  if (!resolved.ok) return resolved;
  const period = resolved.period;
  const through = period.end < input.today ? period.end : input.today;
  const customers = new Map<number, CustomerBucket>();
  const bucket = (id: number, name: string) => {
    const existing = customers.get(id);
    if (existing) {
      rememberName(existing, name);
      return existing;
    }
    const created = emptyBucket(id, name);
    customers.set(id, created);
    return created;
  };

  const seenJobs = new Set<number>();
  const costs: (TenureCostRow & { kind: ServiceKind })[] = [];
  for (const job of input.jobs) {
    if (!Number.isInteger(job.id) || !Number.isInteger(job.customerId) || seenJobs.has(job.id)) continue;
    if (job.kind !== "recurring" && job.kind !== "one_time") continue;
    seenJobs.add(job.id);
    const customer = bucket(job.customerId, job.customerName);
    const status = job.status.toLowerCase();
    if (status === "cancelled" || status === "skipped") continue;
    const completedOn = status === "completed" ? (isDate(job.completedOn) ? job.completedOn : isDate(job.scheduledOn) ? job.scheduledOn : null) : null;
    const scheduledOn = isDate(job.scheduledOn) ? job.scheduledOn : null;
    if (job.kind === "recurring") {
      if (completedOn) customer.recurringFinished.push(completedOn);
      else if (scheduledOn) customer.recurringOpen.push(scheduledOn);
    } else if (completedOn) customer.oneTimeFinished.push(completedOn);
    else if (scheduledOn) customer.oneTimeOpen.push(scheduledOn);
    if (completedOn && inSpan(completedOn, period.start, through)) {
      costs.push({
        jobId: job.id,
        customerId: customer.id,
        name: customer.name,
        title: job.title.trim() || `Job ${job.id}`,
        amount: money(Number.isFinite(job.cost) ? Math.max(0, job.cost) : 0),
        kind: job.kind,
      });
    }
  }

  for (const plan of input.plans) {
    if (!Number.isInteger(plan.customerId) || !isDate(plan.startOn)) continue;
    if (plan.cancelledOn != null && !isDate(plan.cancelledOn)) continue;
    if (plan.cancelledOn != null && plan.cancelledOn < plan.startOn) continue;
    bucket(plan.customerId, plan.customerName).plans.push({ start: plan.startOn, cancelled: plan.cancelledOn });
  }

  for (const invoice of input.invoices) {
    if (!Number.isInteger(invoice.customerId) || !isDate(invoice.on)) continue;
    if (invoice.kind !== "recurring" && invoice.kind !== "one_time") continue;
    const customer = bucket(invoice.customerId, invoice.customerName);
    if (invoice.kind === "recurring") customer.recurringFinished.push(invoice.on);
    else customer.oneTimeFinished.push(invoice.on);
  }

  for (const reward of input.rewards) {
    if (Number.isInteger(reward.customerId)) bucket(reward.customerId, reward.customerName);
  }
  for (const campaign of input.campaigns) {
    for (const customer of campaign.customers) {
      if (Number.isInteger(customer.customerId)) bucket(customer.customerId, customer.customerName);
    }
  }

  const recurring = blankSide();
  const oneTime = blankSide();
  const withoutKind = ({ kind: _kind, ...row }: TenureCostRow & { kind: ServiceKind }) => row;
  recurring.cost = costs.filter(row => row.kind === "recurring").map(withoutKind);
  oneTime.cost = costs.filter(row => row.kind === "one_time").map(withoutKind);

  const acquisition = new Map<number, { kind: ServiceKind; first: string }>();
  const firstByCustomer = new Map<number, { recurring: string | null; oneTime: string | null }>();
  let earliestDate: string | null = null;
  const watch = (date: string | null) => {
    if (date && (earliestDate == null || date < earliestDate)) earliestDate = date;
  };

  for (const customer of customers.values()) {
    const recurringDates = [...customer.recurringFinished, ...customer.recurringOpen, ...customer.plans.map(plan => plan.start)];
    const oneTimeDates = [...customer.oneTimeFinished, ...customer.oneTimeOpen];
    const firstRecurring = earliest(recurringDates);
    const firstOneTime = earliest(oneTimeDates);
    firstByCustomer.set(customer.id, { recurring: firstRecurring, oneTime: firstOneTime });
    watch(firstRecurring);
    watch(firstOneTime);
    if (firstRecurring && (!firstOneTime || firstRecurring <= firstOneTime)) acquisition.set(customer.id, { kind: "recurring", first: firstRecurring });
    else if (firstOneTime) acquisition.set(customer.id, { kind: "one_time", first: firstOneTime });

    const recurringActivity = [...customer.recurringFinished, ...customer.recurringOpen];
    const planCovers = customer.plans.some(plan => plan.start <= period.end && (plan.cancelled == null || plan.cancelled >= period.start));
    const recurringInPeriod = planCovers || recurringActivity.some(date => inSpan(date, period.start, period.end));
    const activityInPeriod = recurringActivity.some(date => inSpan(date, period.start, period.end));
    const stillRecurring = customer.plans.some(plan => plan.start <= through && (plan.cancelled == null || plan.cancelled > through))
      || customer.recurringOpen.some(date => date >= through)
      || recurringActivity.some(date => date > period.end)
      || (customer.plans.length === 0 && activityInPeriod);
    const lastCancel = customer.plans.length > 0 && customer.plans.every(plan => plan.cancelled != null)
      ? latest(customer.plans.map(plan => plan.cancelled!))
      : null;
    const stoppedRecurring = lastCancel != null
      && inSpan(lastCancel, period.start, period.end)
      && !recurringActivity.some(date => date > lastCancel)
      && !stillRecurring;
    if (stoppedRecurring && firstRecurring) {
      recurring.turn.push({ customerId: customer.id, name: customer.name, days: inclusiveDays(firstRecurring, lastCancel), since: firstRecurring, stopped: lastCancel });
    } else if (firstRecurring && firstRecurring <= through && ((stillRecurring && recurringInPeriod) || activityInPeriod)) {
      recurring.stay.push({ customerId: customer.id, name: customer.name, days: inclusiveDays(firstRecurring, through), since: firstRecurring, through });
    }

    const oneTimeActivity = [...customer.oneTimeFinished, ...customer.oneTimeOpen];
    const oneTimeInPeriod = oneTimeActivity.some(date => inSpan(date, period.start, period.end));
    const stillOneTime = customer.oneTimeOpen.some(date => date >= through) || oneTimeActivity.some(date => date > period.end);
    const lastOneTime = latest(customer.oneTimeFinished);
    const stoppedOneTime = !stillOneTime && lastOneTime != null && inSpan(lastOneTime, period.start, period.end) && !customer.oneTimeOpen.some(date => date > lastOneTime);
    if (stoppedOneTime && firstOneTime) {
      oneTime.turn.push({ customerId: customer.id, name: customer.name, days: inclusiveDays(firstOneTime, lastOneTime), since: firstOneTime, stopped: lastOneTime });
    } else if (oneTimeInPeriod && stillOneTime && firstOneTime && firstOneTime <= through) {
      oneTime.stay.push({ customerId: customer.id, name: customer.name, days: inclusiveDays(firstOneTime, through), since: firstOneTime, through });
    }
  }

  const cacExact = new Map<number, { spend: number; notes: Set<string> }>();
  const addSpend = (customerId: number, amount: number, note: string) => {
    if (!(amount > 0)) return;
    const current = cacExact.get(customerId) ?? { spend: 0, notes: new Set<string>() };
    current.spend += amount;
    current.notes.add(note);
    cacExact.set(customerId, current);
  };

  let unassigned = false;
  for (const reward of input.rewards) {
    if (!isDate(reward.earnedOn) || !inSpan(reward.earnedOn, period.start, through)) continue;
    const amount = Number.isFinite(reward.amount) ? Math.max(0, reward.amount) : 0;
    if (!(amount > 0)) continue;
    const acquired = acquisition.get(reward.customerId);
    if (!acquired) {
      unassigned = true;
      continue;
    }
    addSpend(reward.customerId, amount, "Acquisition reward");
  }

  for (const campaign of input.campaigns) {
    const budget = Number.isFinite(campaign.budget) ? Math.max(0, campaign.budget) : 0;
    const linked = new Map<number, string>();
    for (const customer of campaign.customers) {
      if (Number.isInteger(customer.customerId)) linked.set(customer.customerId, customer.customerName);
    }
    if (!(budget > 0)) continue;
    if (linked.size === 0 || [...linked.keys()].some(id => !acquisition.has(id))) unassigned = true;
    const share = linked.size > 0 ? budget / linked.size : 0;
    for (const id of linked.keys()) {
      const acquired = acquisition.get(id);
      if (!acquired || !inSpan(acquired.first, period.start, through)) continue;
      addSpend(id, share, "Campaign");
    }
  }

  const countedNew = new Set<string>();
  const markNew = (customerId: number, kind: ServiceKind, first: string | null) => {
    const acquired = acquisition.get(customerId);
    if (!first || !acquired || !inSpan(first, period.start, through)) return;
    if (kind !== acquired.kind && first <= acquired.first) return;
    const key = `${customerId}:${kind}`;
    if (countedNew.has(key)) return;
    countedNew.add(key);
    const side = kind === "recurring" ? recurring : oneTime;
    side.newCustomers.add(customerId);
    const customer = customers.get(customerId);
    const primarySpend = kind === acquired.kind ? cacExact.get(customerId) : undefined;
    if (primarySpend) primarySpend.notes.add("New customer");
    side.cacSpend.push({
      customerId,
      name: customer?.name ?? `Customer ${customerId}`,
      spend: primarySpend?.spend ?? 0,
      note: "New customer",
    });
    if (primarySpend) cacExact.delete(customerId);
  };

  for (const [customerId, firsts] of firstByCustomer) {
    markNew(customerId, "recurring", firsts.recurring);
    markNew(customerId, "one_time", firsts.oneTime);
  }

  for (const [customerId, spend] of cacExact) {
    const acquired = acquisition.get(customerId);
    if (!acquired || !(spend.spend > 0)) continue;
    const customer = customers.get(customerId);
    const side = acquired.kind === "recurring" ? recurring : oneTime;
    side.cacSpend.push({
      customerId,
      name: customer?.name ?? `Customer ${customerId}`,
      spend: spend.spend,
      note: [...spend.notes].join(", ") || "Acquisition reward",
    });
  }

  const report: TenureReport = {
    grain: input.grain,
    period: { ...period, through },
    periods: periodChoices(input.today, input.grain, earliestDate, period),
    recurring: finishSide(recurring),
    oneTime: finishSide(oneTime),
    formulas: TENURE_FORMULAS,
    excludedAcquisitionNote: unassigned ? UNASSIGNED_ACQUISITION_NOTE : null,
  };
  return { ok: true, report };
}
