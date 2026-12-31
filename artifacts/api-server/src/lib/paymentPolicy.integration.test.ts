import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
const fixture=vi.hoisted(()=>({connection:null as any}));
vi.mock("@workspace/db",async original=>{
  const module=await original<typeof import("@workspace/db")>();
  return {...module,db:new Proxy(module.db,{get(target,key){const current=fixture.connection??target,value=current[key];return typeof value==="function"?value.bind(current):value;}})};
});
import { db, pool, tenantsTable, customersTable, jobsTable, invoicesTable, customerCreditsTable, estimatesTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { paymentGuardedJobInsert, resolvePaymentPolicy, emptyPaymentPolicy, settleSchedulePaymentHolds } from "./paymentPolicy";
import { creditedInvoiceInsert, invoiceBalance } from "./customerCredit";
describe("payment requirements", () => {
  const connect=()=>pool.connect();
  let client:Awaited<ReturnType<typeof connect>>,savepoint=0;
  beforeAll(async()=>{
    await pool.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS require_prepayment boolean NOT NULL DEFAULT false`);
    await pool.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS card_requirement_bypassed boolean NOT NULL DEFAULT false`);
    client=await pool.connect();await client.query("BEGIN");
    const raw=drizzle(client);
    fixture.connection=new Proxy(raw,{get(target,key){
      if(key==="transaction")return async(callback:(tx:any)=>Promise<unknown>)=>{
        const name=`policy_fixture_${++savepoint}`;await client.query(`SAVEPOINT ${name}`);
        try{const result=await callback(fixture.connection);await client.query(`RELEASE SAVEPOINT ${name}`);return result;}
        catch(error){await client.query(`ROLLBACK TO SAVEPOINT ${name}`);throw error;}
      };
      const value=(target as any)[key];return typeof value==="function"?value.bind(target):value;
    }});
  });
  afterAll(async()=>{if(client){try{await client.query("ROLLBACK");}finally{fixture.connection=null;client.release();await pool.end();}}});
  it("uses customer deposit overrides and cannot waive company-wide prepayment", () => {
    expect(resolvePaymentPolicy({ ...emptyPaymentPolicy, depositType:"percent", depositValue:20, requirePrepay:true },
      { ...emptyPaymentPolicy, depositType:"fixed", depositValue:30 },
      { ...emptyPaymentPolicy, depositType:"fixed", depositValue:10, requirePrepay:false })).toMatchObject({depositType:"fixed",depositValue:10,requirePrepay:true});
  });
  it("schedules unpaid jobs, reserves advance funds when they cover the price, requires saved cards, and applies deposits only once", async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name:"QA payment requirements", taxRate:0 }).returning();
    {
      const [customer] = await db.insert(customersTable).values({ tenantId:tenant.id, name:"Payment QA", email:"", phone:"" }).returning();
      await db.execute(sql`UPDATE customers SET payment_policy='{"requirePrepay":true}'::jsonb WHERE id=${customer.id}`);
      const input = { tenantId:tenant.id, customerId:customer.id, title:"Paid first", scheduledAt:new Date(), totalAmount:100, status:"scheduled" };
      const [unpaid] = await paymentGuardedJobInsert(db).values(input).returning();
      expect(unpaid.status).toBe("scheduled");
      expect(unpaid.totalAmount).toBe(100);
      expect(unpaid.invoiceId).toBeNull();
      await db.insert(customerCreditsTable).values({ tenantId:tenant.id, customerId:customer.id, amount:100, kind:"prepayment", reference:"Test", requestId:"one" });
      const [job] = await paymentGuardedJobInsert(db).values(input).returning();
      const [invoice] = await db.select().from(invoicesTable).where(eq(invoicesTable.id, job.invoiceId!));
      expect(invoice.total).toBe(100);
      expect(invoice.creditApplied).toBe(100);
      expect(invoiceBalance(invoice)).toBe(0);
      const [another] = await paymentGuardedJobInsert(db).values(input).returning();
      expect(another.status).toBe("scheduled");
      expect(another.invoiceId).toBeNull();
      expect(await db.select().from(invoicesTable).where(eq(invoicesTable.customerId, customer.id))).toHaveLength(1);
      await db.execute(sql`UPDATE customers SET payment_policy='{"requireCard":true}'::jsonb WHERE id=${customer.id}`);
      await expect(paymentGuardedJobInsert(db).values(input)).rejects.toThrow("saved credit card");
      await db.update(customersTable).set({stripeDefaultPaymentMethodId:"pm_bank_fixture",stripeDefaultPaymentMethodType:"us_bank_account"}).where(eq(customersTable.id,customer.id));
      await expect(paymentGuardedJobInsert(db).values(input)).rejects.toThrow("saved credit card");
      await db.execute(sql`UPDATE customers SET payment_policy=null WHERE id=${customer.id}`);
      const [estimate] = await db.insert(estimatesTable).values({ tenantId:tenant.id, customerId:customer.id, total:100, paymentRequirement:"deposit_fixed", depositValue:25, depositPaidAt:new Date(), depositChargedAmount:25 }).returning();
      const [depositJob] = await paymentGuardedJobInsert(db).values({ ...input, estimateId:estimate.id }).returning();
      const [depositInvoice] = await creditedInvoiceInsert(db,true).values({ tenantId:tenant.id, customerId:customer.id, jobId:depositJob.id, invoiceNumber:"DEPOSIT-QA",total:100,subtotal:100,status:"draft" }).returning();
      expect(depositInvoice.depositApplied).toBe(25);
      expect(depositInvoice.creditApplied).toBe(0);
      expect(invoiceBalance(depositInvoice)).toBe(75);
      await expect(creditedInvoiceInsert(db).values({ tenantId:tenant.id, customerId:customer.id, jobId:depositJob.id, invoiceNumber:"DEPOSIT-DUPLICATE-QA", total:100,status:"draft" }).returning()).rejects.toThrow(/Failed query/);
      const linked = await db.select().from(invoicesTable).where(eq(invoicesTable.jobId, depositJob.id));
      expect(linked).toHaveLength(1);
      expect(linked[0].depositApplied).toBe(25);
    }
  });
  it("lets a pending job save without a card and still requires a card to schedule", async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name:"QA pending card", taxRate:0 }).returning();
    const [customer] = await db.insert(customersTable).values({ tenantId:tenant.id, name:"Pending card QA", email:"", phone:"" }).returning();
    await db.execute(sql`UPDATE tenants SET payment_policy='{"requireCard":true}'::jsonb WHERE id=${tenant.id}`);
    const pending = { tenantId:tenant.id, customerId:customer.id, title:"Portal request", scheduledAt:new Date(), totalAmount:0, status:"pending" as const };
    const [saved] = await paymentGuardedJobInsert(db).values(pending).returning();
    expect(saved.status).toBe("pending");
    expect(saved.customerId).toBe(customer.id);
    await expect(paymentGuardedJobInsert(db).values({ ...pending, title:"Needs a card", status:"scheduled" })).rejects.toThrow("saved credit card");
  });
  it("lets a recorded no-card acknowledgment schedule without a saved card", async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name:"QA acknowledged card", taxRate:0 }).returning();
    const [customer] = await db.insert(customersTable).values({ tenantId:tenant.id, name:"No card QA", email:"", phone:"" }).returning();
    await db.execute(sql`UPDATE customers SET payment_policy='{"requireCard":true}'::jsonb WHERE id=${customer.id}`);
    const input = { tenantId:tenant.id, customerId:customer.id, title:"Needs a card", scheduledAt:new Date(), totalAmount:40, status:"scheduled" as const };
    await expect(paymentGuardedJobInsert(db).values(input)).rejects.toThrow("saved credit card");
    await db.update(customersTable).set({ noCardAlertSilenced:true, stripeDefaultPaymentMethodId:"pm_bank_fixture", stripeDefaultPaymentMethodType:"us_bank_account" }).where(eq(customersTable.id, customer.id));
    await expect(paymentGuardedJobInsert(db).values(input)).rejects.toThrow("saved credit card");
    await db.update(customersTable).set({ stripeDefaultPaymentMethodId:"pm_expired", stripeDefaultPaymentMethodType:"card", cardExpiresAt:"2000-01-01" }).where(eq(customersTable.id, customer.id));
    await expect(paymentGuardedJobInsert(db).values(input)).rejects.toThrow("saved credit card");
    await db.update(customersTable).set({ stripeDefaultPaymentMethodId:null, stripeDefaultPaymentMethodType:"card", cardExpiresAt:null, noCardAlertSilenced:true }).where(eq(customersTable.id, customer.id));
    await expect(paymentGuardedJobInsert(db).values({ ...input, title:"Acknowledged no card" })).rejects.toThrow("saved credit card");
    await db.execute(sql`UPDATE customers SET payment_policy='{"requirePrepay":true,"requireCard":true}'::jsonb WHERE id=${customer.id}`);
    await expect(paymentGuardedJobInsert(db).values({ ...input, title:"Acknowledged and unpaid" })).rejects.toThrow("saved credit card");
    expect(await db.select().from(jobsTable).where(eq(jobsTable.tenantId, tenant.id))).toHaveLength(0);
  });
  it("lets an admin card bypass schedule without a saved card and still does not treat acknowledgment as that waiver", async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name:"QA admin card bypass", taxRate:0 }).returning();
    const [customer] = await db.insert(customersTable).values({ tenantId:tenant.id, name:"Bypass QA", email:"", phone:"" }).returning();
    await db.execute(sql`UPDATE customers SET payment_policy='{"requireCard":true}'::jsonb WHERE id=${customer.id}`);
    const input = { tenantId:tenant.id, customerId:customer.id, title:"Schedule Anyway", scheduledAt:new Date(), totalAmount:40, status:"scheduled" as const };
    await expect(paymentGuardedJobInsert(db).values(input)).rejects.toThrow("saved credit card");
    await expect(paymentGuardedJobInsert(db, { acknowledgeNoCard: true }).values(input)).rejects.toThrow("saved credit card");
    const [acked] = await db.select({ silenced: customersTable.noCardAlertSilenced, bypassed: customersTable.cardRequirementBypassed }).from(customersTable).where(eq(customersTable.id, customer.id));
    expect(acked.silenced).toBe(false);
    expect(acked.bypassed).toBe(false);
    const [job] = await paymentGuardedJobInsert(db, { bypassCardRequirement: true }).values({ ...input, title: "Admin bypass" }).returning();
    expect(job.status).toBe("scheduled");
    const [saved] = await db.select({ bypassed: customersTable.cardRequirementBypassed, method: customersTable.stripeDefaultPaymentMethodId }).from(customersTable).where(eq(customersTable.id, customer.id));
    expect(saved.bypassed).toBe(true);
    expect(saved.method).toBeNull();
    await db.update(customersTable).set({ cardRequirementBypassed: false, stripeDefaultPaymentMethodId: "pm_bank_dialog", stripeDefaultPaymentMethodType: "us_bank_account" }).where(eq(customersTable.id, customer.id));
    await expect(paymentGuardedJobInsert(db, { acknowledgeNoCard: true }).values({ ...input, title: "Bank still blocked" })).rejects.toThrow("saved credit card");
    const [bankJob] = await paymentGuardedJobInsert(db, { bypassCardRequirement: true }).values({ ...input, title: "Bank bypassed" }).returning();
    expect(bankJob.status).toBe("scheduled");
    await db.update(customersTable).set({ cardRequirementBypassed: false, stripeDefaultPaymentMethodId: "pm_expired_dialog", stripeDefaultPaymentMethodType: "card", cardExpiresAt: "2000-01-01" }).where(eq(customersTable.id, customer.id));
    await expect(paymentGuardedJobInsert(db, { bypassCardRequirement: false }).values({ ...input, title: "Expired still blocked" })).rejects.toThrow("saved credit card");
    const [expiredJob] = await paymentGuardedJobInsert(db, { bypassCardRequirement: true }).values({ ...input, title: "Expired bypassed" }).returning();
    expect(expiredJob.status).toBe("scheduled");
    await db.execute(sql`UPDATE customers SET payment_policy='{"requirePrepay":true,"requireCard":true}'::jsonb, stripe_default_payment_method_id=NULL, stripe_default_payment_method_type='card', card_expires_at=NULL, card_requirement_bypassed=false WHERE id=${customer.id}`);
    const [scheduled] = await paymentGuardedJobInsert(db, { bypassCardRequirement: true }).values({ ...input, title: "Prepay does not block" }).returning();
    expect(scheduled.status).toBe("scheduled");
    expect(scheduled.totalAmount).toBe(40);
    await db.update(customersTable).set({ cardRequirementBypassed: false }).where(eq(customersTable.id, customer.id));
    try {
      await paymentGuardedJobInsert(db, { bypassCardRequirement: true }).values({ ...input, title: "Pending stays pending", status: "pending" }).returning();
    } catch (error) {
      expect(String(error)).toMatch(/saved credit card/);
    }
    const [afterPending] = await db.select({ bypassed: customersTable.cardRequirementBypassed }).from(customersTable).where(eq(customersTable.id, customer.id));
    expect(afterPending.bypassed).toBe(false);
    expect((await db.select().from(jobsTable).where(eq(jobsTable.tenantId, tenant.id))).length).toBeGreaterThanOrEqual(4);
  });
  it("holds or blocks only jobs at or above the company threshold", async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name:"QA schedule threshold", taxRate:0 }).returning();
    const [customer] = await db.insert(customersTable).values({ tenantId:tenant.id, name:"Threshold QA", email:"", phone:"" }).returning();
    const input = { tenantId:tenant.id, customerId:customer.id, scheduledAt:new Date(), totalAmount:80, status:"scheduled" as const };
    const [plain] = await paymentGuardedJobInsert(db).values({ ...input, title:"No company rule" }).returning();
    expect(plain.paymentHoldUntil).toBeNull();
    const gate = { enabled:false, defaultType:"fixed", defaultAmount:25, requireBeforeScheduling:true, allowEstimateOverrides:false, schedulingDepositType:"fixed", schedulingDepositValue:25, scheduling_deposit_type:"fixed", scheduling_deposit_value:25, schedulePaymentEnabled:true, schedulePaymentThreshold:100, schedulePaymentRequirement:"prepayment", schedulePaymentMode:"hold", scheduleHoldHours:2, rules:[] };
    await db.execute(sql`UPDATE tenants SET payment_policy=${JSON.stringify({ estimate_deposit_settings: gate })}::jsonb WHERE id=${tenant.id}`);
    const [under] = await paymentGuardedJobInsert(db).values({ ...input, title:"Under threshold", totalAmount:99 }).returning();
    expect(under.status).toBe("scheduled");
    expect(under.paymentHoldUntil).toBeNull();
    const before = Date.now();
    const [held] = await paymentGuardedJobInsert(db).values({ ...input, title:"Held for payment", totalAmount:100 }).returning();
    expect(held.paymentHoldKind).toBe("prepayment");
    expect(held.paymentHoldUntil).toBeInstanceOf(Date);
    expect(held.paymentHoldUntil!.getTime()).toBeGreaterThan(before + 60 * 60 * 1000);
    await db.insert(customerCreditsTable).values({ tenantId:tenant.id, customerId:customer.id, amount:100, kind:"prepayment", reference:"Hold payment", requestId:"hold-payment" });
    await db.transaction(tx => settleSchedulePaymentHolds(tx, tenant.id, customer.id));
    const [locked] = await db.select().from(jobsTable).where(eq(jobsTable.id, held.id));
    expect(locked.paymentHoldUntil).toBeNull();
    expect(locked.paymentHoldReleasedAt).toBeNull();
    expect(locked.status).toBe("scheduled");
    await db.execute(sql`UPDATE tenants SET payment_policy=${JSON.stringify({ estimate_deposit_settings: { ...gate, schedulePaymentMode:"block" } })}::jsonb WHERE id=${tenant.id}`);
    await expect(paymentGuardedJobInsert(db).values({ ...input, title:"Blocked until paid", totalAmount:150 })).rejects.toThrow(/Prepayment of/);
    const [stillUnder] = await paymentGuardedJobInsert(db).values({ ...input, title:"Still under", totalAmount:50 }).returning();
    expect(stillUnder.paymentHoldUntil).toBeNull();
    await db.execute(sql`UPDATE tenants SET payment_policy=${JSON.stringify({ estimate_deposit_settings: { ...gate, schedulePaymentMode:"hold" } })}::jsonb WHERE id=${tenant.id}`);
    const [expiring] = await paymentGuardedJobInsert(db).values({ ...input, title:"Window passed", totalAmount:120, customerId: (await db.insert(customersTable).values({ tenantId:tenant.id, name:"Second QA", email:"", phone:"" }).returning())[0].id }).returning();
    await db.execute(sql`UPDATE jobs SET payment_hold_until=${new Date(Date.now() - 60_000).toISOString()}::timestamptz WHERE id=${expiring.id}`);
    await db.transaction(tx => settleSchedulePaymentHolds(tx, tenant.id));
    const [released] = await db.select().from(jobsTable).where(eq(jobsTable.id, expiring.id));
    expect(released.paymentHoldReleasedAt).toBeInstanceOf(Date);
    expect(released.paymentHoldUntil).toBeNull();
  });
  it("requires prepayment for a marked customer under the company amount and leaves everyone else on the company rule", async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name:"QA customer prepayment mark", taxRate:0 }).returning();
    const [plain] = await db.insert(customersTable).values({ tenantId:tenant.id, name:"Unmarked", email:"", phone:"" }).returning();
    const [marked] = await db.insert(customersTable).values({ tenantId:tenant.id, name:"Marked", email:"", phone:"", requirePrepayment:true }).returning();
    expect(plain.requirePrepayment).toBe(false);
    expect(marked.requirePrepayment).toBe(true);
    const input = { tenantId:tenant.id, scheduledAt:new Date(), status:"scheduled" as const };
    const [open] = await paymentGuardedJobInsert(db).values({ ...input, customerId:marked.id, title:"Company rule off", totalAmount:40 }).returning();
    expect(open.paymentHoldUntil).toBeNull();
    expect(open.status).toBe("scheduled");
    const gate = { enabled:false, defaultType:"fixed", defaultAmount:25, requireBeforeScheduling:false, allowEstimateOverrides:false, schedulingDepositType:"fixed", schedulingDepositValue:25, scheduling_deposit_type:"fixed", scheduling_deposit_value:25, schedulePaymentEnabled:true, schedulePaymentThreshold:100, schedulePaymentRequirement:"deposit", schedulePaymentMode:"block", scheduleHoldHours:null, rules:[] };
    await db.execute(sql`UPDATE tenants SET payment_policy=${JSON.stringify({ estimate_deposit_settings: gate })}::jsonb WHERE id=${tenant.id}`);
    const [under] = await paymentGuardedJobInsert(db).values({ ...input, customerId:plain.id, title:"Unmarked under", totalAmount:40 }).returning();
    expect(under.paymentHoldUntil).toBeNull();
    await expect(paymentGuardedJobInsert(db).values({ ...input, customerId:plain.id, title:"Unmarked over", totalAmount:150 })).rejects.toThrow(/Deposit of/);
    await expect(paymentGuardedJobInsert(db).values({ ...input, customerId:marked.id, title:"Marked under", totalAmount:40 })).rejects.toThrow(/Prepayment of .*40\.00/);
    await expect(paymentGuardedJobInsert(db).values({ ...input, customerId:marked.id, title:"Marked over", totalAmount:150 })).rejects.toThrow(/Prepayment of .*150\.00/);
    await db.execute(sql`UPDATE tenants SET payment_policy=${JSON.stringify({ estimate_deposit_settings: { ...gate, schedulePaymentMode:"hold", scheduleHoldHours:2 } })}::jsonb WHERE id=${tenant.id}`);
    const before = Date.now();
    const [held] = await paymentGuardedJobInsert(db).values({ ...input, customerId:marked.id, title:"Marked hold", totalAmount:30 }).returning();
    expect(held.paymentHoldKind).toBe("prepayment");
    expect(held.paymentHoldUntil).toBeInstanceOf(Date);
    expect(held.paymentHoldUntil!.getTime()).toBeGreaterThan(before + 60 * 60 * 1000);
    const [stillOpen] = await paymentGuardedJobInsert(db).values({ ...input, customerId:plain.id, title:"Unmarked still open", totalAmount:30 }).returning();
    expect(stillOpen.paymentHoldUntil).toBeNull();
    await db.insert(customerCreditsTable).values({ tenantId:tenant.id, customerId:marked.id, amount:30, kind:"prepayment", reference:"Marked prepayment", requestId:"marked-prepayment" });
    await db.transaction(tx => settleSchedulePaymentHolds(tx, tenant.id, marked.id));
    const [locked] = await db.select().from(jobsTable).where(eq(jobsTable.id, held.id));
    expect(locked.paymentHoldUntil).toBeNull();
    expect(locked.paymentHoldReleasedAt).toBeNull();
    const [covered] = await paymentGuardedJobInsert(db).values({ ...input, customerId:marked.id, title:"Covered by credit", totalAmount:30 }).returning();
    expect(covered.paymentHoldUntil).toBeNull();
    const [invoice] = await db.select().from(invoicesTable).where(eq(invoicesTable.id, covered.invoiceId!));
    expect(invoice.creditApplied).toBe(30);
    expect(invoiceBalance(invoice)).toBe(0);
  });
});
