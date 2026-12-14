/** Display model for the customer tenure report. Recurring and one-time stay in separate columns. */

export type TenureGrain = "month" | "year";

export interface TenurePersonRow { customerId: number; name: string; days: number; since: string; through?: string; stopped?: string }
export interface TenureCostRow { jobId: number; customerId: number; name: string; title: string; amount: number }
export interface TenureCacRow { customerId: number; name: string; spend: number; note: string }
export interface TenureSide {
  stay: { days: number | null; customers: number; rows: TenurePersonRow[] };
  turn: { days: number | null; customers: number; rows: TenurePersonRow[] };
  cost: { amount: number; jobs: number; rows: TenureCostRow[] };
  cac: { amount: number | null; spend: number; customers: number; rows: TenureCacRow[] };
}
export interface TenureReportView {
  grain: TenureGrain;
  period: { id: string; label: string; start: string; end: string; through: string };
  periods: { id: string; label: string }[];
  recurring: TenureSide;
  oneTime: TenureSide;
  excludedAcquisitionNote: string | null;
}

export interface TenureLine { label: string; href: string }
export interface TenureMetricView {
  key: "stay" | "cost" | "cac" | "turn";
  label: string;
  value: string;
  detail: string;
  formula: string;
  lines: TenureLine[];
  more: string | null;
}
export interface TenureColumnView {
  title: "Recurring" | "One-time";
  testId: "recurring" | "one-time";
  metrics: TenureMetricView[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function tenureMoney(amount: number): string {
  const sign = amount < 0 ? "-" : "";
  const [dollars, cents] = Math.abs(amount).toFixed(2).split(".");
  return `${sign}$${dollars.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${cents}`;
}

export function prettyTenureDate(iso: string): string {
  const [year, month, day] = iso.split("-");
  const name = MONTHS[Number(month) - 1];
  if (!name || !day || !year) return iso;
  return `${name} ${Number(day)}, ${year}`;
}

function daysLabel(days: number | null): string {
  if (days == null) return "Not enough data";
  return `${days} ${days === 1 ? "day" : "days"}`;
}

function people(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function moreThan(shown: number, total: number, noun: string): string | null {
  return total > shown ? `Showing ${shown} of ${total} ${noun}` : null;
}

const FORMULAS = {
  stay: "Days from the first use of this service type through the end of this period, averaged for customers still using it.",
  turn: "Days from the first use of this service type until the customer stopped during this period.",
  cost: "Labor, material purchase cost, fuel, other job costs, and pass-through internal cost on completed jobs of this type.",
  cac: "Campaign budget and acquisition rewards tied to this service type, divided by new customers of this type.",
};

function column(title: TenureColumnView["title"], testId: TenureColumnView["testId"], side: TenureSide): TenureColumnView {
  return {
    title,
    testId,
    metrics: [
      {
        key: "stay",
        label: "How long they stay",
        value: daysLabel(side.stay.days),
        detail: people(side.stay.customers, "customer still using the business", "customers still using the business"),
        formula: FORMULAS.stay,
        lines: side.stay.rows.map(row => ({ label: `${row.name} · ${daysLabel(row.days)} · since ${prettyTenureDate(row.since)}`, href: `/customers/${row.customerId}` })),
        more: moreThan(side.stay.rows.length, side.stay.customers, "customers"),
      },
      {
        key: "cost",
        label: "Cost to the business",
        value: tenureMoney(side.cost.amount),
        detail: people(side.cost.jobs, "completed job", "completed jobs"),
        formula: FORMULAS.cost,
        lines: side.cost.rows.map(row => ({ label: `${row.title} · ${row.name} · ${tenureMoney(row.amount)}`, href: `/schedule?jobId=${row.jobId}` })),
        more: moreThan(side.cost.rows.length, side.cost.jobs, "jobs"),
      },
      {
        key: "cac",
        label: "Customer acquisition cost",
        value: side.cac.amount == null ? "Not enough data" : tenureMoney(side.cac.amount),
        detail: `${people(side.cac.customers, "new customer", "new customers")} · ${tenureMoney(side.cac.spend)} acquisition spend`,
        formula: FORMULAS.cac,
        lines: side.cac.rows.map(row => ({ label: `${row.name} · ${tenureMoney(row.spend)} · ${row.note}`, href: `/customers/${row.customerId}` })),
        more: side.cac.rows.length === 40 ? "Showing 40 rows" : null,
      },
      {
        key: "turn",
        label: "How long they kept using it",
        value: daysLabel(side.turn.days),
        detail: people(side.turn.customers, "customer stopped", "customers stopped"),
        formula: FORMULAS.turn,
        lines: side.turn.rows.map(row => ({ label: `${row.name} · ${daysLabel(row.days)} · ${prettyTenureDate(row.since)} to ${prettyTenureDate(row.stopped ?? row.since)}`, href: `/customers/${row.customerId}` })),
        more: moreThan(side.turn.rows.length, side.turn.customers, "customers"),
      },
    ],
  };
}

export function tenureColumns(report: TenureReportView): { recurring: TenureColumnView; oneTime: TenureColumnView } {
  return {
    recurring: column("Recurring", "recurring", report.recurring),
    oneTime: column("One-time", "one-time", report.oneTime),
  };
}

export function tenureReportPath(grain: TenureGrain, period: string | null): string {
  const params = new URLSearchParams({ grain });
  if (period) params.set("period", period);
  return `/api/reports/service-tenure?${params.toString()}`;
}

export function readTenureSelection(search: string): { grain: TenureGrain; period: string | null } {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const grain: TenureGrain = params.get("tenureGrain") === "year" ? "year" : "month";
  const period = params.get("tenurePeriod");
  if (grain === "year" && period && /^\d{4}$/.test(period)) return { grain, period };
  if (grain === "month" && period && /^\d{4}-\d{2}$/.test(period)) return { grain, period };
  return { grain, period: null };
}

export function tenurePageSearch(search: string, grain: TenureGrain, period: string | null): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  params.set("report", "service-tenure");
  params.set("tenureGrain", grain);
  if (period) params.set("tenurePeriod", period);
  else params.delete("tenurePeriod");
  return params.toString();
}

export function initialReportId(search: string, ids: readonly string[], fallback: string): string {
  const id = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("report");
  return id && ids.includes(id) ? id : fallback;
}
