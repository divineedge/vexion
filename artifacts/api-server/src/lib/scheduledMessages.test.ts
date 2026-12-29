/**
 * A text and an email can be set for a future time.
 * The campaign sender and the one-to-one sender both wait until that time.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  sendSms: vi.fn(),
  sendEmail: vi.fn(),
  resolveRecipients: vi.fn(),
  resolveProspectiveRecipients: vi.fn(),
  hasSoftwareFeature: vi.fn(),
}));

const dbMock = {
  select: mocks.select,
  insert: mocks.insert,
  update: mocks.update,
  execute: vi.fn(),
};

vi.mock("@workspace/db", () => ({
  db: dbMock,
  broadcastsTable: {},
  communicationsLogTable: {},
  customersTable: {},
  tenantsTable: {},
  usersTable: {},
  propertiesTable: {},
  servicesTable: {},
  broadcastRecipientsTable: {},
  outreachPreferenceLinksTable: {},
  prospectivePeopleTable: {},
  campaignResponsesTable: {},
  marketingCampaignsTable: {},
}));
vi.mock("./smsProvider", () => ({ sendSms: mocks.sendSms }));
vi.mock("./emailProvider", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("./softwareFeatures", () => ({ hasSoftwareFeature: mocks.hasSoftwareFeature }));
vi.mock("../routes/broadcasts", () => ({
  resolveRecipients: mocks.resolveRecipients,
  resolveProspectiveRecipients: mocks.resolveProspectiveRecipients,
}));

function query(rows: unknown[]) {
  const pending = Promise.resolve(rows);
  return {
    from: () => ({
      where: () => Object.assign(Promise.resolve(rows), { limit: () => pending }),
    }),
  };
}

function armWrites() {
  const inserts: unknown[] = [];
  const updates: unknown[] = [];
  mocks.insert.mockImplementation(() => ({
    values: (vals: unknown) => {
      inserts.push(vals);
      const pending = Promise.resolve([{ id: inserts.length }]);
      return Object.assign(pending, { returning: () => Promise.resolve([{ id: inserts.length, ...(vals as object) }]) });
    },
  }));
  mocks.update.mockImplementation(() => ({
    set: (vals: unknown) => ({
      where: () => {
        updates.push(vals);
        return Object.assign(Promise.resolve([]), { returning: () => Promise.resolve([{ id: 1 }]) });
      },
    }),
  }));
  return { inserts, updates };
}

const future = new Date("2030-06-01T15:00:00.000Z");
const before = new Date("2030-06-01T14:00:00.000Z");
const tenant = {
  id: 1,
  name: "North Lawn",
  phonePlatform: null,
  emailProvider: null,
  phonePlatformConfig: {},
  emailProviderConfig: {},
  marketingPhoneNumber: null,
  mainPhoneNumber: null,
  businessEmail: null,
};
const willing = {
  id: 5,
  tenantId: 1,
  name: "Pat Customer",
  phone: "555-0100",
  email: "pat@example.test",
  receiveTexts: true,
  receiveEmails: true,
  smsOptOut: false,
  emailOptOut: false,
  archivedAt: null,
  recordKind: "customer",
};

describe("scheduled texts and emails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasSoftwareFeature.mockResolvedValue(true);
    mocks.resolveRecipients.mockResolvedValue([]);
    mocks.resolveProspectiveRecipients.mockResolvedValue([]);
    mocks.sendSms.mockResolvedValue({ success: true, externalId: "dev-should-not-send" });
    mocks.sendEmail.mockResolvedValue({ success: true, externalId: "dev-should-not-send", devOnly: true });
  });

  it("keeps a future text and email off the campaign send path", async () => {
    const { dispatchDueBroadcasts } = await import("./broadcastScheduler");
    const held = [
      { id: 1, tenantId: 1, channel: "sms", status: "scheduled", scheduledFor: future, purpose: "marketing", audience: "customers", subject: null, body: "Text later", recipientFilter: {} },
      { id: 2, tenantId: 1, channel: "email", status: "scheduled", scheduledFor: future, purpose: "marketing", audience: "customers", subject: "Later", body: "Email later", recipientFilter: {} },
    ];
    mocks.select.mockImplementation(() => query(held));
    await dispatchDueBroadcasts(before);
    expect(mocks.resolveRecipients).not.toHaveBeenCalled();
    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("starts the campaign send path only once the chosen time has arrived", async () => {
    const { dispatchDueBroadcasts } = await import("./broadcastScheduler");
    const due = [
      { id: 1, tenantId: 1, channel: "sms", status: "scheduled", scheduledFor: future, purpose: "marketing", audience: "customers", subject: null, body: "Text later", recipientFilter: {} },
      { id: 2, tenantId: 1, channel: "email", status: "scheduled", scheduledFor: future, purpose: "marketing", audience: "customers", subject: "Later", body: "Email later", recipientFilter: {} },
    ];
    mocks.select.mockImplementation(() => query(due));
    armWrites();
    await dispatchDueBroadcasts(before);
    expect(mocks.resolveRecipients).not.toHaveBeenCalled();
    await dispatchDueBroadcasts(future);
    expect(mocks.resolveRecipients).toHaveBeenCalledTimes(2);
    expect(mocks.resolveRecipients.mock.calls.map(call => call[1]).sort()).toEqual(["email", "sms"]);
    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("does not send a scheduled one-to-one text or email early", async () => {
    const { dispatchDueCustomerMessages } = await import("./scheduledCustomerMessages");
    mocks.select.mockImplementation(() => query([
      { id: 10, tenantId: 1, customerId: 5, channel: "sms", status: "scheduled", scheduledAt: future, messageType: "marketing", body: "Text later", subject: null },
      { id: 11, tenantId: 1, customerId: 5, channel: "email", status: "scheduled", scheduledAt: future, messageType: "marketing", body: "Email later", subject: "Later" },
    ]));
    await dispatchDueCustomerMessages(before);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("records a marketing text or email as not delivered when no provider is connected", async () => {
    const { deliverMarketingMessage } = await import("./scheduledCustomerMessages");
    const { emptyProviderMessage } = await import("./outreachDelivery");
    for (const channel of ["sms", "email"] as const) {
      vi.clearAllMocks();
      const { updates } = armWrites();
      const person = channel === "sms" ? willing : { ...willing, id: 6 };
      mocks.select
        .mockReturnValueOnce(query([person]))
        .mockReturnValueOnce(query([tenant]))
        .mockReturnValueOnce(query([]))
        .mockReturnValueOnce(query([{ recipientFilter: {} }]))
        .mockReturnValueOnce(query([person]));
      await deliverMarketingMessage({
        id: channel === "sms" ? 10 : 11,
        tenantId: 1,
        customerId: person.id,
        direction: "outbound",
        channel,
        fromAddress: null,
        toAddress: channel === "sms" ? person.phone : person.email,
        subject: channel === "email" ? "Later" : null,
        body: channel === "sms" ? "Text later" : "Email later",
        status: "sending",
        externalId: null,
        errorNote: null,
        messageType: "marketing",
        jobId: null,
        scheduledAt: future,
        createdAt: before,
      });
      expect(mocks.sendSms).not.toHaveBeenCalled();
      expect(mocks.sendEmail).not.toHaveBeenCalled();
      expect(updates).toContainEqual(expect.objectContaining({
        status: "recorded",
        errorNote: emptyProviderMessage(channel),
        messageType: "marketing",
      }));
    }
  });

  it("does not send marketing to someone who turned off texts or emails", async () => {
    const { deliverMarketingMessage } = await import("./scheduledCustomerMessages");
    const { updates: textUpdates } = armWrites();
    mocks.select.mockReturnValueOnce(query([{ ...willing, receiveTexts: false, smsOptOut: true }]));
    await deliverMarketingMessage({
      id: 10, tenantId: 1, customerId: 5, direction: "outbound", channel: "sms", fromAddress: null,
      toAddress: willing.phone, subject: null, body: "Text later", status: "sending", externalId: null,
      errorNote: null, messageType: "marketing", jobId: null, scheduledAt: future, createdAt: before,
    });
    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(textUpdates[0]).toMatchObject({ status: "recorded", errorNote: "Not sent. This person is unsubscribed from marketing texts." });

    const { updates: emailUpdates } = armWrites();
    mocks.select.mockReturnValueOnce(query([{ ...willing, receiveEmails: false, emailOptOut: true }]));
    await deliverMarketingMessage({
      id: 11, tenantId: 1, customerId: 5, direction: "outbound", channel: "email", fromAddress: null,
      toAddress: willing.email, subject: "Later", body: "Email later", status: "sending", externalId: null,
      errorNote: null, messageType: "marketing", jobId: null, scheduledAt: future, createdAt: before,
    });
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(emailUpdates.at(-1)).toMatchObject({ status: "recorded", errorNote: "Not sent. This person is unsubscribed from marketing emails." });
  });

  it("records a scheduled service message as not delivered without using marketing toggles", async () => {
    const { deliverScheduledService } = await import("./scheduledCustomerMessages");
    const { emptyProviderMessage } = await import("./outreachDelivery");
    const { updates } = armWrites();
    mocks.select
      .mockReturnValueOnce(query([{ ...willing, receiveTexts: false }]))
      .mockReturnValueOnce(query([tenant]));
    await deliverScheduledService({
      id: 12, tenantId: 1, customerId: 5, direction: "outbound", channel: "sms", fromAddress: null,
      toAddress: willing.phone, subject: null, body: "On the way", status: "sending", externalId: null,
      errorNote: null, messageType: "manual", jobId: null, scheduledAt: future, createdAt: before,
    });
    expect(mocks.sendSms).not.toHaveBeenCalled();
    expect(updates[0]).toMatchObject({ status: "recorded", errorNote: emptyProviderMessage("sms") });
  });

  it("still lets an operational schedule notice use a phone or email that marketing would skip", async () => {
    const { includeInMarketing, includeInScheduleNotice } = await import("./outreachAccess");
    const optedOut = { receiveTexts: false, receiveEmails: false, phone: "555-0100", email: "pat@example.test", smsOptOut: true, emailOptOut: true };
    expect(includeInMarketing("sms", optedOut)).toBe(false);
    expect(includeInMarketing("email", optedOut)).toBe(false);
    expect(includeInScheduleNotice("sms", optedOut)).toBe(true);
    expect(includeInScheduleNotice("email", optedOut)).toBe(true);
  });
});
