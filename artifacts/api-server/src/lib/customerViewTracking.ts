import { randomBytes } from "node:crypto";
import type { Request } from "express";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { publicAppUrl } from "./publicSite";
import { resolveVerifiedStaffIdentity } from "./verifiedStaff";
import { sendEmail, type EmailProviderConfig, type SendEmailResult } from "./emailProvider";
import { logger } from "./logger";
export { CUSTOMER_VIEW_TRACKING_SQL } from "./customerViewTrackingSchema";

const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const URL_RE = /https?:\/\/[^\s<>"')\]]+/gi;
const SKIP_PATH = /\/(?:api\/)?public\/(?:campaign-preferences|outreach-preferences|delivery\/open|email\/open|l)\b|\/unsubscribe\b/i;

export type DocumentKind = "invoice" | "estimate";
export type DocumentViewSource = "public_link" | "portal" | "guest_portal" | "portal_pdf" | "autopay";

export type CustomerSendTracking = {
  tenantId: number;
  customerId?: number | null;
  communicationId?: number | null;
  documentDeliveryId?: number | null;
  documentType?: DocumentKind | null;
  documentId?: number | null;
  broadcastId?: number | null;
  messageType?: string;
  jobId?: number | null;
};

export function trackingPixelGif(): Buffer {
  return PIXEL;
}

export function isAutomatedViewer(req: Pick<Request, "method" | "headers">): boolean {
  if (req.method === "HEAD") return true;
  const ua = String(req.headers["user-agent"] ?? "").trim();
  if (!ua) return true;
  if (/(bot|crawl|spider|slurp|preview|scanner|facebookexternalhit|whatsapp|telegram|slackbot|discord|linkedinbot|embedly|pinterest|vkshare|curl|wget|python-requests|httpclient|go-http-client|java\/|okhttp|phantom|headless|prerender|pingdom|uptimerobot|statuscake|monitor|proofpoint|mimecast|barracuda|messagelabs)/i.test(ua)) {
    return true;
  }
  const purpose = `${req.headers.purpose ?? ""} ${req.headers["x-purpose"] ?? ""} ${req.headers["x-moz"] ?? ""} ${req.headers["sec-purpose"] ?? ""}`;
  return /prefetch|preview|prerender/i.test(purpose);
}

export async function shouldSkipCustomerEngagement(req: Request, tenantId: number): Promise<boolean> {
  if (isAutomatedViewer(req)) return true;
  try {
    const staff = await resolveVerifiedStaffIdentity(req);
    if (staff && staff.tenantId === tenantId) return true;
  } catch (error) {
    logger.warn({ err: error }, "Staff preview check failed; recording the customer view");
  }
  return false;
}

export function isSafeHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function shouldWrapUrl(value: string): boolean {
  if (!isSafeHttpUrl(value)) return false;
  if (SKIP_PATH.test(value)) return false;
  if (value.includes("/api/public/l/")) return false;
  return true;
}

function trackingOrigin(): string {
  return (process.env.PUBLIC_APP_URL || publicAppUrl).replace(/\/$/, "");
}

export function trackedClickUrl(token: string): string {
  return `${trackingOrigin()}/api/public/l/${token}`;
}

export function emailOpenPixelUrl(token: string): string {
  return `${trackingOrigin()}/api/public/email/open/${token}.gif`;
}

async function mintTrackedLink(destination: string, tracking: CustomerSendTracking): Promise<string> {
  const token = randomBytes(24).toString("hex");
  await db.execute(sql`INSERT INTO tracked_links(tenant_id,token,destination_url,communication_id,document_delivery_id,document_type,document_id,broadcast_id,customer_id)
    VALUES(${tracking.tenantId},${token},${destination},${tracking.communicationId ?? null},${tracking.documentDeliveryId ?? null},${tracking.documentType ?? null},${tracking.documentId ?? null},${tracking.broadcastId ?? null},${tracking.customerId ?? null})`);
  return trackedClickUrl(token);
}

export async function wrapTrackedLinks(content: string, tracking: CustomerSendTracking): Promise<string> {
  if (!content) return content;
  const matches = [...content.matchAll(URL_RE)].map((match) => match[0].replace(/[.,;:]+$/, ""));
  const unique = [...new Set(matches)].filter(shouldWrapUrl);
  let next = content;
  for (const destination of unique) {
    const wrapped = await mintTrackedLink(destination, tracking);
    next = next.split(destination).join(wrapped);
  }
  return next;
}

export async function ensureCommunicationOpenToken(communicationId: number, tenantId: number): Promise<string | null> {
  const existing = await db.execute(sql`SELECT open_token FROM communications_log WHERE id=${communicationId} AND tenant_id=${tenantId}`);
  const current = existing.rows[0]?.open_token;
  if (typeof current === "string" && current) return current;
  const token = randomBytes(24).toString("hex");
  const updated = await db.execute(sql`UPDATE communications_log SET open_token=${token} WHERE id=${communicationId} AND tenant_id=${tenantId} AND open_token IS NULL RETURNING open_token`);
  return typeof updated.rows[0]?.open_token === "string" ? String(updated.rows[0].open_token) : token;
}

export async function ensureCustomerCommunication(input: {
  tenantId: number;
  customerId?: number | null;
  channel: "email" | "sms";
  toAddress?: string | null;
  subject?: string | null;
  body: string;
  messageType?: string;
  jobId?: number | null;
  communicationId?: number | null;
}): Promise<number> {
  if (input.communicationId) return input.communicationId;
  const inserted = await db.execute(sql`INSERT INTO communications_log(tenant_id,customer_id,direction,channel,to_address,subject,body,status,message_type,job_id)
    VALUES(${input.tenantId},${input.customerId ?? null},'outbound',${input.channel},${input.toAddress ?? null},${input.subject ?? null},${input.body},'sending',${input.messageType ?? "manual"},${input.jobId ?? null})
    RETURNING id`);
  return Number(inserted.rows[0].id);
}

export async function prepareTrackedEmail(input: {
  body: string;
  html?: string;
  tracking: CustomerSendTracking;
}): Promise<{ body: string; html: string; communicationId: number | null }> {
  const tracking = { ...input.tracking };
  let communicationId = tracking.communicationId ?? null;
  if (!communicationId && tracking.tenantId) {
    communicationId = await ensureCustomerCommunication({
      tenantId: tracking.tenantId,
      customerId: tracking.customerId,
      channel: "email",
      subject: null,
      body: input.body,
      messageType: tracking.messageType,
      jobId: tracking.jobId,
    });
    tracking.communicationId = communicationId;
  }
  const token = communicationId ? await ensureCommunicationOpenToken(communicationId, tracking.tenantId) : null;
  const body = await wrapTrackedLinks(input.body, tracking);
  const htmlSource = input.html ?? input.body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");
  let html = await wrapTrackedLinks(htmlSource, tracking);
  if (token) html += `<img src="${emailOpenPixelUrl(token)}" width="1" height="1" alt="" style="display:none">`;
  return { body, html, communicationId };
}

export async function prepareTrackedSms(body: string, tracking: CustomerSendTracking): Promise<string> {
  return wrapTrackedLinks(body, tracking);
}

export async function finishCustomerCommunication(communicationId: number, tenantId: number, result: { success: boolean; externalId?: string; error?: string; devOnly?: boolean }): Promise<void> {
  const status = result.devOnly ? "recorded" : result.success ? "sent" : "failed";
  await db.execute(sql`UPDATE communications_log SET status=${status}, external_id=${result.externalId ?? null}, error_note=${result.error ?? null}
    WHERE id=${communicationId} AND tenant_id=${tenantId}`);
}

export async function sendTrackedCustomerEmail(
  config: EmailProviderConfig,
  to: string,
  subject: string,
  body: string,
  html: string | undefined,
  tracking: CustomerSendTracking,
): Promise<SendEmailResult & { communicationId: number }> {
  const communicationId = await ensureCustomerCommunication({
    tenantId: tracking.tenantId,
    customerId: tracking.customerId,
    channel: "email",
    toAddress: to,
    subject,
    body,
    messageType: tracking.messageType,
    jobId: tracking.jobId,
    communicationId: tracking.communicationId,
  });
  const tracked = await prepareTrackedEmail({ body, html, tracking: { ...tracking, communicationId } });
  let result: SendEmailResult;
  try {
    result = await sendEmail(config, to, subject, tracked.body, tracked.html);
  } catch (error) {
    await finishCustomerCommunication(communicationId, tracking.tenantId, { success: false, error: String((error as Error).message) });
    throw error;
  }
  await finishCustomerCommunication(communicationId, tracking.tenantId, result);
  return { ...result, communicationId };
}

export async function recordDocumentView(req: Request, input: {
  tenantId: number;
  documentType: DocumentKind;
  documentId: number;
  customerId?: number | null;
  source: DocumentViewSource;
}): Promise<void> {
  try {
    if (await shouldSkipCustomerEngagement(req, input.tenantId)) return;
    const table = input.documentType === "invoice" ? "invoices" : "estimates";
    await db.execute(sql`INSERT INTO document_views(tenant_id,document_type,document_id,customer_id,source)
      VALUES(${input.tenantId},${input.documentType},${input.documentId},${input.customerId ?? null},${input.source})`);
    await db.execute(sql`UPDATE ${sql.raw(table)} SET view_count=view_count+1, first_viewed_at=COALESCE(first_viewed_at,now()), last_viewed_at=now()
      WHERE id=${input.documentId} AND tenant_id=${input.tenantId}`);
  } catch (error) {
    logger.warn({ err: error, ...input }, "Customer document view was not recorded");
  }
}

export async function recordEmailOpen(req: Request, token: string): Promise<void> {
  if (!/^[0-9a-f-]{16,64}$/i.test(token)) return;
  const found = await db.execute(sql`SELECT id, tenant_id, status FROM communications_log WHERE open_token=${token} AND channel='email' AND direction='outbound'`);
  const row = found.rows[0];
  if (!row) return;
  if (await shouldSkipCustomerEngagement(req, Number(row.tenant_id))) return;
  if (["failed", "recorded", "cancelled"].includes(String(row.status))) return;
  await db.execute(sql`INSERT INTO communication_opens(tenant_id,communication_id) VALUES(${Number(row.tenant_id)},${Number(row.id)})`);
  await db.execute(sql`UPDATE communications_log SET open_count=open_count+1, first_opened_at=COALESCE(first_opened_at,now()), last_opened_at=now()
    WHERE id=${Number(row.id)} AND tenant_id=${Number(row.tenant_id)}`);
}

export async function recordDocumentDeliveryOpen(req: Request, token: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(token)) return;
  const found = await db.execute(sql`SELECT id, tenant_id, status FROM document_deliveries WHERE open_token=${token} AND channel='email'`);
  const row = found.rows[0];
  if (!row) return;
  if (["failed", "dev_only"].includes(String(row.status))) return;
  if (await shouldSkipCustomerEngagement(req, Number(row.tenant_id))) return;
  await db.execute(sql`INSERT INTO document_delivery_opens(delivery_id) VALUES(${Number(row.id)})`);
  await db.execute(sql`UPDATE document_deliveries SET open_count=open_count+1, first_opened_at=COALESCE(first_opened_at,now()), last_opened_at=now()
    WHERE id=${Number(row.id)} AND tenant_id=${Number(row.tenant_id)}`);
}

export async function resolveTrackedLink(token: string): Promise<{ destination: string; tenantId: number; id: number } | null> {
  if (!/^[0-9a-f]{16,64}$/i.test(token)) return null;
  const found = await db.execute(sql`SELECT id, tenant_id, destination_url FROM tracked_links WHERE token=${token}`);
  const row = found.rows[0];
  if (!row) return null;
  const destination = String(row.destination_url ?? "");
  if (!isSafeHttpUrl(destination)) return null;
  return { destination, tenantId: Number(row.tenant_id), id: Number(row.id) };
}

export async function recordLinkClick(req: Request, link: { destination: string; tenantId: number; id: number }): Promise<void> {
  if (await shouldSkipCustomerEngagement(req, link.tenantId)) return;
  await db.execute(sql`INSERT INTO tracked_link_clicks(tenant_id,tracked_link_id) VALUES(${link.tenantId},${link.id})`);
  await db.execute(sql`UPDATE tracked_links SET click_count=click_count+1, first_clicked_at=COALESCE(first_clicked_at,now()), last_clicked_at=now()
    WHERE id=${link.id} AND tenant_id=${link.tenantId}`);
  await db.execute(sql`UPDATE communications_log SET click_count=click_count+1, first_clicked_at=COALESCE(first_clicked_at,now()), last_clicked_at=now()
    WHERE id=(SELECT communication_id FROM tracked_links WHERE id=${link.id}) AND tenant_id=${link.tenantId}`);
}

export async function listDocumentViews(tenantId: number, documentType: DocumentKind, documentId: number) {
  const table = documentType === "invoice" ? "invoices" : "estimates";
  const tokenColumn = documentType === "invoice" ? "public_token" : "approval_token";
  const summary = await db.execute(sql`SELECT view_count AS "viewCount", first_viewed_at AS "firstViewedAt", last_viewed_at AS "lastViewedAt", ${sql.raw(tokenColumn)} AS token
    FROM ${sql.raw(table)} WHERE id=${documentId} AND tenant_id=${tenantId}`);
  if (!summary.rows.length) return null;
  const views = await db.execute(sql`SELECT id, source, viewed_at AS "viewedAt" FROM document_views
    WHERE tenant_id=${tenantId} AND document_type=${documentType} AND document_id=${documentId}
    ORDER BY viewed_at DESC, id DESC LIMIT 200`);
  const token = summary.rows[0].token ? String(summary.rows[0].token) : "";
  const clicks = await db.execute(sql`SELECT l.destination_url AS "destinationUrl", l.click_count AS "clickCount",
      l.first_clicked_at AS "firstClickedAt", l.last_clicked_at AS "lastClickedAt",
      COALESCE((SELECT jsonb_agg(c.clicked_at ORDER BY c.id) FROM tracked_link_clicks c WHERE c.tracked_link_id=l.id),'[]'::jsonb) AS "clickHistory"
    FROM tracked_links l
    WHERE l.tenant_id=${tenantId} AND (
      (l.document_type=${documentType} AND l.document_id=${documentId})
      OR l.document_delivery_id IN (SELECT id FROM document_deliveries WHERE tenant_id=${tenantId} AND document_type=${documentType} AND document_id=${documentId})
      OR (${token} <> '' AND l.destination_url LIKE ${`%${token}%`})
    )
    ORDER BY l.id DESC LIMIT 50`);
  const row = summary.rows[0];
  return {
    viewCount: Number(row.viewCount ?? 0),
    firstViewedAt: row.firstViewedAt ? new Date(String(row.firstViewedAt)).toISOString() : null,
    lastViewedAt: row.lastViewedAt ? new Date(String(row.lastViewedAt)).toISOString() : null,
    views: views.rows.map((view) => ({
      id: Number(view.id),
      source: String(view.source),
      viewedAt: new Date(String(view.viewedAt)).toISOString(),
    })),
    linkClicks: clicks.rows.map((click) => ({
      destinationUrl: String(click.destinationUrl),
      clickCount: Number(click.clickCount ?? 0),
      firstClickedAt: click.firstClickedAt ? new Date(String(click.firstClickedAt)).toISOString() : null,
      lastClickedAt: click.lastClickedAt ? new Date(String(click.lastClickedAt)).toISOString() : null,
      clickHistory: Array.isArray(click.clickHistory) ? click.clickHistory : [],
    })),
  };
}

export function presentViewSummary(row: { viewCount?: number | null; firstViewedAt?: Date | string | null; lastViewedAt?: Date | string | null }) {
  return {
    viewCount: Number(row.viewCount ?? 0),
    firstViewedAt: row.firstViewedAt ? new Date(row.firstViewedAt).toISOString() : null,
    lastViewedAt: row.lastViewedAt ? new Date(row.lastViewedAt).toISOString() : null,
  };
}

export function omitViewFields<T extends Record<string, unknown>>(row: T): T {
  const next = { ...row };
  delete next.viewCount;
  delete next.firstViewedAt;
  delete next.lastViewedAt;
  return next;
}
