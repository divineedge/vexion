import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import crypto from "node:crypto";
import { pool } from "@workspace/db";
import { installAutopaySchema } from "./autopaySchema";
import { helcimPayHash, verifyHelcimPayResponse, verifyHelcimWebhook } from "./paymentProcessors/helcim";
import { verifySquareWebhook } from "./paymentProcessors/square";
import { setProcessorFetch } from "./paymentProcessors/http";
import { saveProcessor } from "./paymentProcessors/registry";
import autopayRouter from "../routes/autopay";
import { presentAutopay, readCustomerAutopay } from "./autopayStore";

const RUN = !!process.env.DATABASE_URL;

describe.skipIf(!RUN)("autopay consent, processors, and isolation", () => {
  const app = express();
  app.use(express.json({
    verify: (req: express.Request & { rawBody?: Buffer }, _res, buf) => { req.rawBody = buf; },
  }));
  app.use(express.urlencoded({ extended: true }));
  app.use((req, _res, next) => {
    (req as express.Request & { user?: { id: number; business_id: number } }).user = {
      id: Number(req.header("x-user") || 0),
      business_id: Number(req.header("x-tenant") || 0),
    };
    next();
  });
  app.use(autopayRouter);

  let tenantA = 0;
  let tenantB = 0;
  let ownerA = 0;
  let ownerB = 0;
  let customerA = 0;
  let token = "";

  beforeAll(async () => {
    process.env.PAYMENT_PROCESSOR_MOCK = "1";
    await installAutopaySchema();
    const a = await pool.query<{ id: number }>(`INSERT INTO tenants (name) VALUES ('Autopay A') RETURNING id`);
    const b = await pool.query<{ id: number }>(`INSERT INTO tenants (name) VALUES ('Autopay B') RETURNING id`);
    tenantA = a.rows[0]!.id;
    tenantB = b.rows[0]!.id;
    ownerA = (await pool.query<{ id: number }>(`INSERT INTO users (tenant_id, name, email, role) VALUES ($1,'Owner A',$2,'company_owner') RETURNING id`, [tenantA, `owner-a-${tenantA}@example.test`])).rows[0]!.id;
    ownerB = (await pool.query<{ id: number }>(`INSERT INTO users (tenant_id, name, email, role) VALUES ($1,'Owner B',$2,'company_owner') RETURNING id`, [tenantB, `owner-b-${tenantB}@example.test`])).rows[0]!.id;
    customerA = (await pool.query<{ id: number }>(`INSERT INTO customers (tenant_id, name, email, phone) VALUES ($1,'Pat Customer','pat@example.test','555') RETURNING id`, [tenantA])).rows[0]!.id;
    token = crypto.randomBytes(12).toString("base64url");
    await pool.query(
      `INSERT INTO estimates (tenant_id, customer_id, notes, status, approval_token, total, subtotal) VALUES ($1,$2,'Weekly mowing','sent',$3,80,80)`,
      [tenantA, customerA, token],
    );
    await saveProcessor({
      tenantId: tenantA,
      processor: "helcim",
      enabled: true,
      credentials: { apiToken: "helcim-test", verifierToken: Buffer.from("verifier-secret-bytes-123456").toString("base64") },
      bankDiscountType: "percent",
      bankDiscountAmount: 2,
    });
  });

  afterAll(async () => {
    setProcessorFetch(null);
    delete process.env.PAYMENT_PROCESSOR_MOCK;
  });

  it("requires the authorization checkbox before autopay or prepay", async () => {
    const denied = await request(app).post(`/public/estimates/${token}/autopay-consent`).send({ authorizationAccepted: false, purpose: "autopay" });
    expect(denied.status).toBe(400);
  });

  it("records consent and opens a mocked Helcim checkout without storing full numbers", async () => {
    const wording = await request(app).get(`/public/estimates/${token}/autopay`);
    expect(wording.status).toBe(200);
    expect(wording.body.wording).toContain("Weekly mowing");
    expect(wording.body.wording).toContain("Bank account is the preferred option");
    const started = await request(app).post(`/public/estimates/${token}/autopay-consent`).send({
      authorizationAccepted: true, purpose: "prepay", methodPreference: "bank", wording: wording.body.wording,
    });
    expect(started.status).toBe(200);
    expect(started.body.checkoutUrl).toContain("/api/public/payments/mock-checkout/");
    const sessionId = started.body.sessionId as string;
    const saved = await request(app).post(`/public/payments/mock-checkout/${sessionId}`).type("form").send({ methodType: "bank", last4: "6789" });
    expect(saved.status).toBe(200);
    const autopay = await readCustomerAutopay(tenantA, customerA);
    expect(autopay.autopayOnFile).toBe(true);
    expect(autopay.autopayMethodType).toBe("bank");
    expect(autopay.autopayLast4).toBe("6789");
    expect(autopay.processorPaymentToken).toMatch(/^mock-tok-/);
    const staff = await request(app).get(`/customers/${customerA}/autopay`).set("x-tenant", String(tenantA)).set("x-user", String(ownerA));
    expect(staff.status).toBe(200);
    expect(staff.body.autopayOnFile).toBe(true);
    expect(staff.body.autopayLast4).toBe("6789");
    expect(JSON.stringify(staff.body)).not.toContain(autopay.processorPaymentToken);
    const other = await request(app).get(`/customers/${customerA}/autopay`).set("x-tenant", String(tenantB)).set("x-user", String(ownerB));
    expect(other.status).toBe(404);
  });

  it("keeps consent and change logs append-only", async () => {
    await expect(pool.query(`UPDATE customer_autopay_consents SET wording = 'changed' WHERE tenant_id = $1`, [tenantA])).rejects.toThrow(/append-only/);
    await expect(pool.query(`DELETE FROM customer_autopay_changes WHERE tenant_id = $1`, [tenantA])).rejects.toThrow(/append-only/);
  });

  it("lets only the owner add a custom processor after the risk acknowledgment", async () => {
    const office = (await pool.query<{ id: number }>(`INSERT INTO users (tenant_id, name, email, role) VALUES ($1,'Office',$2,'office_manager') RETURNING id`, [tenantA, `office-${tenantA}@example.test`])).rows[0]!.id;
    const blocked = await request(app).put("/payment-processors/custom").set("x-tenant", String(tenantA)).set("x-user", String(office)).send({
      enabled: true, riskAcknowledged: true, apiBase: "https://pay.example.test", apiKey: "k",
    });
    expect(blocked.status).toBe(403);
    const missing = await request(app).put("/payment-processors/custom").set("x-tenant", String(tenantA)).set("x-user", String(ownerA)).send({
      enabled: true, apiBase: "https://pay.example.test", apiKey: "k",
    });
    expect(missing.status).toBe(400);
    const saved = await request(app).put("/payment-processors/custom").set("x-tenant", String(tenantA)).set("x-user", String(ownerA)).send({
      enabled: true, riskAcknowledged: true, apiBase: "https://pay.example.test", apiKey: "secret-key", customName: "Local bank",
    });
    expect(saved.status).toBe(200);
    expect(saved.body.apiKeyMasked).toContain("••••");
    expect(JSON.stringify(saved.body)).not.toContain("secret-key");
  });

  it("verifies Helcim and Square webhook signatures and HelcimPay hashes", () => {
    const data = { cardToken: "tok", cardNumber: "5454545454", customerCode: "CST1" };
    const secret = "sample-secret";
    expect(verifyHelcimPayResponse(data, helcimPayHash(data, secret), secret)).toBe(true);
    expect(verifyHelcimPayResponse(data, "nope", secret)).toBe(false);
    const raw = Buffer.from('{"id":"1","type":"cardTransaction"}');
    const verifier = Buffer.from("verifier-secret-bytes-123456").toString("base64");
    const id = "msg_1";
    const timestamp = "1716412291";
    const signature = crypto.createHmac("sha256", Buffer.from(verifier, "base64")).update(`${id}.${timestamp}.`).update(raw).digest("base64");
    expect(verifyHelcimWebhook({ verifierToken: verifier }, raw, { "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` })).toBe(true);
    const squareBody = Buffer.from('{"type":"payment.updated"}');
    const url = "https://example.test/api/public/payments/square-webhook/1";
    const squareSig = crypto.createHmac("sha256", "sig-key").update(url + squareBody.toString("utf8")).digest("base64");
    expect(verifySquareWebhook({ webhookSignatureKey: "sig-key" }, squareBody, { "x-square-hmacsha256-signature": squareSig }, url)).toBe(true);
  });

  it("lets a company edit the authorization, bumps the version, and keeps past wording", async () => {
    const before = await request(app).get(`/public/estimates/${token}/autopay`);
    expect(before.body.version).toBe("autopay-v1");
    const original = before.body.wording as string;
    const loaded = await request(app).get("/autopay-agreement").set("x-tenant", String(tenantA)).set("x-user", String(ownerA));
    expect(loaded.status).toBe(200);
    expect(loaded.body.template).toContain("{{plan}}");
    expect(loaded.body.template).toContain("{{company}}");
    expect(loaded.body.preview).toContain("Weekly mowing");
    const other = await request(app).get("/autopay-agreement").set("x-tenant", String(tenantB)).set("x-user", String(ownerB));
    expect(other.body.version).toBe("autopay-v1");
    const custom = "I authorize {{company}} to charge {{method}} for {{plan}}. Amount {{amount}}. Frequency {{frequency}}. {{bankDiscount}} Cancel in the portal.";
    const preview = await request(app).post("/autopay-agreement/preview").set("x-tenant", String(tenantA)).set("x-user", String(ownerA)).send({ template: custom });
    expect(preview.body.preview).toContain("Autopay A");
    expect(preview.body.preview).toContain("card or bank account");
    const saved = await request(app).put("/autopay-agreement").set("x-tenant", String(tenantA)).set("x-user", String(ownerA)).send({ template: custom });
    expect(saved.status).toBe(200);
    expect(saved.body.version).toBe("autopay-v2");
    const after = await request(app).get(`/public/estimates/${token}/autopay`);
    expect(after.body.version).toBe("autopay-v2");
    expect(after.body.wording).toContain("Cancel in the portal.");
    expect(after.body.wording).not.toBe(original);
    const kept = await pool.query<{ wording: string; agreement_version: string }>(
      `SELECT wording, agreement_version FROM customer_autopay_consents WHERE tenant_id = $1 ORDER BY id ASC LIMIT 1`,
      [tenantA],
    );
    expect(kept.rows[0]?.wording).toBe(original);
    expect(kept.rows[0]?.agreement_version).toBe("autopay-v1");
    const stillOther = await request(app).get("/autopay-agreement").set("x-tenant", String(tenantB)).set("x-user", String(ownerB));
    expect(stillOther.body.template).toBe(loaded.body.defaultTemplate);
    const reset = await request(app).post("/autopay-agreement/reset").set("x-tenant", String(tenantA)).set("x-user", String(ownerA));
    expect(reset.body.version).toBe("autopay-v3");
    expect(reset.body.isDefault).toBe(true);
    const restored = await request(app).get(`/public/estimates/${token}/autopay`);
    expect(restored.body.wording).toBe(original);
  });

  it("never presents processor tokens on the bookkeeper view", async () => {
    const view = presentAutopay(await readCustomerAutopay(tenantA, customerA));
    expect(view).not.toHaveProperty("processorPaymentToken");
    expect(view.autopayLast4).toBe("6789");
  });
});
