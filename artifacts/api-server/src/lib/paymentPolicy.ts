import { db, tenantsTable, servicesTable, customersTable, jobsTable, estimatesTable, invoicesTable } from "@workspace/db";
import { and, eq, sql, inArray } from "drizzle-orm";
import { depositInvoiceSatisfied, depositRequiredBeforeSchedulingMessage, firstMatchingDepositRule, hasStoredEstimateDepositSettings, prepaymentRequiredBeforeSchedulingMessage, readEstimateDepositSettings, schedulePaymentDecision, validateDepositRules, type DepositRule, type SchedulePaymentDecision } from "./companyDepositRules";
import { creditBalance, creditedInvoiceInsert, invoiceBalance } from "./customerCredit";
import { enforceCrewCapacity,type CapacityApproval } from "./crewCapacity";
import { invoiceDocumentDefaults } from "./invoiceDocumentDefaults";
import { randomUUID } from "node:crypto";
import { promoteLeadAfterAcceptedWork } from "./leadRelationship";
import { logger } from "./logger";
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type PaymentPolicy = { depositType: "none" | "fixed" | "percent" | "full" | null; depositValue: number | null; requirePrepay: boolean | null; requireCard: boolean | null };
export const emptyPaymentPolicy: PaymentPolicy = { depositType: null, depositValue: null, requirePrepay: null, requireCard: null };
export function normalizePaymentPolicy(value: unknown): PaymentPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...emptyPaymentPolicy };
  const p = value as Partial<PaymentPolicy>;
  return { depositType: p.depositType ?? null, depositValue: p.depositValue ?? null, requirePrepay: p.requirePrepay ?? null, requireCard: p.requireCard ?? null };
}
export function resolvePaymentPolicy(company: PaymentPolicy, service: PaymentPolicy, customer: PaymentPolicy): PaymentPolicy {
  const deposit = [customer, service, company].find(p => p.depositType !== null);
  return { depositType: deposit?.depositType ?? "none", depositValue: deposit?.depositValue ?? null,
    requirePrepay: company.requirePrepay === true || (customer.requirePrepay ?? service.requirePrepay ?? false),
    requireCard: company.requireCard === true || (customer.requireCard ?? service.requireCard ?? false) };
}
export async function effectivePaymentPolicy(tx: Tx | typeof db, tenantId: number, customerId?: number | null, serviceId?: number | null,
  context?: { total?: number; subtotal?: number; serviceIds?: number[] }) {
  const [company] = await tx.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  const [customer] = customerId ? await tx.select().from(customersTable).where(and(eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId))) : [];
  const serviceIds = [...new Set([...(context?.serviceIds ?? []), ...(serviceId ? [serviceId] : [])])].filter(id => Number.isInteger(id) && id > 0);
  const services = serviceIds.length ? await tx.select().from(servicesTable).where(and(inArray(servicesTable.id, serviceIds), eq(servicesTable.tenantId, tenantId))) : [];
  const raw = company?.paymentPolicy as (PaymentPolicy & { depositRules?: DepositRule[] }) | null;
  const depositSettings = readEstimateDepositSettings(raw);
  const storedDepositSettings = hasStoredEstimateDepositSettings(raw);
  const rules = storedDepositSettings
    ? (depositSettings.enabled && depositSettings.allowEstimateOverrides ? depositSettings.rules : [])
    : raw?.depositRules ?? [];
  const ruleError = validateDepositRules(rules);
  if (ruleError) throw new Error(`Company deposit rules need correction: ${ruleError}`);
  const total = context?.total ?? (context?.subtotal !== undefined ? context.subtotal * (1 + (company?.taxRate ?? 0) / 100) : undefined);
  const matchedRule = firstMatchingDepositRule(rules, total, services.map(service => service.id));
  const companyPolicy = normalizePaymentPolicy(raw);
  if (storedDepositSettings) {
    companyPolicy.depositType = depositSettings.enabled ? depositSettings.defaultType : "none";
    companyPolicy.depositValue = depositSettings.enabled ? depositSettings.defaultAmount : null;
  }
  if (matchedRule) { companyPolicy.depositType = matchedRule.depositType; companyPolicy.depositValue = matchedRule.depositValue; }
  const servicePolicies = services.map(service => normalizePaymentPolicy(service.paymentPolicy));
  const amount = (policy: PaymentPolicy) => policy.depositType === "full" ? total ?? 1 : policy.depositType === "percent"
    ? (total ?? 1) * (policy.depositValue ?? 0) / 100 : policy.depositType === "fixed" ? policy.depositValue ?? 0 : 0;
  const servicePolicy = servicePolicies.filter(policy => policy.depositType !== null).sort((a, b) => amount(b) - amount(a))[0] ?? { ...emptyPaymentPolicy };
  servicePolicy.requireCard = servicePolicies.some(policy => policy.requireCard === true) ? true : servicePolicies.some(policy => policy.requireCard === false) ? false : null;
  servicePolicy.requirePrepay = servicePolicies.some(policy => policy.requirePrepay === true) ? true : servicePolicies.some(policy => policy.requirePrepay === false) ? false : null;
  const customerPolicy = normalizePaymentPolicy(customer?.paymentPolicy);
  return { policy: resolvePaymentPolicy(companyPolicy, servicePolicy, customerPolicy), customer, company, matchedRule,
    depositConfigured: customerPolicy.depositType !== null || servicePolicy.depositType !== null || companyPolicy.depositType !== null };
}

/** Re-evaluate unpaid/open quotes against current rules; paid/accepted history stays fixed. */
export async function estimatePaymentTerms(tx: Tx | typeof db, estimate: typeof estimatesTable.$inferSelect,
  selection?: { total: number; lineItems: unknown[] }) {
  if (estimate.depositPaidAt || !["draft", "sent"].includes(estimate.status)) return estimate;
  const items = (selection?.lineItems ?? estimate.lineItems ?? []) as { serviceId?: number; isOptional?: boolean; acceptedByCustomer?: boolean }[];
  const total = selection?.total ?? estimate.total;
  const { policy, depositConfigured, company } = await effectivePaymentPolicy(tx, estimate.tenantId, estimate.customerId, null,
    { total, serviceIds: items.filter(item => !item.isOptional || item.acceptedByCustomer).map(item => item.serviceId!).filter(Boolean) });
  const depositSettings = readEstimateDepositSettings(company?.paymentPolicy);
  if (estimate.depositOverride && depositSettings.enabled && depositSettings.allowEstimateOverrides) return estimate;
  if (!depositConfigured && !policy.requirePrepay) return estimate;
  const paymentRequirement = policy.requirePrepay || policy.depositType === "full" ? "full" : policy.depositType === "fixed"
    ? "deposit_fixed" : policy.depositType === "percent" ? "deposit_pct" : "none";
  return { ...estimate, paymentRequirement: total > 0 ? paymentRequirement : "none",
    depositValue: paymentRequirement === "deposit_fixed" ? Math.min(policy.depositValue ?? 0, total)
      : paymentRequirement === "deposit_pct" ? policy.depositValue : null };
}
export class SchedulingPaymentError extends Error { status = 422; }
export type SchedulingPaymentResult = {
  reserveCredit: boolean;
  total: number;
  hold: { until: Date; kind: "deposit" | "prepayment"; amount: number } | null;
};

async function collectedDeposit(tx: Tx, tenantId: number, customerId: number, estimateId?: number | null) {
  if (!estimateId) return 0;
  const [estimate] = await tx.select().from(estimatesTable).where(and(eq(estimatesTable.id, estimateId), eq(estimatesTable.tenantId, tenantId), eq(estimatesTable.customerId, customerId)));
  let received = estimate?.depositPaidAt ? estimate.depositChargedAmount ?? 0 : 0;
  const depositInvoices = await tx.select().from(invoicesTable).where(and(eq(invoicesTable.tenantId, tenantId), eq(invoicesTable.depositEstimateId, estimateId), sql`${invoicesTable.status} NOT IN ('void','cancelled')`));
  const paidOnInvoice = depositInvoices.filter(invoice => depositInvoiceSatisfied(invoice)).reduce((sum, invoice) => sum + (invoice.total ?? 0), 0);
  return Math.max(received, paidOnInvoice);
}

/** Deposit uses estimate and deposit-invoice records. Prepayment uses the customer credit balance. */
async function collectedSchedulePayment(tx: Tx | typeof db, job: { tenantId: number; customerId: number; estimateId?: number | null; invoiceId?: number | null }, requirement: SchedulePaymentDecision["requirement"], amount: number) {
  const deposits = await collectedDeposit(tx, job.tenantId, job.customerId, job.estimateId);
  if (job.invoiceId) {
    const [invoice] = await tx.select().from(invoicesTable).where(and(eq(invoicesTable.id, job.invoiceId), eq(invoicesTable.tenantId, job.tenantId), eq(invoicesTable.customerId, job.customerId)));
    if (invoice && (invoice.status === "paid" || invoiceBalance(invoice) === 0 && ((invoice.creditApplied ?? 0) > 0 || (invoice.depositApplied ?? 0) > 0))) {
      return Math.max(deposits, invoice.total ?? 0);
    }
  }
  if (requirement === "prepayment") {
    const credits = await creditBalance(tx, job.tenantId, job.customerId);
    return Math.max(credits, deposits >= amount ? deposits : 0);
  }
  return deposits;
}

export async function schedulingPaymentCheck(tx: Tx, input: typeof jobsTable.$inferInsert): Promise<SchedulingPaymentResult> {
  const { policy, customer, company } = await effectivePaymentPolicy(tx, input.tenantId, input.customerId, input.serviceId, { subtotal: input.totalAmount ?? 0 });
  const confirmingSchedule = !input.status || input.status === "scheduled" || input.status === "in_progress";
  const depositSettings = readEstimateDepositSettings(company?.paymentPolicy);
  const decision = schedulePaymentDecision(depositSettings, input.totalAmount ?? 0, customer?.requirePrepayment === true);
  const gateApplies = confirmingSchedule && decision.applies;
  const none: SchedulingPaymentResult = { reserveCredit: false, total: 0, hold: null };
  if (!policy.requirePrepay && !policy.requireCard && policy.depositType === "none" && !input.estimateId && !gateApplies) return none;
  if (!customer) throw new SchedulingPaymentError("A customer is required before scheduling under this payment policy");
  await tx.select({ id: customersTable.id }).from(customersTable).where(eq(customersTable.id, customer.id)).for("update");
  const cardOnFile = !!customer.stripeDefaultPaymentMethodId;
  const savedCardInvalid = !cardOnFile
    || customer.stripeDefaultPaymentMethodType === "us_bank_account"
    || !!(customer.cardExpiresAt && customer.cardExpiresAt < new Date().toISOString().slice(0, 10));
  // Admin bypass is the scheduling waiver for a required card. A no-card acknowledgment
  // still silences the missing-card alert, and it does not waive a required card.
  // A bank account or an expired card still does not count unless an admin bypassed the requirement.
  // Card-on-file is a scheduling prerequisite. Pending portal requests and waitlist jobs are not scheduled yet.
  const cardRequirementBypassed = customer.cardRequirementBypassed === true;
  if (confirmingSchedule && policy.requireCard && !cardRequirementBypassed && savedCardInvalid) {
    throw new SchedulingPaymentError("A valid saved credit card is required on this customer's account before scheduling");
  }
  const total = Math.round((input.totalAmount ?? 0) * (1 + (company?.taxRate ?? 0) / 100) * 100) / 100;
  const depositReceived = await collectedDeposit(tx, input.tenantId, customer.id, input.estimateId);
  const invoices = await tx.select().from(invoicesTable).where(and(eq(invoicesTable.tenantId, input.tenantId),
    input.invoiceId ? eq(invoicesTable.id, input.invoiceId) : input.planId ? eq(invoicesTable.planId, input.planId) : sql`false`));
  if (invoices.some(invoice => invoice.customerId === customer.id &&
    (!input.planId || invoice.planPeriodStart && invoice.planPeriodEnd &&
      new Date(input.scheduledAt!) >= invoice.planPeriodStart && new Date(input.scheduledAt!) < invoice.planPeriodEnd) &&
    (input.planId || invoice.total >= total) &&
    (invoice.status === "paid" || invoiceBalance(invoice) === 0 && (invoice.creditApplied > 0 || invoice.depositApplied > 0)))) return { reserveCredit: false, total, hold: null };
  if (input.planId && policy.requirePrepay) {
    throw new SchedulingPaymentError("The plan invoice covering this visit must be paid before scheduling. Older paid plan periods do not cover a new period");
  }
  // A prepayment flag on its own does not block. Money already on the account is reserved. Anything still due stays unpaid.
  if (!gateApplies && policy.requirePrepay && total > 0) {
    const available = await creditBalance(tx, input.tenantId, customer.id);
    if (Math.round((available + depositReceived) * 100) >= Math.round(total * 100)) return { reserveCredit: true, total, hold: null };
  }
  if (!gateApplies) return { reserveCredit: false, total, hold: null };
  if (decision.needsPrice) throw new SchedulingPaymentError("Set a positive job price before scheduling. A percentage deposit is required.");
  const collected = await collectedSchedulePayment(tx, { tenantId: input.tenantId, customerId: customer.id, estimateId: input.estimateId, invoiceId: input.invoiceId }, decision.requirement, decision.amount);
  if (Math.round(collected * 100) >= Math.round(decision.amount * 100)) {
    return { reserveCredit: decision.requirement === "prepayment", total: decision.requirement === "prepayment" ? decision.amount : total, hold: null };
  }
  if (decision.mode === "block") {
    throw new SchedulingPaymentError(decision.requirement === "prepayment"
      ? prepaymentRequiredBeforeSchedulingMessage(decision.amount)
      : depositRequiredBeforeSchedulingMessage(decision.amount));
  }
  const hours = decision.holdHours ?? 1;
  return { reserveCredit: false, total, hold: { until: new Date(Date.now() + hours * 3_600_000), kind: decision.requirement, amount: decision.amount } };
}
export type ScheduleDepositNotice = { message: string; amount: number; estimateId: number | null; invoiceId: number | null };

async function customerRequiresSchedulePrepayment(tx: Tx | typeof db, tenantId: number, customerId: number) {
  const [row] = await tx.select({ requirePrepayment: customersTable.requirePrepayment }).from(customersTable).where(and(eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId)));
  return row?.requirePrepayment === true;
}

async function customersRequiringSchedulePrepayment(tx: Tx | typeof db, tenantId: number, customerIds: Array<number | null | undefined>) {
  const ids = [...new Set(customerIds.filter((id): id is number => typeof id === "number" && id > 0))];
  if (!ids.length) return new Set<number>();
  const rows = await tx.select({ id: customersTable.id, requirePrepayment: customersTable.requirePrepayment }).from(customersTable).where(and(eq(customersTable.tenantId, tenantId), inArray(customersTable.id, ids)));
  return new Set(rows.filter(row => row.requirePrepayment === true).map(row => row.id));
}

export async function jobScheduleDepositWarning(tenantId: number, job: { status: string; totalAmount: number; customerId?: number | null; estimateId: number | null; invoiceId?: number | null; paymentHoldUntil?: Date | null; paymentHoldReleasedAt?: Date | null }): Promise<ScheduleDepositNotice | null> {
  if (["completed", "cancelled"].includes(job.status)) return null;
  const [company] = await db.select({ paymentPolicy: tenantsTable.paymentPolicy, taxRate: tenantsTable.taxRate }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  const settings = readEstimateDepositSettings(company?.paymentPolicy);
  const customerRequiresPrepayment = job.customerId ? await customerRequiresSchedulePrepayment(db, tenantId, job.customerId) : false;
  const decision = schedulePaymentDecision(settings, job.totalAmount ?? 0, customerRequiresPrepayment);
  if (!decision.applies || !job.customerId) return null;
  if (job.paymentHoldReleasedAt) {
    return { message: "The payment window passed. This time is open for another job.", amount: decision.amount, estimateId: job.estimateId, invoiceId: job.invoiceId ?? null };
  }
  const received = await collectedSchedulePayment(db, { tenantId, customerId: job.customerId, estimateId: job.estimateId, invoiceId: job.invoiceId }, decision.requirement, decision.amount);
  if (!decision.needsPrice && Math.round(received * 100) >= Math.round(decision.amount * 100)) return null;
  const money = decision.amount.toLocaleString("en-US", { style: "currency", currency: "USD" });
  const kind = decision.requirement === "prepayment" ? "Prepayment" : "Deposit";
  let invoiceId: number | null = job.invoiceId ?? null;
  if (job.estimateId) {
    const depositInvoices = await db.select().from(invoicesTable).where(and(eq(invoicesTable.tenantId, tenantId), eq(invoicesTable.depositEstimateId, job.estimateId), sql`${invoicesTable.status} NOT IN ('void','cancelled')`));
    invoiceId = depositInvoices.find(invoice => !depositInvoiceSatisfied(invoice) && invoiceBalance(invoice) > 0)?.id ?? invoiceId;
  }
  if (job.paymentHoldUntil && job.paymentHoldUntil.getTime() > Date.now()) {
    const until = job.paymentHoldUntil.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return { message: `${kind} of ${money} holds this time until ${until}. Payment locks it on the schedule. If it is missed, the time reopens.`, amount: decision.amount, estimateId: job.estimateId, invoiceId };
  }
  return { message: decision.requirement === "prepayment" ? prepaymentRequiredBeforeSchedulingMessage(decision.amount) : depositRequiredBeforeSchedulingMessage(decision.amount), amount: decision.amount, estimateId: job.estimateId, invoiceId };
}

/** Lock a hold once the existing deposit or prepayment record covers it, or reopen the time after the window. */
export async function settleSchedulePaymentHolds(tx: Tx, tenantId: number, customerId?: number | null) {
  const holds = await tx.select().from(jobsTable).where(and(
    eq(jobsTable.tenantId, tenantId),
    customerId ? eq(jobsTable.customerId, customerId) : sql`true`,
    sql`${jobsTable.paymentHoldReleasedAt} IS NULL`,
    sql`${jobsTable.paymentHoldUntil} IS NOT NULL`,
    sql`${jobsTable.status} NOT IN ('completed','cancelled')`,
  )).for("update");
  if (!holds.length) return;
  const [company] = await tx.select({ paymentPolicy: tenantsTable.paymentPolicy }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  const settings = readEstimateDepositSettings(company?.paymentPolicy);
  const marked = await customersRequiringSchedulePrepayment(tx, tenantId, holds.map(job => job.customerId));
  for (const job of holds) {
    const decision = schedulePaymentDecision(settings, job.totalAmount ?? 0, job.customerId != null && marked.has(job.customerId));
    const collected = job.customerId ? await collectedSchedulePayment(tx, job, decision.requirement, decision.amount) : 0;
    const paid = decision.applies && !decision.needsPrice && Math.round(collected * 100) >= Math.round(decision.amount * 100);
    const expired = !!job.paymentHoldUntil && job.paymentHoldUntil.getTime() <= Date.now();
    if (!decision.applies || paid) {
      await tx.update(jobsTable).set({ paymentHoldUntil: null, paymentHoldKind: null }).where(eq(jobsTable.id, job.id));
    } else if (expired) {
      await tx.update(jobsTable).set({ paymentHoldReleasedAt: new Date(), paymentHoldUntil: null }).where(eq(jobsTable.id, job.id));
    }
  }
}
export async function ensureScheduledJobPayment(tx: Tx, job: typeof jobsTable.$inferSelect) {
  const check = await schedulingPaymentCheck(tx, job);
  if (!check.reserveCredit) return job;
  const subtotal = job.totalAmount;
  const [invoice] = await creditedInvoiceInsert(tx, true).values({
    ...await invoiceDocumentDefaults(job.tenantId), tenantId: job.tenantId, customerId: job.customerId!,
    jobId: job.id, invoiceNumber: `INV-${randomUUID().slice(0,12)}`, status: "draft",
    subtotal, tax: check.total - subtotal, total: check.total,
    lineItems: [{ description: job.title, quantity: 1, unitPrice: subtotal, total: subtotal }],
  }).returning();
  if (invoiceBalance(invoice) > 0) throw new SchedulingPaymentError("Prepayment changed during scheduling; no job was scheduled");
  return { ...job, invoiceId: invoice.id };
}
type GuardedJobInsertOptions = CapacityApproval & { acknowledgeNoCard?: boolean; bypassCardRequirement?: boolean };

/** Schedule Anyway is the no-card acknowledgment. A saved bank account or card is left unchanged. */
export async function recordScheduleNoCardAcknowledgment(tx: Tx, tenantId: number, customerId: number) {
  await tx.update(customersTable).set({ noCardAlertSilenced: true }).where(and(
    eq(customersTable.id, customerId),
    eq(customersTable.tenantId, tenantId),
    sql`coalesce(${customersTable.stripeDefaultPaymentMethodId}, '') = ''`,
  ));
}

/** Admin scheduling waiver. Pending and waitlist inserts do not record this. */
export async function recordAdminCardRequirementBypass(tx: Tx, tenantId: number, customerId: number) {
  await tx.update(customersTable).set({ cardRequirementBypassed: true }).where(and(
    eq(customersTable.id, customerId),
    eq(customersTable.tenantId, tenantId),
  ));
}

export function isSchedulingStatus(status?: string | null) {
  return !status || status === "scheduled" || status === "in_progress";
}

/** Every production job insertion goes through the same transactional scheduling/payment boundary. */
export function paymentGuardedJobInsert(handle: Tx | typeof db, options: GuardedJobInsertOptions = {}) {
  return { values(input: typeof jobsTable.$inferInsert) {
    const promise = handle.transaction(async tx => {
      const rememberAcceptedWork = async (job: { id: number; tenantId: number; customerId: number | null; status: string } | undefined) => {
        if (!job?.customerId || job.status === "cancelled") return;
        try {
          await tx.transaction(async inner => {
            await promoteLeadAfterAcceptedWork(job.tenantId, job.customerId, inner);
          });
        } catch (error) {
          logger.error({ err: error, jobId: job.id, customerId: job.customerId }, "Could not move this lead to customers after the job was saved");
        }
      };
      // Historical completed/cancelled imports do not place work on the schedule.
      if (["completed","cancelled"].includes(input.status ?? "")) {
        const imported = await tx.insert(jobsTable).values(input).returning();
        await rememberAcceptedWork(imported[0]);
        return imported;
      }
      await settleSchedulePaymentHolds(tx, input.tenantId, input.customerId);
      const checked = await enforceCrewCapacity(tx, input, options);
      // The schedule dialog posts this with the job. It is recorded before the card check, in the same transaction.
      if (options.acknowledgeNoCard === true && checked.customerId) {
        await recordScheduleNoCardAcknowledgment(tx, checked.tenantId, checked.customerId);
      }
      // Admin bypass applies only when this insert is actually scheduling the job.
      if (options.bypassCardRequirement === true && checked.customerId && isSchedulingStatus(checked.status)) {
        await recordAdminCardRequirementBypass(tx, checked.tenantId, checked.customerId);
      }
      const payment = await schedulingPaymentCheck(tx, checked);
      const [job] = await tx.insert(jobsTable).values({
        ...checked,
        ...(payment.hold ? { paymentHoldUntil: payment.hold.until, paymentHoldKind: payment.hold.kind, paymentHoldReleasedAt: null } : {}),
      }).returning();
      const saved = await ensureScheduledJobPayment(tx, job);
      await rememberAcceptedWork(saved);
      return [saved];
    });
    return Object.assign(promise, { returning: (..._args: unknown[]) => promise });
  } };
}
