import { Router, type IRouter } from "express";
import { getTenantId } from "../lib/tenantHelper";
import { listStripeLedger } from "../lib/bookkeeperLists";

const router: IRouter = Router();

router.get("/payments", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const page = typeof req.query.page === "string" ? req.query.page : undefined;
  const limit = typeof req.query.limit === "string" ? req.query.limit : undefined;
  res.json(await listStripeLedger(tenantId, true, { page, limit }));
});

export default router;
