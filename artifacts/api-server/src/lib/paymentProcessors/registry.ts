import { pool } from "@workspace/db";
import { decryptSecretConfig, encryptSecretConfig, maskSecret } from "../secretsCrypto";
import { customProcessor } from "./custom";
import { helcimProcessor } from "./helcim";
import { mockProcessor } from "./mock";
import { mockProcessorsEnabled } from "./http";
import { squareProcessor } from "./square";
import type { PaymentProcessor, ProcessorCredentials, ProcessorId } from "./types";

export const PROCESSOR_IDS: ProcessorId[] = ["stripe", "helcim", "square", "custom"];

export type ProcessorRow = {
  processor: ProcessorId;
  enabled: boolean;
  credentials: ProcessorCredentials;
  bankDiscountType: string;
  bankDiscountAmount: number;
  preferredMethod: "bank" | "card";
  customName: string | null;
  customApiBase: string | null;
  riskAcknowledgedAt: string | null;
  riskAcknowledgmentText: string | null;
};

const LIVE: Record<Exclude<ProcessorId, "stripe">, PaymentProcessor> = {
  helcim: helcimProcessor,
  square: squareProcessor,
  custom: customProcessor,
};

export function processorAdapter(id: ProcessorId): PaymentProcessor | null {
  if (id === "stripe") return null;
  if (mockProcessorsEnabled()) return mockProcessor(id);
  return LIVE[id];
}

export async function loadProcessor(tenantId: number, processor: ProcessorId): Promise<ProcessorRow | null> {
  const result = await pool.query<{
    processor: ProcessorId;
    enabled: boolean;
    encrypted_credentials: string | null;
    bank_discount_type: string;
    bank_discount_amount: string;
    preferred_method: string;
    custom_name: string | null;
    custom_api_base: string | null;
    risk_acknowledged_at: Date | null;
    risk_acknowledgment_text: string | null;
  }>(
    `SELECT processor, enabled, encrypted_credentials, bank_discount_type, bank_discount_amount, preferred_method, custom_name, custom_api_base, risk_acknowledged_at, risk_acknowledgment_text
     FROM tenant_payment_processors WHERE tenant_id = $1 AND processor = $2`,
    [tenantId, processor],
  ).catch(() => ({ rows: [] as never[] }));
  const row = result.rows[0];
  if (!row) return null;
  return {
    processor: row.processor,
    enabled: row.enabled,
    credentials: decryptSecretConfig(row.encrypted_credentials) as ProcessorCredentials,
    bankDiscountType: row.bank_discount_type,
    bankDiscountAmount: Number(row.bank_discount_amount ?? 0),
    preferredMethod: row.preferred_method === "card" ? "card" : "bank",
    customName: row.custom_name,
    customApiBase: row.custom_api_base,
    riskAcknowledgedAt: row.risk_acknowledged_at ? row.risk_acknowledged_at.toISOString() : null,
    riskAcknowledgmentText: row.risk_acknowledgment_text,
  };
}

export async function listProcessors(tenantId: number): Promise<ProcessorRow[]> {
  const rows: ProcessorRow[] = [];
  for (const id of PROCESSOR_IDS) {
    const loaded = await loadProcessor(tenantId, id);
    if (loaded) rows.push(loaded);
  }
  return rows;
}

export async function saveProcessor(input: {
  tenantId: number;
  processor: ProcessorId;
  enabled: boolean;
  credentials?: ProcessorCredentials;
  bankDiscountType?: string;
  bankDiscountAmount?: number;
  preferredMethod?: "bank" | "card";
  customName?: string | null;
  customApiBase?: string | null;
  riskAcknowledgedBy?: number | null;
  riskAcknowledgmentText?: string | null;
}): Promise<void> {
  const existing = await loadProcessor(input.tenantId, input.processor);
  const merged = { ...(existing?.credentials ?? {}), ...(input.credentials ?? {}) };
  const encrypted = Object.keys(merged).length ? encryptSecretConfig(merged) : existing ? encryptSecretConfig(existing.credentials) : null;
  await pool.query(
    `INSERT INTO tenant_payment_processors (
      tenant_id, processor, enabled, encrypted_credentials, bank_discount_type, bank_discount_amount, preferred_method,
      custom_name, custom_api_base, risk_acknowledged_at, risk_acknowledged_by, risk_acknowledgment_text, updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now())
    ON CONFLICT (tenant_id, processor) DO UPDATE SET
      enabled = EXCLUDED.enabled,
      encrypted_credentials = COALESCE(EXCLUDED.encrypted_credentials, tenant_payment_processors.encrypted_credentials),
      bank_discount_type = EXCLUDED.bank_discount_type,
      bank_discount_amount = EXCLUDED.bank_discount_amount,
      preferred_method = EXCLUDED.preferred_method,
      custom_name = EXCLUDED.custom_name,
      custom_api_base = EXCLUDED.custom_api_base,
      risk_acknowledged_at = COALESCE(EXCLUDED.risk_acknowledged_at, tenant_payment_processors.risk_acknowledged_at),
      risk_acknowledged_by = COALESCE(EXCLUDED.risk_acknowledged_by, tenant_payment_processors.risk_acknowledged_by),
      risk_acknowledgment_text = COALESCE(EXCLUDED.risk_acknowledgment_text, tenant_payment_processors.risk_acknowledgment_text),
      updated_at = now()`,
    [
      input.tenantId,
      input.processor,
      input.enabled,
      encrypted,
      input.bankDiscountType ?? existing?.bankDiscountType ?? "none",
      input.bankDiscountAmount ?? existing?.bankDiscountAmount ?? 0,
      input.preferredMethod ?? existing?.preferredMethod ?? "bank",
      input.customName ?? existing?.customName ?? null,
      input.customApiBase ?? existing?.customApiBase ?? null,
      input.riskAcknowledgmentText ? new Date() : null,
      input.riskAcknowledgedBy ?? null,
      input.riskAcknowledgmentText ?? null,
    ],
  );
}

export function publicProcessorView(row: ProcessorRow | null, processor: ProcessorId, stripeEnabled: boolean) {
  const credentials = row?.credentials ?? {};
  return {
    processor,
    enabled: processor === "stripe" ? stripeEnabled : row?.enabled === true,
    bankDiscountType: row?.bankDiscountType ?? "none",
    bankDiscountAmount: row?.bankDiscountAmount ?? 0,
    preferredMethod: row?.preferredMethod ?? "bank",
    customName: row?.customName ?? null,
    customApiBase: row?.customApiBase ?? null,
    riskAcknowledgedAt: row?.riskAcknowledgedAt ?? null,
    apiTokenMasked: maskSecret(credentials.apiToken),
    accessTokenMasked: maskSecret(credentials.accessToken),
    locationId: credentials.locationId ?? null,
    environment: credentials.environment ?? "production",
    webhookConfigured: Boolean(credentials.verifierToken || credentials.webhookSignatureKey),
    apiKeyMasked: maskSecret(credentials.apiKey),
  };
}

/** Hosted checkout processor: Helcim, then Square, then custom. Stripe stays on its existing card form. */
export async function activeHostedProcessor(tenantId: number): Promise<ProcessorRow | null> {
  for (const id of ["helcim", "square", "custom"] as ProcessorId[]) {
    const row = await loadProcessor(tenantId, id);
    if (row?.enabled) return row;
  }
  return null;
}
