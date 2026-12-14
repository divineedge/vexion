/**
 * Scheduling a customer text or email stores it and does not call a provider.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  sendSms: vi.fn(),
  sendEmail: vi.fn(),
  hasSoftwareFeature: vi.fn(),
}));

vi.mock("@workspace/db", () => ({
  db: { select: mocks.select, insert: mocks.insert, update: mocks.update, execute: vi.fn() },
  communicationsLogTable: {},
  customersTable: {},
  tenantsTable: {},
  jobsTable: {},
  propertiesTable: {},
  followupQueueItemsTable: {},
  internalTasksTable: {},
  taskNotificationsTable: {},
  usersTable: {},
}));
vi.mock("../lib/smsProvider", () => ({ sendSms: mocks.sendSms }));
vi.mock("../lib/emailProvider", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("../lib/softwareFeatures", () => ({ hasSoftwareFeature: mocks.hasSoftwareFeature }));
vi.mock("../lib/quoClient", () => ({
  listQuoCalls: vi.fn(),
  getQuoCallById: vi.fn(),
  verifyQuoSignature: vi.fn(),
}));

const customer = {
  id: 5,
  tenantId: 1,
  name: "Pat Customer",
  phone: "555-0100",
  email: "pat@example.test",
  smsOptOut: false,
  emailOptOut: false,
  receiveTexts: true,
  receiveEmails: true,
  archivedAt: null,
  recordKind: "customer",
};
const tenant = {
  id: 1,
  phonePlatform: null,
  emailProvider: null,
  phonePlatformConfig: {},
  emailProviderConfig: {},
  mainPhoneNumber: null,
  marketingPhoneNumber: null,
};

function limited(rows: unknown[]) {
  return { from: () => ({ where: () => ({ limit: () => Promise.resolve(rows) }) }) };
}

async function app() {
  const communications = (await import("./communications")).default;
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => {
    (req as express.Request & { user?: { id: number; business_id: number } }).user = { id: 7, business_id: 1 };
    next();
  });
  server.use("/api", communications);
  return server;
}

describe("POST /communications/send scheduling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasSoftwareFeature.mockResolvedValue(true);
    mocks.sendSms.mockResolvedValue({ success: true, externalId: "dev-should-not-send" });
    mocks.sendEmail.mockResolvedValue({ success: true, externalId: "dev-should-not-send", devOnly: true });
    mocks.select.mockReset();
    mocks.select.mockReturnValueOnce(limited([customer])).mockReturnValueOnce(limited([tenant]));
    mocks.insert.mockImplementation(() => ({
      values: (vals: Record<string, unknown>) => ({
        returning: () => Promise.resolve([{
          id: 42,
          errorNote: null,
          externalId: null,
          createdAt: new Date("2026-12-14T12:00:00.000Z"),
          ...vals,
        }]),
      }),
    }));
  });

  it("stores a future text and does not send it", async () => {
    const scheduledFor = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const response = await request(await app()).post("/api/communications/send").send({
      customerId: 5, channel: "sms", body: "Text later", purpose: "marketing", scheduledFor,
    });
    expect(response.status).toBe(201);
    expect(response.body.status).toBe("scheduled");
    expect(response.body.channel).toBe("sms");
    expect(response.body.messageType).toBe("marketing");
    expect(new Date(response.body.scheduledAt).toISOString()).toBe(scheduledFor);
    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("stores a future email and does not send it", async () => {
    const scheduledFor = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const response = await request(await app()).post("/api/communications/send").send({
      customerId: 5, channel: "email", subject: "Later", body: "Email later", purpose: "service", scheduledFor,
    });
    expect(response.status).toBe(201);
    expect(response.body.status).toBe("scheduled");
    expect(response.body.channel).toBe("email");
    expect(response.body.subject).toBe("Later");
    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("rejects a time that is not in the future", async () => {
    const response = await request(await app()).post("/api/communications/send").send({
      customerId: 5, channel: "sms", body: "Too soon", scheduledFor: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(response.status).toBe(400);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });
});
