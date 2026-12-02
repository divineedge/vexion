import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
const fixture=vi.hoisted(()=>({connection:null as any}));
vi.mock("@workspace/db",async original=>{
  const module=await original<typeof import("@workspace/db")>();
  return {...module,db:new Proxy(module.db,{get(target,key){const current=fixture.connection??target,value=current[key];return typeof value==="function"?value.bind(current):value;}})};
});
import { db, pool, tenantsTable, customersTable, jobsTable, invoicesTable, customerCreditsTable, estimatesTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { paymentGuardedJobInsert, resolvePaymentPolicy, emptyPaymentPolicy } from "./paymentPolicy";
import { creditedInvoiceInsert, invoiceBalance } from "./customerCredit";
describe("payment requirements", () => {
  const connect=()=>pool.connect();
  let client:Awaited<ReturnType<typeof connect>>,savepoint=0;
  beforeAll(async()=>{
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
    const [job] = await paymentGuardedJobInsert(db).values({ ...input, title:"Acknowledged no card" }).returning();
    expect(job.status).toBe("scheduled");
    expect(job.customerId).toBe(customer.id);
    await db.execute(sql`UPDATE customers SET payment_policy='{"requirePrepay":true,"requireCard":true}'::jsonb WHERE id=${customer.id}`);
    const [prepaid] = await paymentGuardedJobInsert(db).values({ ...input, title:"Acknowledged and unpaid" }).returning();
    expect(prepaid.status).toBe("scheduled");
    expect(prepaid.invoiceId).toBeNull();
    expect(await db.select().from(jobsTable).where(eq(jobsTable.tenantId, tenant.id))).toHaveLength(2);
  });
  it("saves the schedule dialog acknowledgment on the job insert and still blocks a bank account or expired card", async () => {
    const [tenant] = await db.insert(tenantsTable).values({ name:"QA schedule dialog ack", taxRate:0 }).returning();
    const [customer] = await db.insert(customersTable).values({ tenantId:tenant.id, name:"Dialog ack", email:"", phone:"" }).returning();
    await db.execute(sql`UPDATE customers SET payment_policy='{"requireCard":true}'::jsonb WHERE id=${customer.id}`);
    const input = { tenantId:tenant.id, customerId:customer.id, title:"Schedule Anyway", scheduledAt:new Date(), totalAmount:40, status:"scheduled" as const };
    await expect(paymentGuardedJobInsert(db).values(input)).rejects.toThrow("saved credit card");
    const [job] = await paymentGuardedJobInsert(db, { acknowledgeNoCard: true }).values(input).returning();
    expect(job.status).toBe("scheduled");
    const [saved] = await db.select({ silenced: customersTable.noCardAlertSilenced, method: customersTable.stripeDefaultPaymentMethodId }).from(customersTable).where(eq(customersTable.id, customer.id));
    expect(saved.silenced).toBe(true);
    expect(saved.method).toBeNull();
    await db.update(customersTable).set({ noCardAlertSilenced: false, stripeDefaultPaymentMethodId: "pm_bank_dialog", stripeDefaultPaymentMethodType: "us_bank_account" }).where(eq(customersTable.id, customer.id));
    await expect(paymentGuardedJobInsert(db, { acknowledgeNoCard: true }).values({ ...input, title: "Bank still blocked" })).rejects.toThrow("saved credit card");
    const [bank] = await db.select({ silenced: customersTable.noCardAlertSilenced }).from(customersTable).where(eq(customersTable.id, customer.id));
    expect(bank.silenced).toBe(false);
    await db.update(customersTable).set({ stripeDefaultPaymentMethodId: "pm_expired_dialog", stripeDefaultPaymentMethodType: "card", cardExpiresAt: "2000-01-01", noCardAlertSilenced: false }).where(eq(customersTable.id, customer.id));
    await expect(paymentGuardedJobInsert(db, { acknowledgeNoCard: true }).values({ ...input, title: "Expired still blocked" })).rejects.toThrow("saved credit card");
    await db.execute(sql`UPDATE customers SET payment_policy='{"requirePrepay":true,"requireCard":true}'::jsonb, stripe_default_payment_method_id=NULL, stripe_default_payment_method_type='card', card_expires_at=NULL, no_card_alert_silenced=false WHERE id=${customer.id}`);
    const [scheduled] = await paymentGuardedJobInsert(db, { acknowledgeNoCard: true }).values({ ...input, title: "Prepay does not block" }).returning();
    expect(scheduled.status).toBe("scheduled");
    expect(scheduled.totalAmount).toBe(40);
    const [savedAck] = await db.select({ silenced: customersTable.noCardAlertSilenced }).from(customersTable).where(eq(customersTable.id, customer.id));
    expect(savedAck.silenced).toBe(true);
    expect(await db.select().from(jobsTable).where(eq(jobsTable.tenantId, tenant.id))).toHaveLength(2);
  });
});
