/**
 * Staff-visible records for AI employees.
 * Start from the full stored row so a new staff field flows through automatically.
 * Credentials, passwords, API keys, tokens, and payment secrets stay off.
 * Dollar amounts stay behind Include dollar amounts.
 */

const SECRET_KEYS = new Set([
  "password",
  "passwordHash",
  "password_hash",
  "portalPassword",
  "portal_password",
  "accessCode",
  "access_code",
  "accessCodeHash",
  "access_code_hash",
  "apiKey",
  "api_key",
  "apiKeyEncrypted",
  "api_key_encrypted",
  "apiCode",
  "token",
  "tokenHash",
  "token_hash",
  "tokenPrefix",
  "refreshToken",
  "gmailRefreshToken",
  "approvalToken",
  "approval_token",
  "shareToken",
  "share_token",
  "referralShareToken",
  "referral_share_token",
  "stripeCustomerId",
  "stripe_customer_id",
  "stripeDefaultPaymentMethodId",
  "stripe_default_payment_method_id",
  "paymentAuthorizationMethodId",
  "payment_authorization_method_id",
  "stripePaymentUrl",
  "stripe_payment_url",
  "webhookSecret",
  "webhookSecretEncrypted",
  "webhook_secret_encrypted",
  "encryptedSecret",
  "encrypted_secret",
  "encryptedConfig",
  "encrypted_config",
  "phonePlatformConfig",
  "phone_platform_config",
  "emailProviderConfig",
  "email_provider_config",
  "integrationsConfig",
  "integrations_config",
  "requestHash",
  "request_hash",
  "payloadHash",
  "payload_hash",
  "sessionSecret",
  "session_secret",
]);

const SECRET_KEY_RE = /(password|secret|api[_-]?key|access[_-]?code|refresh[_-]?token|approval[_-]?token|share[_-]?token|stripe.*(id|url|secret)|payment[_-]?method|encrypted)/i;

const DOLLAR_KEYS = new Set([
  "costPrice",
  "unitPrice",
  "markedUpPrice",
  "markupPct",
  "taxInclusiveUnitCost",
  "pricePerFoot",
  "commissionPct",
  "unitCost",
  "combinedCost",
  "costOverride",
  "purchasePrice",
  "totalRepairCost",
  "totalFuelCost",
  "totalAmount",
  "amount",
  "total",
  "subtotal",
  "tax",
  "balance",
  "balanceDue",
  "amountPaid",
  "lateFee",
  "interest",
  "lateFeeAmount",
  "interestAmount",
  "basePrice",
  "weeklyRate",
  "monthlyRate",
  "linearRate",
  "hourlyRate",
  "billingPrice",
  "price",
  "spend",
  "revenue",
  "jobRevenue",
  "invoiceTotal",
  "paidTotal",
  "prepaidBalance",
  "totalSpend",
  "thisYearSpend",
  "lastYearSpend",
  "overdueAmount",
  "cardFeeAmount",
  "internalCost",
  "creditApplied",
  "depositApplied",
]);

const DOLLAR_EXCLUDE = new Set([
  "coverageAmount",
  "applicationRate",
  "applicationRateArea",
  "purchaseSize",
  "quantity",
  "quantityOnHand",
  "size",
  "treatedArea",
  "lawnSqft",
  "serviceableAreaSqft",
  "taxRate",
  "reorderPoint",
]);

function isSecretKey(key: string): boolean {
  if (SECRET_KEYS.has(key)) return true;
  return SECRET_KEY_RE.test(key);
}

function isDollarKey(key: string): boolean {
  if (DOLLAR_EXCLUDE.has(key)) return false;
  if (DOLLAR_KEYS.has(key)) return true;
  return /(Price|Cost|Amount|Spend|Revenue|Fee|Balance)$/.test(key) && !/coverage|application|purchaseSize|quantity|Area|Sqft/i.test(key);
}

function serializeValue(value: unknown, dollars: boolean): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => serializeValue(item, dollars));
  if (value && typeof value === "object") return staffVisibleRecord(value as Record<string, unknown>, dollars);
  return value;
}

export function staffVisibleRecord(
  row: Record<string, unknown> | null | undefined,
  dollars: boolean,
): Record<string, unknown> {
  if (!row) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (isSecretKey(key)) continue;
    if (!dollars && isDollarKey(key)) continue;
    out[key] = serializeValue(value, dollars);
  }
  return out;
}

export function staffVisibleRecords(
  rows: Array<Record<string, unknown>>,
  dollars: boolean,
): Array<Record<string, unknown>> {
  return rows.map((row) => staffVisibleRecord(row, dollars));
}

export function wantsPage(change: Record<string, unknown> | undefined): boolean {
  return change != null && (change.page !== undefined || change.limit !== undefined);
}
