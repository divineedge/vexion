import { Router } from "express";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { isAdminRole } from "../lib/roles";
import { requireVerifiedStaff } from "../lib/verifiedStaff";
import {
  listDocumentViews,
  recordEmailOpen,
  recordLinkClick,
  resolveTrackedLink,
  trackingPixelGif,
  type DocumentKind,
} from "../lib/customerViewTracking";

const router = Router();

router.get("/public/email/open/:token.gif", async (req, res) => {
  await recordEmailOpen(req, String(req.params.token).replace(/\.gif$/i, "")).catch(() => undefined);
  res.set({ "Content-Type": "image/gif", "Cache-Control": "no-store" }).end(trackingPixelGif());
});

router.get("/public/l/:token", async (req, res) => {
  const link = await resolveTrackedLink(String(req.params.token));
  if (!link) { res.status(404).send("This link is not available."); return; }
  await recordLinkClick(req, link).catch(() => undefined);
  res.redirect(302, link.destination);
});

router.get("/document-views", requireVerifiedStaff, async (req, res) => {
  const tenantId = getTenantId(req);
  if (!await isAdminRole(tenantId, getUserId(req))) {
    res.status(403).json({ error: "Office access required" });
    return;
  }
  const type = String(req.query.type);
  const id = Number(req.query.id);
  if (!["invoice", "estimate"].includes(type) || !Number.isInteger(id) || id < 1) {
    res.status(400).json({ error: "Choose a valid invoice or estimate" });
    return;
  }
  const data = await listDocumentViews(tenantId, type as DocumentKind, id);
  if (!data) { res.status(404).json({ error: "Document not found" }); return; }
  res.json(data);
});

export default router;
