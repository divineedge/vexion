/**
 * Monthly and yearly customer tenure.
 * Recurring service and one-time jobs stay in separate figures.
 */

import { Router, type IRouter } from "express";
import { sql, eq } from "drizzle-orm";
import { db, tenantsTable } from "@workspace/db";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { customLineSum } from "../lib/customLineItems";
import { isAdminRole } from "../lib/roles";
import { getCachedReport } from "../lib/reportsCache";
import {
  buildTenureReport,
  jobBusinessCost,
  tenantToday,
  type ServiceKind,
  type TenureCampaign,
  type TenureGrain,
  type TenureInvoice,
  type TenureJob,
  type TenurePlan,
  type TenureReward,
} from "../lib/serviceTenureReport";

const router: IRouter = Router();

async function requireAdmin(tenantId: number, userId: number, res: import("express").Response): Promise<boolean> {
  const ok = await isAdminRole(tenantId, userId);
  if (!ok) res.status(403).json({ error: "Reports are restricted to owner/admin roles" });
  return ok;
}

function asArray(value: unknown): Record<string, unknown>[] {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return []; }
  }
  if (!Array.isArray(value)) return [];
  return value.filter((row): row is Record<string, unknown> => !!row && typeof row === "object" && !Array.isArray(row));
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function numOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function text(value: unknown): string | null {
  if (value == null) return null;
  const parsed = String(value);
  return parsed === "" ? null : parsed;
}

function kindOf(value: unknown): ServiceKind | null {
  return value === "recurring" || value === "one_time" ? value : null;
}

function mapJob(raw: Record<string, unknown>): TenureJob | null {
  const id = Number(raw.id);
  const customerId = Number(raw.customerId);
  const kind = kindOf(raw.kind);
  if (!Number.isInteger(id) || !Number.isInteger(customerId) || !kind) return null;
  return {
    id,
    customerId,
    customerName: text(raw.customerName) ?? "",
    title: text(raw.title) ?? "",
    kind,
    status: text(raw.status) ?? "",
    completedOn: text(raw.completedOn),
    scheduledOn: text(raw.scheduledOn),
    cost: jobBusinessCost({
      clockLabor: numOrNull(raw.clockLabor),
      revenue: num(raw.revenue),
      partsSell: num(raw.partsSell),
      customSell: num(raw.customSell),
      p4pPct: num(raw.p4pPct),
      partsCost: num(raw.partsCost),
      customCost: num(raw.customCost),
      fuelCost: num(raw.fuelCost),
      otherCost: num(raw.otherCost),
    }),
  };
}

function mapPlan(raw: Record<string, unknown>): TenurePlan | null {
  const customerId = Number(raw.customerId);
  const startOn = text(raw.startOn);
  if (!Number.isInteger(customerId) || !startOn) return null;
  return { id: Number(raw.id), customerId, customerName: text(raw.customerName) ?? "", startOn, cancelledOn: text(raw.cancelledOn) };
}

function mapInvoice(raw: Record<string, unknown>): TenureInvoice | null {
  const customerId = Number(raw.customerId);
  const kind = kindOf(raw.kind);
  const on = text(raw.on);
  if (!Number.isInteger(customerId) || !kind || !on) return null;
  return { id: Number(raw.id), customerId, customerName: text(raw.customerName) ?? "", kind, on };
}

function mapReward(raw: Record<string, unknown>): TenureReward | null {
  const customerId = Number(raw.customerId);
  const earnedOn = text(raw.earnedOn);
  if (!Number.isInteger(customerId) || !earnedOn) return null;
  return { customerId, customerName: text(raw.customerName) ?? "", amount: num(raw.amount), earnedOn };
}

function mapCampaign(raw: Record<string, unknown>): TenureCampaign | null {
  const id = Number(raw.id);
  if (!Number.isInteger(id)) return null;
  const customers = asArray(raw.customers).flatMap(customer => {
    const customerId = Number(customer.customerId);
    if (!Number.isInteger(customerId)) return [];
    return [{ customerId, customerName: text(customer.customerName) ?? "" }];
  });
  return { id, budget: num(raw.budget), customers };
}

router.get("/reports/service-tenure", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await requireAdmin(tenantId, userId, res))) return;

  const query = req.query as Record<string, string | undefined>;
  const grain: TenureGrain | null = query.grain == null || query.grain === "" || query.grain === "month"
    ? "month"
    : query.grain === "year"
      ? "year"
      : null;
  if (!grain) {
    res.status(400).json({ error: "grain must be month or year" });
    return;
  }
  const period = query.period?.trim() || null;

  const [tenant] = await db.select({ timezone: tenantsTable.timezone, p4pMasterPercentage: tenantsTable.p4pMasterPercentage })
    .from(tenantsTable)
    .where(eq(tenantsTable.id, tenantId))
    .limit(1);
  if (!tenant) {
    res.status(404).json({ error: "Company not found" });
    return;
  }
  const timezone = tenant.timezone || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    res.status(500).json({ error: "Company timezone is invalid" });
    return;
  }
  const today = tenantToday(timezone);
  const probe = buildTenureReport({ today, grain, period, jobs: [], plans: [], invoices: [], rewards: [], campaigns: [] });
  if (!probe.ok) {
    res.status(400).json({ error: probe.error });
    return;
  }

  const globalPct = tenant.p4pMasterPercentage ?? 0;
  const { data, generatedAt, cached } = await getCachedReport(tenantId, "service-tenure", { grain, period: period ?? "", today }, async () => {
    const loaded = await db.execute(sql`
      SELECT
        COALESCE((
          SELECT json_agg(json_build_object(
            'id', j.id,
            'customerId', j.customer_id,
            'customerName', c.name,
            'title', j.title,
            'kind', CASE WHEN j.plan_id IS NOT NULL OR j.recurrence_parent_id IS NOT NULL OR j.recurrence_rule IS NOT NULL THEN 'recurring' ELSE 'one_time' END,
            'status', j.status,
            'completedOn', CASE WHEN j.completed_at IS NULL THEN NULL ELSE to_char(j.completed_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD') END,
            'scheduledOn', CASE WHEN j.scheduled_at IS NULL THEN NULL ELSE to_char(j.scheduled_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD') END,
            'clockLabor', (
              SELECT SUM(EXTRACT(EPOCH FROM (COALESCE(st.adjusted_stopped_at, st.stopped_at) - COALESCE(st.adjusted_started_at, st.started_at))) / 3600.0 * COALESCE(u.hourly_rate, 0))
              FROM sub_timers st
              JOIN users u ON u.id = st.user_id AND u.tenant_id = st.tenant_id
              WHERE st.job_id = j.id AND st.tenant_id = j.tenant_id
                AND COALESCE(st.adjusted_stopped_at, st.stopped_at) IS NOT NULL
                AND COALESCE(st.adjusted_started_at, st.started_at) IS NOT NULL
            ),
            'revenue', COALESCE((SELECT i.total FROM invoices i WHERE i.job_id = j.id AND i.tenant_id = j.tenant_id AND i.archived_at IS NULL ORDER BY i.id DESC LIMIT 1), j.total_amount, 0),
            'partsSell', COALESCE((SELECT SUM(CASE WHEN COALESCE(part->>'total','') ~ '^[0-9]+(\\.[0-9]+)?$' THEN (part->>'total')::numeric ELSE 0 END) FROM jsonb_array_elements(COALESCE(j.job_parts, '[]'::jsonb)) part), 0),
            'customSell', ${customLineSum(sql`COALESCE((SELECT i.line_items FROM invoices i WHERE i.job_id = j.id AND i.tenant_id = j.tenant_id AND i.archived_at IS NULL ORDER BY i.id DESC LIMIT 1), j.line_items)`, "sell")},
            'p4pPct', COALESCE(b.p4p_percentage, ${globalPct}),
            'partsCost', COALESCE((SELECT SUM(CASE
              WHEN COALESCE(part->'_stockUsage'->>'total','') ~ '^[0-9]+(\\.[0-9]+)?$' THEN (part->'_stockUsage'->>'total')::numeric
              WHEN COALESCE(part->>'costPrice','') ~ '^[0-9]+(\\.[0-9]+)?$' AND COALESCE(part->>'quantity','') ~ '^[0-9]+(\\.[0-9]+)?$' THEN (part->>'costPrice')::numeric * (part->>'quantity')::numeric
              ELSE 0 END) FROM jsonb_array_elements(COALESCE(j.job_parts, '[]'::jsonb)) part), 0),
            'customCost', ${customLineSum(sql`COALESCE((SELECT i.line_items FROM invoices i WHERE i.job_id = j.id AND i.tenant_id = j.tenant_id AND i.archived_at IS NULL ORDER BY i.id DESC LIMIT 1), j.line_items)`, "cost")},
            'fuelCost', COALESCE((SELECT SUM(f.cost) FROM equipment_fuel_logs f WHERE f.job_id = j.id AND f.tenant_id = j.tenant_id), 0),
            'otherCost', COALESCE((SELECT SUM(o.amount) FROM job_other_costs o WHERE o.job_id = j.id AND o.tenant_id = j.tenant_id AND o.voided_at IS NULL), 0)
          ))
          FROM jobs j
          JOIN customers c ON c.id = j.customer_id AND c.tenant_id = j.tenant_id
          LEFT JOIN blueprints b ON b.id = j.blueprint_id AND b.tenant_id = j.tenant_id
          WHERE j.tenant_id = ${tenantId}
            AND j.archived_at IS NULL
            AND c.archived_at IS NULL
            AND c.merged_into_customer_id IS NULL
            AND c.record_kind = 'customer'
        ), '[]'::json) AS jobs,
        COALESCE((
          SELECT json_agg(json_build_object(
            'id', cp.id,
            'customerId', cp.customer_id,
            'customerName', c.name,
            'startOn', to_char(cp.start_date AT TIME ZONE ${timezone}, 'YYYY-MM-DD'),
            'cancelledOn', CASE WHEN cp.status = 'cancelled' THEN to_char(cp.updated_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD') ELSE NULL END
          ))
          FROM customer_plans cp
          JOIN customers c ON c.id = cp.customer_id AND c.tenant_id = cp.tenant_id
          WHERE cp.tenant_id = ${tenantId}
            AND c.archived_at IS NULL
            AND c.merged_into_customer_id IS NULL
            AND c.record_kind = 'customer'
        ), '[]'::json) AS plans,
        COALESCE((
          SELECT json_agg(json_build_object(
            'id', i.id,
            'customerId', i.customer_id,
            'customerName', c.name,
            'kind', CASE
              WHEN i.plan_id IS NOT NULL OR i.generated_from_template_id IS NOT NULL THEN 'recurring'
              WHEN j.id IS NOT NULL AND (j.plan_id IS NOT NULL OR j.recurrence_parent_id IS NOT NULL OR j.recurrence_rule IS NOT NULL) THEN 'recurring'
              WHEN j.id IS NOT NULL THEN 'one_time'
              ELSE NULL END,
            'on', COALESCE(to_char(i.invoice_date, 'YYYY-MM-DD'), to_char(i.billing_date, 'YYYY-MM-DD'), to_char(i.created_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD'))
          ))
          FROM invoices i
          JOIN customers c ON c.id = i.customer_id AND c.tenant_id = i.tenant_id
          LEFT JOIN jobs j ON j.id = i.job_id AND j.tenant_id = i.tenant_id AND j.archived_at IS NULL
          WHERE i.tenant_id = ${tenantId}
            AND i.archived_at IS NULL
            AND i.status NOT IN ('draft', 'void', 'cancelled')
            AND c.archived_at IS NULL
            AND c.merged_into_customer_id IS NULL
            AND c.record_kind = 'customer'
        ), '[]'::json) AS invoices,
        COALESCE((
          SELECT json_agg(json_build_object(
            'customerId', r.customer_id,
            'customerName', c.name,
            'amount', r.amount,
            'earnedOn', to_char(r.earned_at AT TIME ZONE ${timezone}, 'YYYY-MM-DD')
          ))
          FROM acquisition_rewards r
          JOIN customers c ON c.id = r.customer_id AND c.tenant_id = r.tenant_id
          WHERE r.tenant_id = ${tenantId}
            AND c.archived_at IS NULL
            AND c.merged_into_customer_id IS NULL
            AND c.record_kind = 'customer'
        ), '[]'::json) AS rewards,
        COALESCE((
          SELECT json_agg(json_build_object(
            'id', mc.id,
            'budget', mc.budget,
            'customers', COALESCE((
              SELECT json_agg(json_build_object('customerId', cc.customer_id, 'customerName', c.name))
              FROM campaign_customers cc
              JOIN customers c ON c.id = cc.customer_id AND c.tenant_id = cc.tenant_id
              WHERE cc.campaign_id = mc.id AND cc.tenant_id = mc.tenant_id
                AND c.archived_at IS NULL
                AND c.merged_into_customer_id IS NULL
                AND c.record_kind = 'customer'
            ), '[]'::json)
          ))
          FROM marketing_campaigns mc
          WHERE mc.tenant_id = ${tenantId}
        ), '[]'::json) AS campaigns
    `);
    const row = (loaded.rows[0] ?? {}) as Record<string, unknown>;
    const built = buildTenureReport({
      today,
      grain,
      period,
      jobs: asArray(row.jobs).flatMap(item => { const job = mapJob(item); return job ? [job] : []; }),
      plans: asArray(row.plans).flatMap(item => { const plan = mapPlan(item); return plan ? [plan] : []; }),
      invoices: asArray(row.invoices).flatMap(item => { const invoice = mapInvoice(item); return invoice ? [invoice] : []; }),
      rewards: asArray(row.rewards).flatMap(item => { const reward = mapReward(item); return reward ? [reward] : []; }),
      campaigns: asArray(row.campaigns).flatMap(item => { const campaign = mapCampaign(item); return campaign ? [campaign] : []; }),
    });
    if (!built.ok) throw new Error(built.error);
    return built.report;
  });

  res.json({ ...data, timezone, generatedAt, cached });
});

export default router;
