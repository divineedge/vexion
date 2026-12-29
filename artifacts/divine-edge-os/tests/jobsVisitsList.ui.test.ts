import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const jobs = readFileSync(new URL("../src/pages/jobs.tsx", import.meta.url), "utf8");
const visits = readFileSync(new URL("../src/pages/visits.tsx", import.meta.url), "utf8");
const nav = readFileSync(new URL("../src/components/layout/navConfig.ts", import.meta.url), "utf8");
const examples = readFileSync(new URL("../src/components/settings/AiEmployeeCredentials.tsx", import.meta.url), "utf8");

describe("jobs and visits list filters", () => {
  it("adds a jobs list with status and date filters", () => {
    expect(nav).toContain("href: '/jobs'");
    expect(jobs).toContain("select-jobs-status");
    expect(jobs).toContain("input-jobs-start");
    expect(jobs).toContain("input-jobs-end");
    expect(jobs).toContain("cancelled");
    expect(jobs).toContain("completed");
  });

  it("extends the visits list with status and date filters", () => {
    expect(visits).toContain("select-visits-status");
    expect(visits).toContain("input-visits-start");
    expect(visits).toContain("input-visits-end");
    expect(visits).toContain("upcoming");
    expect(visits).toContain("completed");
  });

  it("shows the bot list requests next to the bot address", () => {
    expect(examples).toContain('{"area":"jobs","mode":"view","change":{"status":"completed","startDate":"2026-12-01","endDate":"2026-12-31"}}');
    expect(examples).toContain('{"area":"visits","mode":"view","change":{"status":"completed","startDate":"2026-12-01","endDate":"2026-12-31"}}');
  });
});
