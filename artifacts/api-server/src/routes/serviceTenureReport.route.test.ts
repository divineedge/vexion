import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

vi.mock("@workspace/db", () => {
  const column = { name: "stub" };
  const table = new Proxy({}, { get: () => column });
  return { db: { select: vi.fn(), execute: vi.fn() }, tenantsTable: table };
});

vi.mock("../lib/roles", () => ({ isAdminRole: vi.fn() }));

vi.mock("../lib/reportsCache", () => ({
  getCachedReport: vi.fn(async (_tenantId: number, _key: string, _params: unknown, compute: () => Promise<unknown>) => ({
    data: await compute(),
    generatedAt: "2026-12-14T12:00:00.000Z",
    cached: false,
  })),
}));

import { db } from "@workspace/db";
import { isAdminRole } from "../lib/roles";
import { tenantToday } from "../lib/serviceTenureReport";

function app() {
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => {
    (req as typeof req & { verifiedTenantId: number; verifiedUserId: number }).verifiedTenantId = 1;
    (req as typeof req & { verifiedTenantId: number; verifiedUserId: number }).verifiedUserId = 1;
    next();
  });
  return server;
}

function mockTenant() {
  const limit = vi.fn().mockResolvedValue([{ timezone: "America/Denver", p4pMasterPercentage: 25 }]);
  (db.select as ReturnType<typeof vi.fn>).mockReturnValue({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit }) }) });
}

describe("GET /reports/service-tenure", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (isAdminRole as ReturnType<typeof vi.fn>).mockResolvedValue(true);
  });

  it("returns separate recurring and one-time figures for a past month", async () => {
    mockTenant();
    (db.execute as ReturnType<typeof vi.fn>).mockResolvedValue({
      rows: [{
        jobs: [
          { id: 1, customerId: 1, customerName: "Ada", title: "Weekly mow", kind: "recurring", status: "completed", completedOn: "2024-06-15", scheduledOn: "2024-06-15", clockLabor: null, revenue: 200, partsSell: 0, customSell: 0, p4pPct: 25, partsCost: 10, customCost: 0, fuelCost: 0, otherCost: 0 },
          { id: 2, customerId: 2, customerName: "Bea", title: "Cleanup", kind: "one_time", status: "completed", completedOn: "2024-06-16", scheduledOn: "2024-06-16", clockLabor: null, revenue: 80, partsSell: 0, customSell: 0, p4pPct: 0, partsCost: 5, customCost: 0, fuelCost: 0, otherCost: 0 },
        ],
        plans: [{ id: 1, customerId: 1, customerName: "Ada", startOn: "2024-01-01", cancelledOn: null }],
        invoices: [],
        rewards: [],
        campaigns: [],
      }],
    });
    const server = app();
    server.use((await import("./serviceTenureReport")).default);
    const response = await request(server).get("/reports/service-tenure?grain=month&period=2024-06");
    expect(response.status).toBe(200);
    expect(response.body.period.id).toBe("2024-06");
    expect(response.body.recurring.cost.amount).toBe(60);
    expect(response.body.oneTime.cost.amount).toBe(5);
    expect(response.body.recurring.stay.customers).toBe(1);
    expect(response.body.recurring.stay.days).toBe(182);
    expect(response.body.oneTime.turn).toMatchObject({ customers: 1, days: 1 });
    expect(response.body.oneTime.stay.customers).toBe(0);
    expect(response.body.recurring.turn.customers).toBe(0);
    expect(response.body.total).toBeUndefined();
    expect(response.body.combined).toBeUndefined();
    const today = tenantToday("America/Denver");
    expect(response.body.periods.some((period: { id: string }) => period.id === today.slice(0, 7))).toBe(true);
    expect(response.body.periods.some((period: { id: string }) => period.id === "2024-06")).toBe(true);
  });

  it("opens a past year without mixing the empty service types", async () => {
    mockTenant();
    (db.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ rows: [{ jobs: [], plans: [], invoices: [], rewards: [], campaigns: [] }] });
    const server = app();
    server.use((await import("./serviceTenureReport")).default);
    const response = await request(server).get("/reports/service-tenure?grain=year&period=2025");
    expect(response.status).toBe(200);
    expect(response.body.grain).toBe("year");
    expect(response.body.period).toMatchObject({ id: "2025", start: "2025-01-01", end: "2025-12-31", through: "2025-12-31" });
    expect(response.body.recurring.stay.days).toBeNull();
    expect(response.body.oneTime.stay.days).toBeNull();
    expect(response.body.recurring.cost.amount).toBe(0);
    expect(response.body.oneTime.cost.amount).toBe(0);
    expect(response.body.periods.map((period: { id: string }) => period.id)).toEqual(expect.arrayContaining(["2025"]));
  });

  it("rejects a future period and a caller who cannot view reports", async () => {
    mockTenant();
    const server = app();
    server.use((await import("./serviceTenureReport")).default);
    const future = await request(server).get("/reports/service-tenure?grain=month&period=2099-01");
    expect(future.status).toBe(400);
    expect(db.execute).not.toHaveBeenCalled();

    (isAdminRole as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    const forbidden = await request(server).get("/reports/service-tenure");
    expect(forbidden.status).toBe(403);
  });
});
