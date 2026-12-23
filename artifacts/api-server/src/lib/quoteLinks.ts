import { randomBytes } from "node:crypto";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { HrError, type HrDb } from "./hrAccess";

export const QUOTE_LINK_CHANNELS = ["text", "email", "postcard", "billboard", "yard_sign", "other"] as const;
export type QuoteLinkChannel = (typeof QUOTE_LINK_CHANNELS)[number];
export const QUOTE_LINK_PURPOSES = ["quote", "info"] as const;
export type QuoteLinkPurpose = (typeof QUOTE_LINK_PURPOSES)[number];

export const QUOTE_LINK_CHANNEL_LABELS: Record<QuoteLinkChannel, string> = {
  text: "Text",
  email: "Email",
  postcard: "Postcard",
  billboard: "Billboard",
  yard_sign: "Yard sign",
  other: "Other",
};

const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

export type QuoteLinkRow = {
  id: number;
  tenantId: number;
  code: string;
  name: string;
  channel: QuoteLinkChannel;
  purpose: QuoteLinkPurpose;
  formTemplateId: number | null;
  active: boolean;
  openCount: number;
  createdAt: string;
};

export async function installQuoteLinksSchema() {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS quote_links (
    id serial PRIMARY KEY,
    tenant_id integer NOT NULL REFERENCES tenants(id),
    code text NOT NULL,
    name text NOT NULL,
    channel text NOT NULL,
    purpose text NOT NULL DEFAULT 'quote',
    form_template_id integer,
    active boolean NOT NULL DEFAULT true,
    open_count integer NOT NULL DEFAULT 0,
    created_by integer REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS quote_links_code_key ON quote_links (code)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS quote_links_tenant_idx ON quote_links (tenant_id, id)`);
  await db.execute(sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS quote_link_id integer`);
  await db.execute(sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS quote_link_channel text`);
  await db.execute(sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS quote_link_name text`);
}

function asChannel(value: unknown): QuoteLinkChannel {
  if (typeof value === "string" && (QUOTE_LINK_CHANNELS as readonly string[]).includes(value)) return value as QuoteLinkChannel;
  throw new HrError("Choose text, email, postcard, billboard, yard sign, or other");
}

function asPurpose(value: unknown): QuoteLinkPurpose {
  if (value == null || value === "") return "quote";
  if (value === "quote" || value === "info") return value;
  throw new HrError("Choose instant quote or collect information");
}

function mapRow(row: Record<string, unknown>): QuoteLinkRow {
  return {
    id: Number(row.id),
    tenantId: Number(row.tenant_id ?? row.tenantId),
    code: String(row.code),
    name: String(row.name),
    channel: asChannel(row.channel),
    purpose: asPurpose(row.purpose),
    formTemplateId: row.form_template_id == null && row.formTemplateId == null ? null : Number(row.form_template_id ?? row.formTemplateId),
    active: row.active === true || row.active === "t",
    openCount: Number(row.open_count ?? row.openCount ?? 0),
    createdAt: String(row.created_at ?? row.createdAt ?? ""),
  };
}

function newCode() {
  const bytes = randomBytes(8);
  return Array.from(bytes, b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

export function staffQuoteLink(row: QuoteLinkRow) {
  return {
    ...row,
    channelLabel: QUOTE_LINK_CHANNEL_LABELS[row.channel],
    shortPath: `/q/${row.code}`,
  };
}

export async function listQuoteLinks(tenantId: number, handle: HrDb = db) {
  const result = await handle.execute(sql`SELECT id, tenant_id, code, name, channel, purpose, form_template_id, active, open_count, created_at
    FROM quote_links WHERE tenant_id=${tenantId} ORDER BY id DESC`);
  return (result.rows as Record<string, unknown>[]).map(row => staffQuoteLink(mapRow(row)));
}

export async function createQuoteLink(tenantId: number, userId: number, input: { name?: unknown; channel?: unknown; purpose?: unknown; formTemplateId?: unknown }, handle: HrDb = db) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 120) throw new HrError("Enter a short name for this link");
  const channel = asChannel(input.channel);
  const purpose = asPurpose(input.purpose);
  let formTemplateId: number | null = null;
  if (purpose === "info" && input.formTemplateId != null && input.formTemplateId !== "") {
    formTemplateId = Number(input.formTemplateId);
    if (!Number.isSafeInteger(formTemplateId) || formTemplateId < 1) throw new HrError("Choose a published information form");
    const forms = await handle.execute(sql`SELECT id FROM website_form_templates WHERE id=${formTemplateId} AND tenant_id=${tenantId} AND purpose='quote' AND published=true`);
    if (!forms.rows[0]) throw new HrError("Choose a published quote information form");
  }
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = newCode();
    try {
      const inserted = await handle.execute(sql`INSERT INTO quote_links(tenant_id,code,name,channel,purpose,form_template_id,created_by)
        VALUES(${tenantId},${code},${name},${channel},${purpose},${formTemplateId},${userId})
        RETURNING id, tenant_id, code, name, channel, purpose, form_template_id, active, open_count, created_at`);
      return staffQuoteLink(mapRow(inserted.rows[0] as Record<string, unknown>));
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
    }
  }
  throw new HrError("Could not allocate a short link. Try again.");
}

export async function updateQuoteLink(tenantId: number, id: number, input: { name?: unknown; channel?: unknown; active?: unknown }, handle: HrDb = db) {
  const current = await handle.execute(sql`SELECT id, tenant_id, code, name, channel, purpose, form_template_id, active, open_count, created_at
    FROM quote_links WHERE id=${id} AND tenant_id=${tenantId}`);
  if (!current.rows[0]) throw new HrError("Quote link not found", 404);
  const row = mapRow(current.rows[0] as Record<string, unknown>);
  const name = input.name === undefined ? row.name : (typeof input.name === "string" ? input.name.trim() : "");
  if (!name || name.length > 120) throw new HrError("Enter a short name for this link");
  const channel = input.channel === undefined ? row.channel : asChannel(input.channel);
  const active = input.active === undefined ? row.active : input.active === true;
  if (input.active !== undefined && typeof input.active !== "boolean") throw new HrError("Active must be true or false");
  const updated = await handle.execute(sql`UPDATE quote_links SET name=${name}, channel=${channel}, active=${active}
    WHERE id=${id} AND tenant_id=${tenantId}
    RETURNING id, tenant_id, code, name, channel, purpose, form_template_id, active, open_count, created_at`);
  return staffQuoteLink(mapRow(updated.rows[0] as Record<string, unknown>));
}

export async function lookupActiveQuoteLink(tenantId: number, code: string | undefined, handle: HrDb = db) {
  if (!code || typeof code !== "string") return null;
  const trimmed = code.trim().toLowerCase();
  if (!/^[a-z0-9]{6,16}$/.test(trimmed)) return null;
  const result = await handle.execute(sql`SELECT id, tenant_id, code, name, channel, purpose, form_template_id, active, open_count, created_at
    FROM quote_links WHERE tenant_id=${tenantId} AND code=${trimmed} AND active=true`);
  return result.rows[0] ? mapRow(result.rows[0] as Record<string, unknown>) : null;
}

export async function resolvePublicQuoteLink(code: string, handle: HrDb = db) {
  const trimmed = String(code ?? "").trim().toLowerCase();
  if (!/^[a-z0-9]{6,16}$/.test(trimmed)) throw new HrError("This link is not available", 404);
  const result = await handle.execute(sql`SELECT id, tenant_id, code, name, channel, purpose, form_template_id, active, open_count, created_at
    FROM quote_links WHERE code=${trimmed}`);
  if (!result.rows[0]) throw new HrError("This link is not available", 404);
  const row = mapRow(result.rows[0] as Record<string, unknown>);
  if (!row.active) throw new HrError("This link is no longer active", 404);
  await handle.execute(sql`UPDATE quote_links SET open_count=open_count+1 WHERE id=${row.id}`);
  let destination = `/widget/quote?tenantId=${row.tenantId}&ql=${encodeURIComponent(row.code)}`;
  if (row.purpose === "info" && row.formTemplateId) {
    const forms = await handle.execute(sql`SELECT embed_token FROM website_form_templates
      WHERE id=${row.formTemplateId} AND tenant_id=${row.tenantId} AND purpose='quote' AND published=true`);
    const token = forms.rows[0] ? String((forms.rows[0] as { embed_token: string }).embed_token) : "";
    if (token) destination = `/f/${encodeURIComponent(token)}?ql=${encodeURIComponent(row.code)}`;
  }
  return {
    code: row.code,
    tenantId: row.tenantId,
    name: row.name,
    channel: row.channel,
    purpose: row.purpose,
    destination,
  };
}

export function quoteLinkCustomerStamp(link: QuoteLinkRow | null) {
  if (!link) return {};
  return {
    quoteLinkId: link.id,
    quoteLinkChannel: link.channel,
    quoteLinkName: link.name,
  };
}
