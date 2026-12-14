import crypto from "node:crypto";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyAreaAccess, type ExternalAreaAccess } from "../lib/externalAreaAccess";

const token = "eac_test_token_1234567890";
const state = vi.hoisted(() => ({
  authRow: null as Record<string, unknown> | null,
  listRows: [] as Record<string, unknown>[],
  idempotencyInsert: [] as Record<string, unknown>[],
  insertedTasks: [] as Record<string, unknown>[],
  taskValues: [] as Record<string, unknown>[],
}));

vi.mock("../lib/softwareFeatures", () => ({ hasSoftwareFeature: vi.fn(async () => true) }));
vi.mock("drizzle-orm", () => ({
  and: (...values: unknown[]) => values, desc: (value: unknown) => value, eq: (...values: unknown[]) => values,
  gt: (...values: unknown[]) => values, ilike: (...values: unknown[]) => values, lt: (...values: unknown[]) => values,
  or: (...values: unknown[]) => values, sql: () => ({}),
}));
vi.mock("@workspace/db", () => {
  const table = (columns: string[]) => Object.fromEntries(columns.map((column) => [column, column]));
  const externalConnectionsTable = table(["id", "tenantId", "tokenHash", "scopes", "allowWrites", "areaAccess"]);
  const externalWriteIdempotencyTable = table(["connectionId", "action", "idempotencyKey", "fingerprint", "resourceId"]);
  const internalTasksTable = table(["id", "tenantId"]);
  const select = () => ({
    from: () => ({
      innerJoin: () => ({
        innerJoin: () => ({ where: () => ({ limit: async () => state.authRow ? [state.authRow] : [] }) }),
        where: () => ({ limit: async () => state.authRow ? [state.authRow] : [] }),
      }),
      where: () => ({ orderBy: () => ({ limit: async () => state.listRows }) }),
    }),
  });
  const transaction = async <T>(work: (tx: any) => Promise<T>): Promise<T> => work({
    insert: (target: unknown) => ({
      values: (values: Record<string, unknown>) => {
        if (target === internalTasksTable) {
          state.taskValues.push(values);
          return { returning: async () => state.insertedTasks };
        }
        if (target === externalWriteIdempotencyTable) {
          return { onConflictDoNothing: () => ({ returning: async () => state.idempotencyInsert }) };
        }
        return { returning: async () => [] };
      },
    }),
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
    execute: async () => ({ rows: [{ count: 1 }] }),
  });
  return {
    db: {
      select, execute: async () => ({ rows: [{ count: 1 }] }), transaction,
      delete: () => ({ where: async () => undefined }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
      insert: () => ({ values: async () => undefined }),
    },
    communicationsLogTable: table(["id"]), customersTable: table(["id", "tenantId"]),
    equipmentTable: table(["id"]), externalAccessAuditTable: table(["tenantId"]),
    externalConnectionRateLimitsTable: table(["connectionId", "minuteBucket", "count"]),
    externalConnectionsTable, externalOAuthAccessTokensTable: table(["tokenHash", "scopes", "allowWrites", "expiresAt"]),
    externalVoipEventsTable: table(["connectionId"]), externalWriteIdempotencyTable, internalTasksTable,
    invoicesTable: table(["id"]), jobsTable: table(["id"]), usersTable: table(["id", "isActive", "role"]),
  };
});

import externalMcpRouter from "./externalMcp";
import externalRestRouter from "./externalRest";

function app() {
  const server = express();
  server.use(express.json());
  server.use(externalRestRouter);
  server.use(externalMcpRouter);
  return server;
}

function connection(areaAccess: ExternalAreaAccess, scopes: string[], allowWrites = false) {
  return {
    id: "conn-1", tenantId: 7, createdByUserId: 4, name: "Service", mode: "both", provider: "generic",
    scopes, allowWrites, areaAccess, enabled: true, expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
    tokenHash: crypto.createHash("sha256").update(token).digest("hex"), webhookSecretEncrypted: null,
  };
}

const headers = { Authorization: `Bearer ${token}` };
const mcpHeaders = { ...headers, Accept: "application/json, text/event-stream", "Content-Type": "application/json" };

describe("MCP and API authorization", () => {
  beforeEach(() => {
    state.authRow = null;
    state.listRows = [];
    state.idempotencyInsert = [{}];
    state.insertedTasks = [{ id: 41, title: "Follow up", description: null, status: "open", contextType: null, contextId: null }];
    state.taskValues = [];
  });

  it("refuses an API or MCP call that has no credential", async () => {
    expect((await request(app()).get("/external/v1/customers")).status).toBe(401);
    expect((await request(app()).post("/external/v1/tasks").send({ title: "Nope" })).status).toBe(401);
    const mcp = await request(app()).post("/external/mcp").send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    expect(mcp.status).toBe(401);
    expect(state.taskValues).toEqual([]);
  });

  it("refuses a view-only connection when it tries to create a task", async () => {
    const areas = { ...emptyAreaAccess(), tasks: "view" as const };
    state.authRow = { connection: connection(areas, ["tasks:read", "tasks:create"], true), ownerActive: true, ownerRole: "company_owner" };
    state.listRows = [{ id: 8, title: "Existing", description: null, taskType: "follow_up", status: "open", priority: "normal", dueDate: null, contextType: null, contextId: null, createdAt: new Date() }];
    const listed = await request(app()).get("/external/v1/tasks").set(headers);
    expect(listed.status).toBe(200);
    expect(listed.body.data).toHaveLength(1);
    const edit = await request(app()).post("/external/v1/tasks").set(headers).set("Idempotency-Key", "view-only-key").send({ title: "Should fail" });
    expect(edit.status).toBe(403);
    expect(state.taskValues).toEqual([]);
    const tools = await request(app()).post("/external/mcp").set(mcpHeaders).send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const names = tools.body.result.tools.map((tool: { name: string }) => tool.name);
    expect(names).toContain("list_tasks");
    expect(names).not.toContain("create_followup_task");
  });

  it("lets an edit connection change only the area it was given", async () => {
    const areas = { ...emptyAreaAccess(), tasks: "edit" as const, customers: "view" as const };
    state.authRow = { connection: connection(areas, ["customers:read", "tasks:read", "tasks:create", "communications:ingest", "invoices:read"], true), ownerActive: true, ownerRole: "company_owner" };
    const created = await request(app()).post("/external/v1/tasks").set(headers).set("Idempotency-Key", "edit-key").send({ title: "Follow up" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ id: 41, title: "Follow up" });
    expect(state.taskValues[0]).toMatchObject({ tenantId: 7, title: "Follow up" });
    const communications = await request(app()).post("/external/v1/communications").set(headers).set("Idempotency-Key", "other-area").send({
      eventId: "evt-1", type: "sms", direction: "inbound", from: "+15550001", to: "+15550002", occurredAt: "2026-01-01T00:00:00.000Z", status: "received",
    });
    expect(communications.status).toBe(403);
    expect((await request(app()).get("/external/v1/invoices").set(headers)).status).toBe(403);
    const mcp = await request(app()).post("/external/mcp").set(mcpHeaders).send({
      jsonrpc: "2.0", id: 3, method: "tools/call",
      params: { name: "ingest_communication", arguments: { eventId: "evt-2", type: "sms", direction: "inbound", from: "+15550001", to: "+15550002", occurredAt: "2026-01-01T00:00:00.000Z", status: "received", idempotencyKey: "mcp-other" } },
    });
    expect(mcp.status).toBe(200);
    expect(mcp.body.result?.isError ?? mcp.body.error).toBeTruthy();
  });
});
