import { pool } from "@workspace/db";
import {
  AUTOPAY_PLACEHOLDERS,
  DEFAULT_AUTOPAY_TEMPLATE,
  agreementVersionLabel,
  bankDiscountLabel,
  buildAutopayWording,
  placeholderValues,
  renderAutopayTemplate,
  type AutopayWordingInput,
} from "./autopayConsent";
import { activeHostedProcessor, loadProcessor } from "./paymentProcessors/registry";
import type { MethodType, ProcessorId } from "./paymentProcessors/types";

export type AutopayPublic = {
  autopayOnFile: boolean;
  autopayMethodType: string | null;
  autopayLast4: string | null;
  autopayProcessor: string | null;
  autopayConsentAt: string | null;
  autopayFailed: boolean;
};

export async function readCustomerAutopay(tenantId: number, customerId: number): Promise<AutopayPublic & {
  processorCustomerRef: string | null;
  processorPaymentToken: string | null;
}> {
  const result = await pool.query<{
    autopay_on_file: boolean;
    autopay_method_type: string | null;
    autopay_last4: string | null;
    autopay_processor: string | null;
    autopay_consent_at: Date | null;
    autopay_failed_at: Date | null;
    processor_customer_ref: string | null;
    processor_payment_token: string | null;
  }>(
    `SELECT autopay_on_file, autopay_method_type, autopay_last4, autopay_processor, autopay_consent_at, autopay_failed_at, processor_customer_ref, processor_payment_token
     FROM customers WHERE tenant_id = $1 AND id = $2`,
    [tenantId, customerId],
  ).catch(() => ({ rows: [] as Array<{
    autopay_on_file: boolean;
    autopay_method_type: string | null;
    autopay_last4: string | null;
    autopay_processor: string | null;
    autopay_consent_at: Date | null;
    autopay_failed_at: Date | null;
    processor_customer_ref: string | null;
    processor_payment_token: string | null;
  }> }));
  const row = result.rows[0];
  return {
    autopayOnFile: row?.autopay_on_file === true,
    autopayMethodType: row?.autopay_method_type ?? null,
    autopayLast4: row?.autopay_last4 ?? null,
    autopayProcessor: row?.autopay_processor ?? null,
    autopayConsentAt: row?.autopay_consent_at ? row.autopay_consent_at.toISOString() : null,
    autopayFailed: Boolean(row?.autopay_failed_at),
    processorCustomerRef: row?.processor_customer_ref ?? null,
    processorPaymentToken: row?.processor_payment_token ?? null,
  };
}

const EMPTY_AUTOPAY: AutopayPublic = {
  autopayOnFile: false,
  autopayMethodType: null,
  autopayLast4: null,
  autopayProcessor: null,
  autopayConsentAt: null,
  autopayFailed: false,
};

export async function readCustomersAutopay(tenantId: number, customerIds: number[]): Promise<Map<number, AutopayPublic>> {
  const ids = [...new Set(customerIds.filter((id) => Number.isInteger(id) && id > 0))];
  const map = new Map<number, AutopayPublic>();
  if (!ids.length) return map;
  const result = await pool.query<{
    id: number;
    autopay_on_file: boolean;
    autopay_method_type: string | null;
    autopay_last4: string | null;
    autopay_processor: string | null;
    autopay_consent_at: Date | null;
    autopay_failed_at: Date | null;
  }>(
    `SELECT id, autopay_on_file, autopay_method_type, autopay_last4, autopay_processor, autopay_consent_at, autopay_failed_at
     FROM customers WHERE tenant_id = $1 AND id = ANY($2::int[])`,
    [tenantId, ids],
  ).catch(() => ({ rows: [] as Array<{
    id: number;
    autopay_on_file: boolean;
    autopay_method_type: string | null;
    autopay_last4: string | null;
    autopay_processor: string | null;
    autopay_consent_at: Date | null;
    autopay_failed_at: Date | null;
  }> }));
  for (const row of result.rows) {
    map.set(row.id, {
      autopayOnFile: row.autopay_on_file === true,
      autopayMethodType: row.autopay_method_type ?? null,
      autopayLast4: row.autopay_last4 ?? null,
      autopayProcessor: row.autopay_processor ?? null,
      autopayConsentAt: row.autopay_consent_at ? row.autopay_consent_at.toISOString() : null,
      autopayFailed: Boolean(row.autopay_failed_at),
    });
  }
  for (const id of ids) {
    if (!map.has(id)) map.set(id, EMPTY_AUTOPAY);
  }
  return map;
}

export function presentAutopay(row: AutopayPublic): AutopayPublic {
  return {
    autopayOnFile: row.autopayOnFile,
    autopayMethodType: row.autopayMethodType,
    autopayLast4: row.autopayLast4,
    autopayProcessor: row.autopayProcessor,
    autopayConsentAt: row.autopayConsentAt,
    autopayFailed: row.autopayFailed,
  };
}

export async function latestConsent(tenantId: number, customerId: number) {
  const result = await pool.query(
    `SELECT id, wording, agreement_version, plan_name, frequency, amount_text, method_preference, created_at
     FROM customer_autopay_consents WHERE tenant_id = $1 AND customer_id = $2 ORDER BY id DESC LIMIT 1`,
    [tenantId, customerId],
  );
  return result.rows[0] ?? null;
}

export async function listAutopayChanges(tenantId: number, customerId: number) {
  const result = await pool.query(
    `SELECT id, action, method_type, last4, actor, created_at FROM customer_autopay_changes
     WHERE tenant_id = $1 AND customer_id = $2 ORDER BY id DESC LIMIT 50`,
    [tenantId, customerId],
  );
  return result.rows.map((row: { id: number; action: string; method_type: string | null; last4: string | null; actor: string; created_at: Date }) => ({
    id: row.id,
    action: row.action,
    methodType: row.method_type,
    last4: row.last4,
    actor: row.actor,
    createdAt: row.created_at,
  }));
}

export async function appendChange(input: {
  tenantId: number;
  customerId: number;
  action: string;
  methodType?: string | null;
  last4?: string | null;
  actor: string;
  ipAddress?: string | null;
  detail?: string | null;
}): Promise<void> {
  await pool.query(
    `INSERT INTO customer_autopay_changes (tenant_id, customer_id, action, method_type, last4, actor, ip_address, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [input.tenantId, input.customerId, input.action, input.methodType ?? null, input.last4 ?? null, input.actor, input.ipAddress ?? null, input.detail ?? null],
  );
}

export async function recordConsent(input: {
  tenantId: number;
  customerId: number;
  estimateId?: number | null;
  planName: string;
  frequency: string;
  amountText: string;
  wording: string;
  ipAddress: string | null;
  signature?: string | null;
  methodPreference: MethodType;
  agreementVersion: string;
}): Promise<void> {
  await pool.query(
    `INSERT INTO customer_autopay_consents (
      tenant_id, customer_id, estimate_id, plan_name, frequency, amount_text, wording, agreement_version, ip_address, signature, method_preference
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      input.tenantId, input.customerId, input.estimateId ?? null, input.planName, input.frequency, input.amountText,
      input.wording, input.agreementVersion, input.ipAddress, input.signature ?? null, input.methodPreference,
    ],
  );
  await pool.query(
    `UPDATE customers SET autopay_consent_at = now() WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.customerId],
  );
}

export async function saveAutopayMethod(input: {
  tenantId: number;
  customerId: number;
  processor: ProcessorId;
  customerRef: string;
  paymentToken: string;
  methodType: MethodType;
  last4: string;
  actor: string;
  ipAddress?: string | null;
}): Promise<void> {
  await pool.query(
    `UPDATE customers SET
      autopay_on_file = true,
      autopay_method_type = $3,
      autopay_last4 = $4,
      autopay_processor = $5,
      processor_customer_ref = $6,
      processor_payment_token = $7,
      autopay_failed_at = NULL
     WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.customerId, input.methodType, input.last4, input.processor, input.customerRef, input.paymentToken],
  );
  await appendChange({
    tenantId: input.tenantId,
    customerId: input.customerId,
    action: "enrolled",
    methodType: input.methodType,
    last4: input.last4,
    actor: input.actor,
    ipAddress: input.ipAddress,
  });
}

export async function cancelAutopay(tenantId: number, customerId: number, actor: string, ipAddress?: string | null): Promise<void> {
  const current = await readCustomerAutopay(tenantId, customerId);
  await pool.query(
    `UPDATE customers SET autopay_on_file = false, processor_payment_token = NULL, autopay_failed_at = NULL
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, customerId],
  );
  await appendChange({
    tenantId, customerId, action: "cancelled", methodType: current.autopayMethodType, last4: current.autopayLast4, actor, ipAddress,
  });
}

export async function markAutopayFailed(tenantId: number, customerId: number): Promise<void> {
  await pool.query(`UPDATE customers SET autopay_failed_at = now() WHERE tenant_id = $1 AND id = $2`, [tenantId, customerId]);
  await appendChange({ tenantId, customerId, action: "failed_charge", actor: "system" });
}

export async function loadAgreement(tenantId: number): Promise<{ template: string; version: number; isDefault: boolean }> {
  const result = await pool.query<{ template: string; version: number }>(
    `SELECT template, version FROM tenant_autopay_agreements WHERE tenant_id = $1`,
    [tenantId],
  ).catch(() => ({ rows: [] as Array<{ template: string; version: number }> }));
  const row = result.rows[0];
  if (!row?.template?.trim()) return { template: DEFAULT_AUTOPAY_TEMPLATE, version: 1, isDefault: true };
  return { template: row.template, version: Number(row.version) || 1, isDefault: row.template === DEFAULT_AUTOPAY_TEMPLATE };
}

export async function saveAgreement(tenantId: number, template: string, userId: number | null): Promise<{ template: string; version: number; isDefault: boolean }> {
  const next = template.trim();
  if (!next) throw Object.assign(new Error("Authorization wording is required"), { status: 400 });
  if (next.length > 4000) throw Object.assign(new Error("Authorization wording must be 4,000 characters or fewer"), { status: 400 });
  const current = await loadAgreement(tenantId);
  if (current.template === next) return current;
  const existing = await pool.query<{ version: number }>(`SELECT version FROM tenant_autopay_agreements WHERE tenant_id = $1`, [tenantId]);
  const nextVersion = existing.rows[0] ? Number(existing.rows[0].version) + 1 : 2;
  await pool.query(
    `INSERT INTO tenant_autopay_agreements (tenant_id, template, version, updated_at, updated_by)
     VALUES ($1,$2,$3, now(), $4)
     ON CONFLICT (tenant_id) DO UPDATE SET template = EXCLUDED.template, version = EXCLUDED.version, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [tenantId, next, nextVersion, userId],
  );
  return loadAgreement(tenantId);
}

export async function resetAgreement(tenantId: number, userId: number | null): Promise<{ template: string; version: number; isDefault: boolean }> {
  return saveAgreement(tenantId, DEFAULT_AUTOPAY_TEMPLATE, userId);
}

export function agreementEditorView(agreement: { template: string; version: number; isDefault: boolean }, preview: string) {
  return {
    template: agreement.template,
    defaultTemplate: DEFAULT_AUTOPAY_TEMPLATE,
    placeholders: [...AUTOPAY_PLACEHOLDERS],
    version: agreementVersionLabel(agreement.version),
    isDefault: agreement.isDefault,
    preview,
  };
}

export async function previewAgreement(tenantId: number, template: string, businessName: string): Promise<string> {
  const hosted = await activeHostedProcessor(tenantId);
  const stripe = await loadProcessor(tenantId, "stripe");
  const discountSource = hosted ?? stripe;
  const bankDiscountText = bankDiscountLabel(discountSource?.bankDiscountType, discountSource?.bankDiscountAmount);
  return renderAutopayTemplate(template.trim() || DEFAULT_AUTOPAY_TEMPLATE, placeholderValues({
    businessName,
    planOrService: "Weekly mowing",
    amountText: "$80.00 for this quote, then each invoice for the accepted work",
    frequency: "when an invoice is due, or as a prepay at acceptance",
    methodPreference: "bank",
    bankDiscountText,
  }));
}

export async function wordingForTenant(tenantId: number, details: Omit<AutopayWordingInput, "businessName" | "bankDiscountText"> & { businessName: string }): Promise<{
  wording: string;
  version: string;
  processor: ProcessorId | "stripe" | null;
  bankDiscountText: string | null;
  preferredMethod: MethodType;
}> {
  const hosted = await activeHostedProcessor(tenantId);
  const stripe = await loadProcessor(tenantId, "stripe");
  const discountSource = hosted ?? stripe;
  const bankDiscountText = bankDiscountLabel(discountSource?.bankDiscountType, discountSource?.bankDiscountAmount);
  const preferredMethod = discountSource?.preferredMethod ?? "bank";
  const agreement = await loadAgreement(tenantId);
  return {
    wording: buildAutopayWording({ ...details, methodPreference: details.methodPreference || preferredMethod, bankDiscountText }, agreement.template),
    version: agreementVersionLabel(agreement.version),
    processor: hosted?.processor ?? "stripe",
    bankDiscountText,
    preferredMethod,
  };
}

export async function requireMatchingConsent(tenantId: number, customerId: number, wording: string): Promise<boolean> {
  const latest = await latestConsent(tenantId, customerId);
  const agreement = await loadAgreement(tenantId);
  return Boolean(latest && latest.wording === wording && latest.agreement_version === agreementVersionLabel(agreement.version));
}
