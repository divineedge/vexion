import { saveDraft } from "./aiEmployeeDrafts";
import { listInvoiceIntakeForBookkeeper } from "./bookkeeperLists";
import {
  InvoiceHistoryError,
  archiveVendorInvoice,
  deleteVendorInvoice,
  invoiceIdFromChange,
  invoiceIsArchived,
  listVendorInvoices,
  updateVendorInvoice,
  viewVendorInvoice,
} from "./vendorInvoiceHistory";
import { readDueFilter, wantsDueFilter } from "./vendorInvoiceTerms";
import {
  readInventoryListFilter,
  readInventorySearchQuery,
  searchInvoiceIntakeInventory,
} from "./invoiceIntakeInventory";
import {
  InventoryReceiptError,
  createInventoryPartFromInvoiceLine,
  createInventoryReceipt,
  linkInvoiceLineToInventory,
  listInventoryReceipts,
} from "./inventoryReceipts";

export function wantsPagedInvoiceIntake(change: Record<string, unknown> | undefined): boolean {
  return change != null && (change.page !== undefined || change.limit !== undefined);
}

type WorkResult =
  | { ok: true; data: Record<string, unknown>; commit?: () => Promise<Record<string, unknown>> }
  | { ok: false; status: number; error: string };

function fail(error: unknown): WorkResult {
  if (error instanceof InvoiceHistoryError || error instanceof InventoryReceiptError) return { ok: false, status: error.status, error: error.message };
  throw error;
}

function withoutPartDollarFields(payload: Record<string, unknown>): Record<string, unknown> {
  const next = { ...payload };
  delete next.unitCost;
  delete next.taxInclusiveUnitCost;
  delete next.costPrice;
  delete next.markupPct;
  delete next.pricePerFoot;
  delete next.markedUpPrice;
  delete next.unitPrice;
  return next;
}

export async function buildInvoiceIntakeDraft(
  tenantId: number,
  change: Record<string, unknown> | undefined,
): Promise<{ ok: true; payload: Record<string, unknown>; targetId: number | null } | { ok: false; status: number; error: string }> {
  const input = change ?? {};
  const invoiceId = invoiceIdFromChange(input);
  if (!invoiceId) return { ok: false, status: 400, error: "invoiceId is required" };
  try {
    const current = await viewVendorInvoice(tenantId, invoiceId, { dollars: true, includeChoices: false });
    if (input.action === "archive") {
      if (await invoiceIsArchived(tenantId, invoiceId)) return { ok: false, status: 404, error: "Invoice not found" };
      return {
        ok: true,
        targetId: null,
        payload: { area: "invoiceIntake", invoiceId, action: "archive", name: current.invoiceNumber || invoiceId },
      };
    }
    if (input.action === "delete") {
      if (input.confirm !== true) return { ok: false, status: 400, error: "Confirm that you want to delete this invoice." };
      if (current.importedIntoInventory && input.confirmInventory !== true) {
        return { ok: false, status: 409, error: "Costs from this invoice were already pulled into inventory. Confirm again to delete it." };
      }
      return {
        ok: true,
        targetId: null,
        payload: { area: "invoiceIntake", invoiceId, action: "delete", confirm: true, confirmInventory: input.confirmInventory === true, name: current.invoiceNumber || invoiceId },
      };
    }
    if (input.action === "create_receipt") {
      return {
        ok: true,
        targetId: null,
        payload: { area: "invoiceIntake", invoiceId, action: "create_receipt", name: current.invoiceNumber || invoiceId },
      };
    }
    if (input.action === "create_inventory_part") {
      const lineId = typeof input.lineId === "string" ? input.lineId : "";
      if (!lineId) return { ok: false, status: 400, error: "lineId is required" };
      return {
        ok: true,
        targetId: null,
        payload: {
          area: "invoiceIntake",
          invoiceId,
          action: "create_inventory_part",
          lineId,
          name: input.name,
          sku: input.sku,
          unit: input.unit,
          unitCost: input.unitCost ?? input.taxInclusiveUnitCost ?? input.costPrice,
          taxInclusiveUnitCost: input.taxInclusiveUnitCost,
          costPrice: input.costPrice,
          markupPct: input.markupPct,
          description: input.description,
          category: input.category,
          typeId: input.typeId,
          type: input.type ?? input.typeName,
          sizeId: input.sizeId,
          size: input.size ?? input.sizeName,
          material: input.material,
          scheduleRating: input.scheduleRating,
          vendorId: input.vendorId,
          vendor: input.vendor ?? input.vendorName,
          purchaseSize: input.purchaseSize,
          purchaseUnit: input.purchaseUnit,
          usageUnit: input.usageUnit,
          coverageAmount: input.coverageAmount,
          coverageUnit: input.coverageUnit,
          applicationRate: input.applicationRate,
          applicationRateUnit: input.applicationRateUnit,
          applicationRateArea: input.applicationRateArea,
          applicationRateAreaUnit: input.applicationRateAreaUnit,
          reorderPoint: input.reorderPoint,
          commissionPct: input.commissionPct,
          lengthReceived: input.lengthReceived,
          pricePerFoot: input.pricePerFoot,
          stockAlerts: input.stockAlerts,
          availableForBlueprint: input.availableForBlueprint,
          title: current.invoiceNumber || invoiceId,
        },
      };
    }
    if (input.action === "link_inventory") {
      const lineId = typeof input.lineId === "string" ? input.lineId : "";
      if (!lineId) return { ok: false, status: 400, error: "lineId is required" };
      return {
        ok: true,
        targetId: null,
        payload: { area: "invoiceIntake", invoiceId, action: "link_inventory", lineId, inventoryItemId: input.inventoryItemId, name: current.invoiceNumber || invoiceId },
      };
    }
    return {
      ok: true,
      targetId: null,
      payload: {
        area: "invoiceIntake",
        invoiceId,
        action: "edit",
        name: String(input.invoiceNumber ?? current.invoiceNumber ?? invoiceId),
        vendorId: input.vendorId ?? current.vendorId,
        vendorName: input.vendorName ?? current.vendorName,
        invoiceNumber: input.invoiceNumber ?? current.invoiceNumber,
        invoiceDate: input.invoiceDate ?? current.invoiceDate,
        totalAmount: input.totalAmount ?? current.totalAmount,
        taxAmount: input.taxAmount ?? current.taxAmount,
        shippingAmount: input.shippingAmount ?? current.shippingAmount,
        paymentStatus: input.paymentStatus ?? current.paymentStatus,
        terms: input.terms ?? input.paymentTerms ?? current.terms,
        dueDate: input.dueDate ?? current.dueDate,
        lines: Array.isArray(input.lines) ? input.lines : current.lines,
      },
    };
  } catch (error) {
    const failed = fail(error);
    if (!failed.ok) return failed;
    throw error;
  }
}

export async function applyInvoiceIntakeChange(tenantId: number, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const invoiceId = invoiceIdFromChange(payload);
  if (!invoiceId) throw new InvoiceHistoryError(400, "invoiceId is required");
  try {
    return await applyInvoiceIntakeChangeInner(tenantId, invoiceId, payload);
  } catch (error) {
    if (error instanceof InventoryReceiptError) throw new InvoiceHistoryError(error.status, error.message, error.extra);
    throw error;
  }
}

async function applyInvoiceIntakeChangeInner(tenantId: number, invoiceId: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (payload.action === "archive") {
    return archiveVendorInvoice(tenantId, invoiceId);
  }
  if (payload.action === "delete") {
    return deleteVendorInvoice(tenantId, invoiceId, { confirm: payload.confirm === true, confirmInventory: payload.confirmInventory === true });
  }
  if (payload.action === "create_receipt") {
    return createInventoryReceipt(tenantId, invoiceId) as Promise<Record<string, unknown>>;
  }
  if (payload.action === "create_inventory_part") {
    return createInventoryPartFromInvoiceLine(tenantId, invoiceId, String(payload.lineId ?? ""), payload) as Promise<Record<string, unknown>>;
  }
  if (payload.action === "link_inventory") {
    return linkInvoiceLineToInventory(tenantId, invoiceId, String(payload.lineId ?? ""), payload.inventoryItemId) as Promise<Record<string, unknown>>;
  }
  return updateVendorInvoice(tenantId, invoiceId, payload) as Promise<Record<string, unknown>>;
}

export async function invoiceIntakeWork(input: {
  tenantId: number;
  employeeId: number;
  mode: "view" | "edit";
  recordId?: number;
  recordKey?: string;
  change?: Record<string, unknown>;
  draftOnly?: boolean;
  holdDraft?: boolean;
  reportAmounts?: boolean;
}): Promise<WorkResult> {
  const dollars = input.reportAmounts === true;
  const change = input.recordKey && !invoiceIdFromChange(input.change)
    ? { ...(input.change ?? {}), invoiceId: input.recordKey }
    : input.change;
  const invoiceId = invoiceIdFromChange(change, input.recordKey);
  try {
    if (input.mode === "view") {
      if (change?.kind === "receipts") {
        return { ok: true, data: await listInventoryReceipts(input.tenantId, { dollars, invoiceId: invoiceId ?? undefined }) };
      }
      if (change?.kind === "inventory") {
        const selected = Number(change.id ?? change.inventoryItemId);
        const page = Number(change.page);
        const limit = Number(change.limit);
        return {
          ok: true,
          data: await searchInvoiceIntakeInventory(input.tenantId, {
            q: readInventorySearchQuery(change),
            id: Number.isInteger(selected) && selected > 0 ? selected : undefined,
            page: Number.isInteger(page) && page > 0 ? page : undefined,
            limit: Number.isInteger(limit) && limit > 0 ? limit : undefined,
            suggestName: typeof change.suggestName === "string" ? change.suggestName : typeof change.name === "string" ? change.name : undefined,
            suggestSku: typeof change.suggestSku === "string" ? change.suggestSku : typeof change.sku === "string" ? change.sku : undefined,
            dollars,
          }),
        };
      }
      if (invoiceId) {
        const record = await viewVendorInvoice(input.tenantId, invoiceId, {
          dollars,
          fileBase: `/api/ai-employee-api/v1/invoice-intake/${invoiceId}/file`,
        });
        return { ok: true, data: record as Record<string, unknown> };
      }
      if (wantsPagedInvoiceIntake(change)) {
        return { ok: true, data: await listInvoiceIntakeForBookkeeper(input.tenantId, dollars, change) };
      }
      return { ok: true, data: await listVendorInvoices(input.tenantId, {
        dollars,
        filter: wantsDueFilter(change) ? readDueFilter(change) : undefined,
        inventory: readInventoryListFilter(change),
      }) };
    }
    const built = await buildInvoiceIntakeDraft(input.tenantId, change);
    if (!built.ok) return built;
    const payload = !dollars && built.payload.action === "create_inventory_part"
      ? withoutPartDollarFields(built.payload)
      : built.payload;
    if (input.draftOnly) {
      if (input.holdDraft) {
        return { ok: true, data: { draft: true, kind: "area_change", targetId: null, payload, ...payload } };
      }
      const draft = await saveDraft({
        tenantId: input.tenantId,
        employeeId: input.employeeId,
        kind: "area_change",
        payload,
        targetId: null,
        forcePending: true,
      });
      return { ok: true, data: { draftId: draft.id, status: draft.status, ...payload } };
    }
    return {
      ok: true,
      data: payload,
      commit: async () => applyInvoiceIntakeChange(input.tenantId, payload),
    };
  } catch (error) {
    return fail(error);
  }
}
