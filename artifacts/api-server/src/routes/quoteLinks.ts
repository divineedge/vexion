import { Router, type Request, type Response, type NextFunction } from "express";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { isAdminRole } from "../lib/roles";
import { HrError } from "../lib/hrAccess";
import { createQuoteLink, listQuoteLinks, resolvePublicQuoteLink, updateQuoteLink } from "../lib/quoteLinks";
import { z } from "zod";

export const publicQuoteLinksRouter = Router();
const attempts = new Map<string, { until: number; count: number }>();
publicQuoteLinksRouter.use("/public/quote-links", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  const now = Date.now(), key = `${req.ip}:${req.method}`;
  let entry = attempts.get(key);
  if (!entry || entry.until < now) { entry = { until: now + 60000, count: 0 }; attempts.set(key, entry); }
  if (++entry.count > 60) { res.status(429).json({ error: "Please wait before trying again" }); return; }
  if (attempts.size > 10000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
  next();
});
publicQuoteLinksRouter.get("/public/quote-links/:code", async (req, res) => {
  res.json(await resolvePublicQuoteLink(String(req.params.code)));
});

const router = Router();
router.use("/marketing/quote-links", async (req, res, next) => {
  if (!await isAdminRole(getTenantId(req), getUserId(req))) { res.status(403).json({ error: "Office access required" }); return; }
  next();
});
router.get("/marketing/quote-links", async (req, res) => {
  res.json({ links: await listQuoteLinks(getTenantId(req)) });
});
router.post("/marketing/quote-links", async (req, res) => {
  res.status(201).json(await createQuoteLink(getTenantId(req), getUserId(req), req.body ?? {}));
});
router.patch("/marketing/quote-links/:id", async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  res.json(await updateQuoteLink(getTenantId(req), id, req.body ?? {}));
});

function errors(error: unknown, _req: Request, res: Response, next: NextFunction) {
  if (error instanceof HrError) { res.status(error.status).json({ error: error.message }); return; }
  if (error instanceof z.ZodError) { res.status(400).json({ error: error.issues.map(i => i.message).join("; ") }); return; }
  next(error);
}
router.use(errors);
publicQuoteLinksRouter.use(errors);
export default router;
