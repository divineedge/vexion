import { describe, expect, it } from "vitest";
import {
  buildTenureReport,
  jobBusinessCost,
  resolveTenurePeriod,
  type TenureInput,
  type TenureReport,
} from "./serviceTenureReport";

const today = "2026-03-14";

function input(overrides: Partial<TenureInput> = {}): TenureInput {
  return {
    today,
    grain: "month",
    period: "2026-03",
    jobs: [],
    plans: [],
    invoices: [],
    rewards: [],
    campaigns: [],
    ...overrides,
  };
}

function report(overrides: Partial<TenureInput> = {}): TenureReport {
  const result = buildTenureReport(input(overrides));
  if (!result.ok) throw new Error(result.error);
  return result.report;
}

function keysDeep(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) keysDeep(item, found);
    return found;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      found.push(key);
      keysDeep(child, found);
    }
  }
  return found;
}

describe("service tenure report", () => {
  it("keeps recurring stay and one-time turn apart for the same month", () => {
    const result = report({
      plans: [{ id: 1, customerId: 1, customerName: "Ada", startOn: "2026-01-01", cancelledOn: null }],
      jobs: [{ id: 10, customerId: 2, customerName: "Bea", title: "Spring cleanup", kind: "one_time", status: "completed", completedOn: "2026-03-01", scheduledOn: "2026-03-01", cost: 15 }],
    });
    expect(result.recurring.stay).toMatchObject({ days: 73, customers: 1 });
    expect(result.recurring.stay.rows[0]).toMatchObject({ name: "Ada", since: "2026-01-01", through: "2026-03-14" });
    expect(result.recurring.turn.days).toBeNull();
    expect(result.oneTime.turn).toMatchObject({ days: 1, customers: 1 });
    expect(result.oneTime.turn.rows[0]).toMatchObject({ name: "Bea", stopped: "2026-03-01" });
    expect(result.oneTime.stay.days).toBeNull();
    expect(result.oneTime.stay.customers).toBe(0);
  });

  it("caps the current month at today and keeps a full past month", () => {
    const current = report({
      plans: [{ id: 1, customerId: 1, customerName: "Ada", startOn: "2026-03-01", cancelledOn: null }],
    });
    expect(current.period.through).toBe("2026-03-14");
    expect(current.recurring.stay.days).toBe(14);

    const january = report({
      period: "2026-01",
      plans: [{ id: 1, customerId: 1, customerName: "Ada", startOn: "2026-01-01", cancelledOn: null }],
    });
    expect(january.period).toMatchObject({ id: "2026-01", start: "2026-01-01", end: "2026-01-31", through: "2026-01-31" });
    expect(january.recurring.stay.days).toBe(31);
    expect(january.periods.map(period => period.id)).toEqual(expect.arrayContaining(["2026-03", "2026-02", "2026-01"]));
  });

  it("counts a cancelled plan as turn in the month it ends and stay in an earlier month", () => {
    const shared = {
      plans: [{ id: 1, customerId: 1, customerName: "Ada", startOn: "2026-01-01", cancelledOn: "2026-03-02" }],
    };
    const march = report(shared);
    expect(march.recurring.turn).toMatchObject({ days: 61, customers: 1 });
    expect(march.recurring.stay.customers).toBe(0);
    expect(march.oneTime.turn.customers).toBe(0);

    const january = report({ ...shared, period: "2026-01" });
    expect(january.recurring.stay.days).toBe(31);
    expect(january.recurring.turn.customers).toBe(0);
  });

  it("does not treat a repeating job without a plan as a turn", () => {
    const result = report({
      jobs: [{ id: 4, customerId: 4, customerName: "Dee", title: "Weekly mow", kind: "recurring", status: "completed", completedOn: "2026-03-01", scheduledOn: "2026-03-01", cost: 40 }],
    });
    expect(result.recurring.stay.customers).toBe(1);
    expect(result.recurring.turn.customers).toBe(0);
    expect(result.oneTime.stay.customers).toBe(0);
    expect(result.oneTime.turn.customers).toBe(0);
  });

  it("keeps completed-job cost on the service type that did the work", () => {
    const jobs: TenureInput["jobs"] = [
      { id: 1, customerId: 1, customerName: "Ada", title: "Weekly mow", kind: "recurring", status: "completed", completedOn: "2026-03-04", scheduledOn: "2026-03-04", cost: 40 },
      { id: 2, customerId: 1, customerName: "Ada", title: "Fence repair", kind: "one_time", status: "completed", completedOn: "2026-03-04", scheduledOn: "2026-03-04", cost: 15 },
      { id: 3, customerId: 1, customerName: "Ada", title: "Old mow", kind: "recurring", status: "completed", completedOn: "2026-02-10", scheduledOn: "2026-02-10", cost: 22 },
    ];
    const march = report({ jobs });
    expect(march.recurring.cost).toMatchObject({ amount: 40, jobs: 1 });
    expect(march.oneTime.cost).toMatchObject({ amount: 15, jobs: 1 });
    expect(march.recurring.cost.rows.map(row => row.title)).toEqual(["Weekly mow"]);
    expect(march.oneTime.cost.rows.map(row => row.title)).toEqual(["Fence repair"]);

    const february = report({ jobs, period: "2026-02" });
    expect(february.period.id).toBe("2026-02");
    expect(february.recurring.cost.amount).toBe(22);
    expect(february.oneTime.cost.amount).toBe(0);

    const year = report({ jobs, grain: "year", period: "2026" });
    expect(year.period).toMatchObject({ id: "2026", start: "2026-01-01", end: "2026-12-31", through: "2026-03-14" });
    expect(year.recurring.cost.amount).toBe(62);
    expect(year.oneTime.cost.amount).toBe(15);
    expect(year.periods.map(period => period.id)).toEqual(expect.arrayContaining(["2026", "2025"]));
  });

  it("leaves last year's one-time cost out of this year's one-time and recurring totals", () => {
    const result = report({
      grain: "year",
      period: "2026",
      jobs: [{ id: 9, customerId: 9, customerName: "Ivy", title: "Leaf cleanup", kind: "one_time", status: "completed", completedOn: "2025-06-02", scheduledOn: "2025-06-02", cost: 8 }],
    });
    expect(result.oneTime.cost.amount).toBe(0);
    expect(result.recurring.cost.amount).toBe(0);
    const lastYear = report({
      grain: "year",
      period: "2025",
      jobs: [{ id: 9, customerId: 9, customerName: "Ivy", title: "Leaf cleanup", kind: "one_time", status: "completed", completedOn: "2025-06-02", scheduledOn: "2025-06-02", cost: 8 }],
    });
    expect(lastYear.oneTime.cost.amount).toBe(8);
    expect(lastYear.recurring.cost.amount).toBe(0);
    const june = report({
      period: "2025-06",
      jobs: [{ id: 9, customerId: 9, customerName: "Ivy", title: "Leaf cleanup", kind: "one_time", status: "completed", completedOn: "2025-06-02", scheduledOn: "2025-06-02", cost: 8 }],
    });
    expect(june.oneTime.cost.amount).toBe(8);
    expect(june.recurring.cost.amount).toBe(0);
  });

  it("keeps a one-time customer in stay while a later single job is still booked", () => {
    const jobs: TenureInput["jobs"] = [
      { id: 1, customerId: 3, customerName: "Cam", title: "Cleanup", kind: "one_time", status: "completed", completedOn: "2026-01-10", scheduledOn: "2026-01-10", cost: 10 },
      { id: 2, customerId: 3, customerName: "Cam", title: "Cleanup again", kind: "one_time", status: "completed", completedOn: "2026-03-01", scheduledOn: "2026-03-01", cost: 12 },
    ];
    const january = report({ jobs, period: "2026-01" });
    expect(january.oneTime.stay.days).toBe(22);
    expect(january.oneTime.turn.customers).toBe(0);
    const march = report({ jobs, period: "2026-03" });
    expect(march.oneTime.turn.days).toBe(51);
    expect(march.oneTime.stay.customers).toBe(0);
    expect(march.recurring.stay.customers).toBe(0);
  });

  it("splits acquisition cost by the service type a customer started, including a later type", () => {
    const campaigns = [{ id: 7, budget: 300, customers: [{ customerId: 1, customerName: "Ada" }, { customerId: 2, customerName: "Bea" }] }];
    const plans = [{ id: 1, customerId: 1, customerName: "Ada", startOn: "2026-03-01", cancelledOn: null }];
    const jobs: TenureInput["jobs"] = [
      { id: 2, customerId: 2, customerName: "Bea", title: "Cleanup", kind: "one_time", status: "completed", completedOn: "2026-03-01", scheduledOn: "2026-03-01", cost: 10 },
    ];
    const rewards = [{ customerId: 1, customerName: "Ada", amount: 20, earnedOn: "2026-03-05" }];
    const result = report({ campaigns, plans, jobs, rewards });
    expect(result.recurring.cac).toMatchObject({ spend: 170, customers: 1, amount: 170 });
    expect(result.oneTime.cac).toMatchObject({ spend: 150, customers: 1, amount: 150 });
    expect(result.excludedAcquisitionNote).toBeNull();

    const laterPlan = report({
      period: "2026-03",
      campaigns: [{ id: 8, budget: 100, customers: [{ customerId: 5, customerName: "Eve" }] }],
      jobs: [{ id: 5, customerId: 5, customerName: "Eve", title: "Cleanup", kind: "one_time", status: "completed", completedOn: "2026-01-15", scheduledOn: "2026-01-15", cost: 10 }],
      plans: [{ id: 5, customerId: 5, customerName: "Eve", startOn: "2026-03-01", cancelledOn: null }],
      rewards: [{ customerId: 5, customerName: "Eve", amount: 25, earnedOn: "2026-03-03" }],
    });
    expect(laterPlan.recurring.cac).toMatchObject({ customers: 1, spend: 0, amount: 0 });
    expect(laterPlan.oneTime.cac).toMatchObject({ customers: 0, spend: 25, amount: null });
    const january = report({
      period: "2026-01",
      campaigns: [{ id: 8, budget: 100, customers: [{ customerId: 5, customerName: "Eve" }] }],
      jobs: [{ id: 5, customerId: 5, customerName: "Eve", title: "Cleanup", kind: "one_time", status: "completed", completedOn: "2026-01-15", scheduledOn: "2026-01-15", cost: 10 }],
      plans: [{ id: 5, customerId: 5, customerName: "Eve", startOn: "2026-03-01", cancelledOn: null }],
    });
    expect(january.oneTime.cac).toMatchObject({ customers: 1, spend: 100, amount: 100 });
    expect(january.recurring.cac).toMatchObject({ customers: 0, spend: 0, amount: null });
  });

  it("does not put untied acquisition spend into either customer acquisition cost", () => {
    const result = report({
      rewards: [{ customerId: 8, customerName: "No Work", amount: 9, earnedOn: "2026-03-01" }],
      campaigns: [{ id: 1, budget: 50, customers: [] }],
      plans: [{ id: 1, customerId: 1, customerName: "Ada", startOn: "2026-03-01", cancelledOn: null }],
    });
    expect(result.recurring.cac).toMatchObject({ spend: 0, customers: 1, amount: 0 });
    expect(result.oneTime.cac).toMatchObject({ spend: 0, customers: 0, amount: null });
    expect(result.excludedAcquisitionNote).toMatch(/left out of both/i);
    expect(result.excludedAcquisitionNote).not.toMatch(/\d/);
  });

  it("assigns same-day acquisition spend to recurring and still shows the one-time job as a turn", () => {
    const result = report({
      campaigns: [{ id: 1, budget: 80, customers: [{ customerId: 1, customerName: "Ada" }] }],
      plans: [{ id: 1, customerId: 1, customerName: "Ada", startOn: "2026-03-01", cancelledOn: null }],
      jobs: [{ id: 1, customerId: 1, customerName: "Ada", title: "Cleanup", kind: "one_time", status: "completed", completedOn: "2026-03-01", scheduledOn: "2026-03-01", cost: 12 }],
    });
    expect(result.recurring.cac).toMatchObject({ spend: 80, customers: 1, amount: 80 });
    expect(result.oneTime.cac).toMatchObject({ spend: 0, customers: 0, amount: null });
    expect(result.oneTime.turn.customers).toBe(1);
    expect(result.oneTime.cost.amount).toBe(12);
    expect(result.recurring.cost.amount).toBe(0);
  });

  it("treats a repeating invoice as recurring use and a single-job invoice as one-time use", () => {
    const result = report({
      invoices: [
        { id: 1, customerId: 1, customerName: "Ada", kind: "recurring", on: "2026-03-01" },
        { id: 2, customerId: 2, customerName: "Bea", kind: "one_time", on: "2026-03-02" },
      ],
    });
    expect(result.recurring.stay).toMatchObject({ days: 14, customers: 1 });
    expect(result.oneTime.turn).toMatchObject({ days: 1, customers: 1 });
    expect(result.recurring.turn.customers).toBe(0);
    expect(result.oneTime.stay.customers).toBe(0);
  });

  it("opens past months and years and rejects a future period", () => {
    expect(resolveTenurePeriod(today, "month", "2024-02")).toMatchObject({ ok: true, period: { id: "2024-02", end: "2024-02-29" } });
    expect(resolveTenurePeriod(today, "month", "2025-02")).toMatchObject({ ok: true, period: { end: "2025-02-28" } });
    expect(resolveTenurePeriod(today, "year", "2025")).toMatchObject({ ok: true, period: { id: "2025", start: "2025-01-01", end: "2025-12-31" } });
    expect(buildTenureReport(input({ period: "2026-04" }))).toMatchObject({ ok: false });
    expect(buildTenureReport(input({ grain: "year", period: "2027" }))).toMatchObject({ ok: false });
    expect(buildTenureReport(input({ period: "2026" }))).toMatchObject({ ok: false });
    expect(buildTenureReport(input({ grain: "year", period: "2026-03" }))).toMatchObject({ ok: false });

    const listed = report({
      jobs: [{ id: 1, customerId: 1, customerName: "Ada", title: "Mow", kind: "recurring", status: "completed", completedOn: "2025-11-02", scheduledOn: "2025-11-02", cost: 5 }],
      period: "2026-03",
    });
    expect(listed.periods.map(period => period.id)).toEqual(expect.arrayContaining(["2026-03", "2026-02", "2025-11"]));
    const older = report({ period: "2024-06" });
    expect(older.period.id).toBe("2024-06");
    expect(older.periods.some(period => period.id === "2024-06")).toBe(true);
  });

  it("does not publish a combined stay, cost, acquisition, or turn figure", () => {
    const result = report({
      plans: [{ id: 1, customerId: 1, customerName: "Ada", startOn: "2026-01-01", cancelledOn: null }],
      jobs: [{ id: 2, customerId: 2, customerName: "Bea", title: "Cleanup", kind: "one_time", status: "completed", completedOn: "2026-03-01", scheduledOn: "2026-03-01", cost: 15 }],
    });
    const keys = keysDeep(result);
    for (const forbidden of ["total", "combined", "blended", "overall", "mixed"]) {
      expect(keys).not.toContain(forbidden);
    }
    expect(result.formulas.stay).toMatch(/separately/i);
    expect(result.formulas.cac).toMatch(/left out of both/i);
    expect(Object.keys(result)).toEqual(["grain", "period", "periods", "recurring", "oneTime", "formulas", "excludedAcquisitionNote"]);
  });
});

describe("job business cost", () => {
  it("uses clocked labor when someone clocked out, and the payout only when nobody did", () => {
    expect(jobBusinessCost({
      clockLabor: 40, revenue: 200, partsSell: 0, customSell: 0, p4pPct: 25, partsCost: 10, customCost: 0, fuelCost: 0, otherCost: 0,
    })).toBe(50);
    expect(jobBusinessCost({
      clockLabor: null, revenue: 100, partsSell: 20, customSell: 10, p4pPct: 50, partsCost: 7, customCost: 3, fuelCost: 1, otherCost: 2,
    })).toBe(48);
    expect(jobBusinessCost({
      clockLabor: 0, revenue: 100, partsSell: 0, customSell: 0, p4pPct: 50, partsCost: 7, customCost: 0, fuelCost: 0, otherCost: 0,
    })).toBe(7);
  });
});
