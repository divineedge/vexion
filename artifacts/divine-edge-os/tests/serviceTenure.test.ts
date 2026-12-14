import { describe, expect, it } from "vitest";
import {
  initialReportId,
  readTenureSelection,
  tenureColumns,
  tenurePageSearch,
  tenureReportPath,
  type TenureReportView,
  type TenureSide,
} from "../src/lib/serviceTenureView";

function side(overrides: Partial<TenureSide> = {}): TenureSide {
  return {
    stay: { days: null, customers: 0, rows: [] },
    turn: { days: null, customers: 0, rows: [] },
    cost: { amount: 0, jobs: 0, rows: [] },
    cac: { amount: null, spend: 0, customers: 0, rows: [] },
    ...overrides,
  };
}

function sample(): TenureReportView {
  return {
    grain: "month",
    period: { id: "2026-03", label: "March 2026", start: "2026-03-01", end: "2026-03-31", through: "2026-03-14" },
    periods: [
      { id: "2026-03", label: "March 2026" },
      { id: "2026-02", label: "February 2026" },
      { id: "2025", label: "2025" },
    ],
    recurring: side({
      stay: { days: 73, customers: 1, rows: [{ customerId: 1, name: "Ada", days: 73, since: "2026-01-01", through: "2026-03-14" }] },
      cost: { amount: 40, jobs: 1, rows: [{ jobId: 4, customerId: 1, name: "Ada", title: "Weekly mow", amount: 40 }] },
      cac: { amount: 170, spend: 170, customers: 1, rows: [{ customerId: 1, name: "Ada", spend: 170, note: "New customer" }] },
    }),
    oneTime: side({
      turn: { days: 1, customers: 1, rows: [{ customerId: 2, name: "Bea", days: 1, since: "2026-03-01", stopped: "2026-03-01" }] },
      cost: { amount: 15, jobs: 1, rows: [{ jobId: 8, customerId: 2, name: "Bea", title: "Cleanup", amount: 15 }] },
      cac: { amount: 150, spend: 150, customers: 1, rows: [{ customerId: 2, name: "Bea", spend: 150, note: "New customer" }] },
    }),
    excludedAcquisitionNote: null,
  };
}

describe("customer tenure report view", () => {
  it("shows monthly recurring and one-time figures without adding them", () => {
    const columns = tenureColumns(sample());
    expect(Object.keys(columns)).toEqual(["recurring", "oneTime"]);
    expect(columns.recurring.title).toBe("Recurring");
    expect(columns.oneTime.title).toBe("One-time");
    expect(columns.recurring.metrics.map(metric => metric.value)).toEqual(["73 days", "$40.00", "$170.00", "Not enough data"]);
    expect(columns.oneTime.metrics.map(metric => metric.value)).toEqual(["Not enough data", "$15.00", "$150.00", "1 day"]);
    const text = JSON.stringify(columns);
    expect(text).not.toContain("74 days");
    expect(text).not.toContain("$55.00");
    expect(text).not.toContain("$320.00");
    expect(columns.recurring.metrics[0].lines.map(line => line.label).join(" ")).toContain("Ada");
    expect(columns.recurring.metrics[0].lines.map(line => line.label).join(" ")).not.toContain("Bea");
    expect(columns.oneTime.metrics[3].lines.map(line => line.label).join(" ")).toContain("Bea");
    expect(columns.oneTime.metrics[3].lines.map(line => line.label).join(" ")).not.toContain("Ada");
  });

  it("opens a yearly report and a past period from the page address", () => {
    expect(readTenureSelection("?report=service-tenure&tenureGrain=year&tenurePeriod=2025")).toEqual({ grain: "year", period: "2025" });
    expect(readTenureSelection("?tenureGrain=month&tenurePeriod=2026-02")).toEqual({ grain: "month", period: "2026-02" });
    expect(tenureReportPath("year", "2025")).toBe("/api/reports/service-tenure?grain=year&period=2025");
    expect(tenureReportPath("month", "2026-02")).toBe("/api/reports/service-tenure?grain=month&period=2026-02");
    expect(tenurePageSearch("tab=other", "month", "2024-06")).toBe("tab=other&report=service-tenure&tenureGrain=month&tenurePeriod=2024-06");
    expect(initialReportId("?report=service-tenure", ["job-profitability", "service-tenure"], "job-profitability")).toBe("service-tenure");
    const yearly = tenureColumns({ ...sample(), grain: "year", period: { ...sample().period, id: "2025", label: "2025", start: "2025-01-01", end: "2025-12-31", through: "2025-12-31" } });
    expect(yearly.recurring.metrics.map(metric => metric.key)).toEqual(["stay", "cost", "cac", "turn"]);
    expect(yearly.oneTime.metrics.map(metric => metric.key)).toEqual(["stay", "cost", "cac", "turn"]);
  });
});
