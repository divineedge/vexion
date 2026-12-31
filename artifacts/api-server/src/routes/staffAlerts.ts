import { Router, type IRouter } from "express";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { handleStaffAlert, listStaffAlerts } from "../lib/staffAlerts";
import { createStaffWebPushRouter } from "../lib/staffWebPush";

const router: IRouter = Router();
router.use(createStaffWebPushRouter());

router.get("/staff-alerts", async (req, res): Promise<void> => {
  res.json(await listStaffAlerts(getTenantId(req), getUserId(req)));
});

router.post("/staff-alerts/handle", async (req, res): Promise<void> => {
  const source = String(req.body?.source ?? "");
  const rawId = req.body?.sourceId;
  const sourceId = typeof rawId === "string" && rawId.includes("-") ? rawId : Number(rawId);
  const result = await handleStaffAlert(getTenantId(req), getUserId(req), source, sourceId);
  if ("error" in result) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json(result);
});

export default router;
