import { describe, expect, it } from "vitest";
import { completedServiceLogDrafts } from "./propertyTransfer";

describe("completedServiceLogDrafts", () => {
  it("records completed visits and leaves open and cancelled jobs off the service-date list", () => {
    const logs = completedServiceLogDrafts([
      { id: 1, status: "completed", completedAt: new Date("2026-05-01T12:00:00Z"), scheduledAt: new Date("2026-05-01T08:00:00Z"), serviceId: 9, serviceName: "Mowing", title: "Weekly mow" },
      { id: 2, status: "scheduled", completedAt: null, scheduledAt: new Date("2026-11-01T08:00:00Z"), serviceId: 9, serviceName: "Mowing", title: "Weekly mow" },
      { id: 3, status: "cancelled", completedAt: null, scheduledAt: new Date("2026-04-01T08:00:00Z"), serviceId: null, serviceName: null, title: "Skipped" },
    ]);
    expect(logs).toEqual([
      { sourceJobId: 1, serviceId: 9, serviceName: "Mowing", performedAt: new Date("2026-05-01T12:00:00Z") },
    ]);
  });

  it("uses the job title when a completed visit has no service name", () => {
    const logs = completedServiceLogDrafts([
      { id: 4, status: "completed", completedAt: null, scheduledAt: new Date("2026-01-02T00:00:00Z"), serviceId: null, serviceName: null, title: "Aeration" },
    ]);
    expect(logs[0].serviceName).toBe("Aeration");
    expect(logs[0].performedAt.toISOString()).toBe("2026-01-02T00:00:00.000Z");
  });
});
