import { Router, type IRouter } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { createHash, randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import webpush from "web-push";
import { publicAppUrl } from "./publicSite";
import { getTenantId, getUserId } from "./tenantHelper";
import { sendStaffPush, type PushData } from "./pushNotifications";
import { logger } from "./logger";

function masterKey() {
  const secret = process.env.SESSION_SECRET ?? "dev-only-insecure-secret-change-me";
  return createHash("sha256").update(`staff-web-push:${secret}`).digest();
}

function encrypt(value: string) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", masterKey(), iv);
  const bytes = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), bytes].map((b) => b.toString("base64url")).join(".");
}

function decrypt(value: string) {
  const [iv, tag, bytes] = value.split(".").map((s) => Buffer.from(s, "base64url"));
  const cipher = createDecipheriv("aes-256-gcm", masterKey(), iv);
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(bytes), cipher.final()]).toString("utf8");
}

async function pushKeys(tenantId: number) {
  let result = await db.execute(sql`SELECT public_key, encrypted_private FROM staff_web_push_keys WHERE tenant_id=${tenantId}`);
  if (!result.rows.length) {
    const pair = webpush.generateVAPIDKeys();
    await db.execute(sql`INSERT INTO staff_web_push_keys(tenant_id, public_key, encrypted_private) VALUES(${tenantId}, ${pair.publicKey}, ${encrypt(pair.privateKey)}) ON CONFLICT(tenant_id) DO NOTHING`);
    result = await db.execute(sql`SELECT public_key, encrypted_private FROM staff_web_push_keys WHERE tenant_id=${tenantId}`);
  }
  return { publicKey: String(result.rows[0].public_key), privateKey: decrypt(String(result.rows[0].encrypted_private)) };
}

function validSubscription(endpoint: unknown, keys: unknown): keys is { p256dh: string; auth: string } {
  if (typeof endpoint !== "string" || !keys || typeof keys !== "object") return false;
  const typed = keys as { p256dh?: unknown; auth?: unknown };
  try {
    const url = new URL(endpoint);
    const hostOk = ["fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"]
      .some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
    return url.protocol === "https:" && url.port === "" && !url.username && !url.password && endpoint.length <= 4096 && hostOk
      && typeof typed.p256dh === "string" && /^[\w-]{80,200}$/.test(typed.p256dh)
      && typeof typed.auth === "string" && /^[\w-]{16,100}$/.test(typed.auth);
  } catch {
    return false;
  }
}

export function createStaffWebPushRouter(): IRouter {
  const router = Router();
  router.get("/staff-alerts/push-key", async (req, res): Promise<void> => {
    const keys = await pushKeys(getTenantId(req));
    res.json({ publicKey: keys.publicKey });
  });
  router.post("/staff-alerts/push-subscription", async (req, res): Promise<void> => {
    const { endpoint, keys } = req.body ?? {};
    if (!validSubscription(endpoint, keys)) {
      res.status(400).json({ error: "A valid supported browser push subscription is required" });
      return;
    }
    const tenantId = getTenantId(req);
    const userId = getUserId(req);
    await db.execute(sql`INSERT INTO staff_web_push_subscriptions(tenant_id, user_id, endpoint, keys)
      VALUES(${tenantId}, ${userId}, ${endpoint}, ${JSON.stringify({ p256dh: keys.p256dh, auth: keys.auth })}::jsonb)
      ON CONFLICT(endpoint) DO UPDATE SET tenant_id=excluded.tenant_id, user_id=excluded.user_id, keys=excluded.keys`);
    res.json({ enabled: true });
  });
  router.delete("/staff-alerts/push-subscription", async (req, res): Promise<void> => {
    if (typeof req.body?.endpoint !== "string") {
      res.status(400).json({ error: "Device endpoint required" });
      return;
    }
    await db.execute(sql`DELETE FROM staff_web_push_subscriptions
      WHERE tenant_id=${getTenantId(req)} AND user_id=${getUserId(req)} AND endpoint=${req.body.endpoint}`);
    res.json({ enabled: false });
  });
  return router;
}

export async function sendStaffWebPush(opts: {
  tenantId: number;
  recipientUserIds: number[];
  title: string;
  body: string;
  url: string;
}): Promise<void> {
  const recipients = [...new Set(opts.recipientUserIds)].filter((id) => Number.isInteger(id) && id > 0);
  if (!recipients.length) return;
  const subscriptions = await db.execute(sql`
    SELECT id, user_id, endpoint, keys FROM staff_web_push_subscriptions WHERE tenant_id=${opts.tenantId}
  `);
  const rows = subscriptions.rows.filter((row) => recipients.includes(Number(row.user_id)));
  if (!rows.length) return;
  const keys = await pushKeys(opts.tenantId);
  const payload = JSON.stringify({ title: opts.title, body: opts.body, url: opts.url });
  for (const sub of rows) {
    try {
      await webpush.sendNotification(
        { endpoint: String(sub.endpoint), keys: sub.keys as { p256dh: string; auth: string } },
        payload,
        { TTL: 3600, vapidDetails: { subject: publicAppUrl, publicKey: keys.publicKey, privateKey: keys.privateKey } },
      );
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await db.execute(sql`DELETE FROM staff_web_push_subscriptions WHERE id=${sub.id} AND tenant_id=${opts.tenantId}`);
      }
    }
  }
}

/** Phone alerts for the same staff events that raise the on-page popup. Whiteboard stays in-app. */
export async function notifyStaffAlertPhones(opts: {
  tenantId: number;
  recipientUserIds: number[];
  eventKey: string;
  title: string;
  body: string;
  url: string;
  data?: PushData;
  expo?: boolean;
}): Promise<void> {
  const recipientUserIds = [...new Set(opts.recipientUserIds)];
  if (!recipientUserIds.length) return;
  if (opts.expo !== false) {
    void sendStaffPush({
      tenantId: opts.tenantId,
      recipientUserIds,
      eventKey: opts.eventKey,
      title: opts.title,
      body: opts.body,
      data: opts.data ?? { type: "staff_alert", route: opts.url },
    });
  }
  try {
    await sendStaffWebPush({
      tenantId: opts.tenantId,
      recipientUserIds,
      title: opts.title,
      body: opts.body,
      url: opts.url,
    });
  } catch (error) {
    logger.error({ err: error, eventKey: opts.eventKey }, "Staff web push failed");
  }
}

export async function officeAlertRecipientIds(tenantId: number): Promise<number[]> {
  const result = await db.execute(sql`
    SELECT id FROM users
    WHERE tenant_id=${tenantId} AND is_active IS DISTINCT FROM false
      AND role IN ('company_owner', 'office_manager', 'department_manager')
  `);
  return result.rows.map((row) => Number(row.id)).filter((id) => Number.isInteger(id));
}
