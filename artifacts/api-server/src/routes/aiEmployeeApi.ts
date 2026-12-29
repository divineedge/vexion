import { Router, type IRouter } from "express";
import { AI_AREAS, aiEmployeeDraftOnly, aiEmployeeMay, type AiAreaId } from "../lib/aiEmployeeAccess";
import { authorizeAiEmployeeApi, publicEmployeeApiIdentity } from "../lib/aiEmployeeCredentials";
import { connectedAiRefusal } from "../lib/connectedAiIsolation";
import { prepareAiWork } from "../lib/aiEmployeeWork";
import { contextIsSafe } from "../lib/aiEmployeeWall";
import { logger } from "../lib/logger";

const router: IRouter = Router();

router.get("/ai-employee-api/v1/me", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  res.json(publicEmployeeApiIdentity(auth.context));
});

router.post("/ai-employee-api/v1/work", async (req, res): Promise<void> => {
  const auth = await authorizeAiEmployeeApi(req);
  if (!auth.ok) { res.status(auth.status).json({ error: auth.error }); return; }
  const isolated = connectedAiRefusal({ tenantId: auth.context.tenantId, body: req.body, query: req.query });
  if (!isolated.ok) { res.status(isolated.status).json({ error: isolated.error }); return; }
  if (req.body?.employeeId !== undefined && Number(req.body.employeeId) !== auth.context.employeeId) {
    res.status(403).json({ error: "This credential cannot act as another AI employee" });
    return;
  }
  const area = typeof req.body?.area === "string" ? req.body.area : "";
  const mode = typeof req.body?.mode === "string" ? req.body.mode : "";
  if (!AI_AREAS.some((item) => item.id === area) || (mode !== "view" && mode !== "edit")) {
    res.status(400).json({ error: "Choose an area and view or edit" });
    return;
  }
  if (!aiEmployeeMay(auth.context.grants, area, mode)) {
    logger.info({ tenantId: auth.context.tenantId, employeeId: auth.context.employeeId, area, mode, status: "denied" }, "ai employee api work");
    res.status(403).json({ error: "This AI employee cannot use that area" });
    return;
  }
  const recordId = req.body?.recordId === undefined || req.body?.recordId === null ? undefined : Number(req.body.recordId);
  const change = req.body?.change && typeof req.body.change === "object" && !Array.isArray(req.body.change)
    ? req.body.change as Record<string, unknown>
    : undefined;
  const prepared = await prepareAiWork({
    tenantId: auth.context.tenantId,
    employeeId: auth.context.employeeId,
    area: area as AiAreaId,
    mode,
    recordId,
    change,
    draftOnly: mode === "edit" && aiEmployeeDraftOnly(auth.context.grants, area),
    grants: auth.context.grants,
  });
  if (!prepared.ok) { res.status(prepared.status).json({ error: prepared.error }); return; }
  if (!contextIsSafe(prepared.data)) { res.status(500).json({ error: "Work context was blocked" }); return; }
  let record: Record<string, unknown>;
  try {
    record = prepared.commit ? await prepared.commit() : prepared.data;
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    if (status >= 500) throw error;
    res.status(status).json({ error: (error as Error).message });
    return;
  }
  if (!contextIsSafe(record)) { res.status(500).json({ error: "Work context was blocked" }); return; }
  logger.info({ tenantId: auth.context.tenantId, employeeId: auth.context.employeeId, area, mode, status: "allowed" }, "ai employee api work");
  res.json({ employeeId: auth.context.employeeId, area, mode, record });
});

export default router;
