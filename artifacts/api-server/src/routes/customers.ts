import { assertSoftwareCapacity, withSoftwareCapacity } from "../lib/experienceCore";
import { customerListPage } from "../lib/customerListPage";
import { presentCustomerBilling } from "../lib/bookkeeperLists";
import { customerListAddress } from "../lib/customerListAddress";
import { listedPropertyCount, listedPropertyCounts, normalizeServiceStreet } from "../lib/listedProperties";
import { findPropertyAddressMatch, propertyExistsBody } from "../lib/propertyMatch";
import { assertCustomerPlanLimit, CustomerPlanLimitError, readCustomerPlanUsage } from "../lib/customerCapacity";
import { parseEngagement } from "../lib/leadRelationship";
import {
  accountKindOf,
  contactsForCustomers,
  ensureCustomerContactSchema,
  officeCallContact,
  readAccountKind,
  readContacts,
  replaceCustomerContacts,
  type StoredContact,
} from "../lib/customerContacts";
import { importedCustomerAddresses, importedServiceProperty } from "../lib/customerImportAddress";
import { saveAcquisitionAttribution } from "../lib/acquisitionRewards";
import { loadTagLibrary } from "../lib/customerTagAttach";
import { attachSettingsTags, reconcileCustomerTags } from "../lib/customerTags";
import {customerMergePreview,mergeCustomers} from '../lib/customerMerge';
import { duplicateCustomerConflict, explicitDuplicateOverride, formatPostalAddress } from '../lib/customerDuplicate';
import { HrError } from '../lib/hrAccess';
import type { ImportDuplicateConflict } from '../lib/importExport';
import {z} from 'zod';
import { Router, type IRouter, type Request } from "express";
import { db, customersTable, propertiesTable, jobsTable, invoicesTable, estimatesTable, activityLogTable, propertyOwnershipHistoryTable, customerOtpSessionsTable, stopServiceFlagsTable, communicationsLogTable, tenantsTable } from "@workspace/db";
import { eq, and, or, ilike, sql, desc, isNull, isNotNull, ne, inArray } from "drizzle-orm";
import { customerColumnsWithoutHidden, isHiddenColumnMissing } from "../lib/customerVisibility";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { syncCustomerToMailchimp } from "../lib/mailchimpSync";
import { isAdminRole } from "../lib/roles";
import { customerAdSourceError } from "./ads";
import { customerPreferenceUpdates } from "../lib/deliveryFee";
import { applyReviewUpdates, presentCustomerReviews } from "../lib/customerReviews";
import { getStripeClient } from "../lib/stripe";
import { authorizeSavedCard } from "../lib/cardAuthorization";
import { sendSms, type SmsProviderConfig } from "../lib/smsProvider";
import { storedPhone, storedPhoneOrNull } from "@workspace/phone-format";
import { phoneColumnContainsDigits } from "../lib/phoneMatch";
import { customerLinkedPropertySearch } from "../lib/directoryCrossSearch";
import { customerCallDispatchNoteSearch } from "../lib/callDispatchNotes";
import { type EmailProviderConfig } from "../lib/emailProvider";
import { CustomerDeleteBlocked, CustomerDeleteSchemaError, permanentlyDeleteCustomer } from "../lib/customerPermanentDelete";
import { logger } from "../lib/logger";
import { customerPortalLoginUrlFromBase } from "../lib/publicPortalUrl";
import { tenantPortalBase, tenantPortalHref } from "../lib/tenantPortalUrl";
import { invalidateTenantReportCache } from "../lib/reportsCache";
import { geocodeAddress } from "./properties";
import { MAILING_PROPERTY_ERROR, resolveMailingChoice } from "../lib/mailingAddress";
import {
  importUpload,
  handleExportRequest,
  handleImportPreview,
  handleImportCommit,
  requireString,
  optionalString,
  optionalBoolean,
  registerImportExportConfig,
  type ImportExportEntityConfig,
} from "../lib/importExport";

const router: IRouter = Router();
router.use("/customers", async (_req, _res, next) => {
  try {
    await ensureCustomerContactSchema();
    next();
  } catch (error) {
    logger.error({ err: error }, "Customer contact storage could not be prepared");
    next(error);
  }
});
router.use('/customers/:id',async(req,res,next)=>{
 if(!['POST','PATCH','DELETE','PUT'].includes(req.method)){next();return;}
 const id=Number(req.params.id);
 if(!Number.isSafeInteger(id)||id<=0){next();return;}
 const [customer]=await db.select({primaryId:customersTable.mergedIntoCustomerId}).from(customersTable).where(and(eq(customersTable.tenantId,getTenantId(req)),eq(customersTable.id,id)));
 if(customer?.primaryId){res.status(409).json({error:'This customer was merged. Use the retained customer record.',primaryId:customer.primaryId});return;}
 next();
});
router.get('/customers/:id/merge-preview',async(req,res)=>{
 const tenant=getTenantId(req);
 if(!await isAdminRole(tenant,getUserId(req))){res.status(403).json({error:'Owner/admin access is required to merge customers'});return;}
 const id=z.coerce.number().int().positive().parse(req.params.id),sourceId=z.coerce.number().int().positive().parse(req.query.sourceId);
 res.json(await customerMergePreview(tenant,id,sourceId));
});
router.post('/customers/:id/merge',async(req,res)=>{
 const tenant=getTenantId(req),actor=getUserId(req);
 if(!await isAdminRole(tenant,actor)){res.status(403).json({error:'Owner/admin access is required to merge customers'});return;}
 const id=z.coerce.number().int().positive().parse(req.params.id);
 const {sourceId}=z.object({sourceId:z.number().int().positive(),confirm:z.literal(true)}).strict().parse(req.body);
 res.json(await mergeCustomers(tenant,actor,id,sourceId));
});
router.post('/customers/merge', async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const actorId = getUserId(req);
  if (!await isAdminRole(tenantId, actorId)) {
    res.status(403).json({ error: 'Owner/admin access is required to merge customers' });
    return;
  }
  const body = z.object({
    primaryCustomerId: z.number().int().positive(),
    duplicateCustomerId: z.number().int().positive().optional(),
    incoming: z.record(z.string(), z.unknown()).optional(),
    company_id: z.unknown().optional(),
  }).parse(req.body);
  try {
    let duplicateCustomerId = body.duplicateCustomerId;
    if (duplicateCustomerId == null) {
      if (!body.incoming) {
        res.status(400).json({ error: 'duplicateCustomerId or incoming customer details are required' });
        return;
      }
      duplicateCustomerId = await insertIncomingCustomer(tenantId, body.incoming, body.primaryCustomerId);
    }
    try {
      const merged = await mergeCustomers(tenantId, actorId, body.primaryCustomerId, duplicateCustomerId);
      res.json({ success: true, message: 'Customer records merged successfully', ...merged });
    } catch (error) {
      if (body.duplicateCustomerId == null) {
        try { await deleteIncomingCustomer(tenantId, duplicateCustomerId); } catch { /* The merge error is the one to report. */ }
      }
      throw error;
    }
  } catch (error) {
    const status = error instanceof HrError ? error.status : error instanceof z.ZodError ? 400 : 500;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Merge failed' });
  }
});

function normalizeIdentityText(value: unknown): string {
  return typeof value === "string"
    ? value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ")
    : "";
}

function normalizeIdentityPhone(value: unknown): string {
  const digits = typeof value === "string" ? value.replace(/\D/g, "") : "";
  return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
}

function normalizeIdentityAddress(value: unknown): string {
  return normalizeServiceStreet(value);
}

async function findLikelyDuplicateCustomer(
  tenantId: number,
  values: { name?: unknown; email?: unknown; phone?: unknown; physicalAddress?: unknown },
): Promise<{
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  physicalAddress: string | null;
  physicalCity: string | null;
  physicalState: string | null;
  physicalZip: string | null;
  archivedAt: Date | null;
  mergedIntoCustomerId: number | null;
} | null> {
  const email = normalizeIdentityText(values.email);
  const phone = normalizeIdentityPhone(values.phone);
  const name = normalizeIdentityText(values.name);
  const address = normalizeIdentityAddress(values.physicalAddress);
  if (!email && !phone && !(name && address)) return null;

  const [customers, properties] = await Promise.all([
    db.select({
      id: customersTable.id,
      name: customersTable.name,
      email: customersTable.email,
      phone: customersTable.phone,
      physicalAddress: customersTable.physicalAddress,
      physicalCity: customersTable.physicalCity,
      physicalState: customersTable.physicalState,
      physicalZip: customersTable.physicalZip,
      archivedAt: customersTable.archivedAt,
      mergedIntoCustomerId: customersTable.mergedIntoCustomerId,
    }).from(customersTable).where(eq(customersTable.tenantId, tenantId)),
    address
      ? db.select({ customerId: propertiesTable.customerId, address: propertiesTable.address })
          .from(propertiesTable)
          .where(eq(propertiesTable.tenantId, tenantId))
      : Promise.resolve([]),
  ]);
  const propertyAddresses = new Map<number, string[]>();
  for (const property of properties) {
    const list = propertyAddresses.get(property.customerId) ?? [];
    list.push(normalizeIdentityAddress(property.address));
    propertyAddresses.set(property.customerId, list);
  }
  const match = customers.find(customer => {
    if (email && normalizeIdentityText(customer.email) === email) return true;
    if (phone && phone.length >= 7 && normalizeIdentityPhone(customer.phone) === phone) return true;
    if (!name || !address || normalizeIdentityText(customer.name) !== name) return false;
    const addresses = [normalizeIdentityAddress(customer.physicalAddress), ...(propertyAddresses.get(customer.id) ?? [])];
    return addresses.includes(address);
  });
  if (!match) return null;
  if (!match.mergedIntoCustomerId) return match;
  return customers.find(customer => customer.id === match.mergedIntoCustomerId) ?? match;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

async function tagsForStorage(tenantId: number, incoming: unknown, preserved: string[] = [], keepUnlisted = false): Promise<string[]> {
  const libraryNames = await loadTagLibrary(tenantId);
  const reconciled = reconcileCustomerTags({
    incoming: incoming === undefined || incoming === null ? [] : incoming,
    libraryNames,
    preserved,
    keepUnlisted,
  });
  if (!reconciled.ok) throw new HrError(reconciled.error);
  return reconciled.tags;
}

async function insertIncomingCustomer(tenantId: number, values: Record<string, unknown>, primaryCustomerId?: number): Promise<number> {
  const name = textOrNull(values.name);
  if (!name) throw new HrError("Customer name is required");
  return db.transaction(async (tx) => {
    const [created] = await tx.insert(customersTable).values({
      tenantId,
      name,
      email: textOrNull(values.email) ?? "",
      phone: storedPhone(textOrNull(values.phone) ?? ""),
      secondaryPhone: storedPhoneOrNull(values.secondaryPhone),
      company: textOrNull(values.company),
      customerType: textOrNull(values.customerType),
      referralSource: textOrNull(values.referralSource),
      referringCustomerId: Number.isInteger(Number(values.referringCustomerId)) && Number(values.referringCustomerId) > 0 ? Number(values.referringCustomerId) : null,
      billingAddress: textOrNull(values.billingAddress),
      billingCity: textOrNull(values.billingCity),
      billingState: textOrNull(values.billingState),
      billingZip: textOrNull(values.billingZip),
      physicalAddress: textOrNull(values.physicalAddress),
      physicalCity: textOrNull(values.physicalCity),
      physicalState: textOrNull(values.physicalState),
      physicalZip: textOrNull(values.physicalZip),
      notes: textOrNull(values.notes),
      tags: await tagsForStorage(tenantId, values.tags, []),
      smsOptOut: values.smsOptOut === true,
      emailOptOut: values.emailOptOut === true,
    }).returning({ id: customersTable.id });
    const address = textOrNull(values.physicalAddress);
    if (address) {
      const incoming = {
        address,
        city: textOrNull(values.physicalCity),
        state: textOrNull(values.physicalState),
        zip: textOrNull(values.physicalZip),
      };
      const existingMatch = await findPropertyAddressMatch(tenantId, incoming, tx);
      if (primaryCustomerId != null && existingMatch?.customerId === primaryCustomerId) {
        // The customer being kept already has this address. Do not add another row.
      } else if (!existingMatch) {
        await assertSoftwareCapacity(tx, tenantId, "properties");
        await tx.insert(propertiesTable).values({
          tenantId,
          customerId: created.id,
          address,
          city: incoming.city,
          state: incoming.state,
          zip: incoming.zip,
          type: textOrNull(values.physicalPropertyType) ?? "residential",
          isArchived: false,
        });
      }
    }
    return created.id;
  });
}

async function deleteIncomingCustomer(tenantId: number, id: number): Promise<void> {
  await db.delete(propertiesTable).where(and(eq(propertiesTable.tenantId, tenantId), eq(propertiesTable.customerId, id)));
  await db.delete(customersTable).where(and(eq(customersTable.tenantId, tenantId), eq(customersTable.id, id)));
}
const CUSTOMER_REFERRAL_SOURCE = "customer_referral";

async function validateReferringCustomer(
  tenantId: number,
  referringCustomerId: unknown,
  currentCustomerId?: number,
): Promise<{ id: number; name: string } | null> {
  if (referringCustomerId === undefined || referringCustomerId === null || referringCustomerId === "") return null;
  const id = Number(referringCustomerId);
  if (!Number.isInteger(id) || id <= 0) throw new Error("Referring customer must be a valid customer");
  if (currentCustomerId !== undefined && id === currentCustomerId) throw new Error("A customer cannot refer themselves");
  const [customer] = await db.select({ id: customersTable.id, name: customersTable.name })
    .from(customersTable)
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)))
    .limit(1);
  if (!customer) throw new Error("Referring customer was not found for this business");
  return customer;
}

async function requireAdmin(req: import("express").Request, res: import("express").Response): Promise<boolean> {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner/office/department manager roles" });
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Bulk import / export
// ---------------------------------------------------------------------------

async function ensureImportedServiceProperty(tenantId: number, customerId: number, values: Record<string, unknown>): Promise<void> {
  const property = importedServiceProperty(values);
  if (!property) return;
  const [existing] = await db.select({ id: propertiesTable.id }).from(propertiesTable)
    .where(and(eq(propertiesTable.tenantId, tenantId), eq(propertiesTable.customerId, customerId)))
    .limit(1);
  if (existing) return;
  const match = await findPropertyAddressMatch(tenantId, property);
  if (match) {
    throw new Error(match.isArchived
      ? "This service address matches an archived property. Restore that record instead of importing a new one."
      : "This service address is already a property. Transfer it instead of creating a second one.");
  }
  await withSoftwareCapacity(tenantId, "properties", async (tx) => {
    await tx.insert(propertiesTable).values({
      tenantId,
      customerId,
      address: property.address,
      city: property.city,
      state: property.state,
      zip: property.zip,
      type: "residential",
      isArchived: false,
    });
  });
}

async function deleteImportedServiceProperty(tenantId: number, customerId: number): Promise<void> {
  const [customer] = await db.select({
    billingAddress: customersTable.billingAddress,
    physicalAddress: customersTable.physicalAddress,
  }).from(customersTable).where(and(eq(customersTable.id, customerId), eq(customersTable.tenantId, tenantId))).limit(1);
  if (!customer) return;
  const addresses = [customer.billingAddress, customer.physicalAddress]
    .filter((value): value is string => !!value?.trim())
    .map((value) => value.trim().toLowerCase());
  if (addresses.length === 0) return;
  const properties = await db.select({ id: propertiesTable.id, address: propertiesTable.address }).from(propertiesTable)
    .where(and(eq(propertiesTable.tenantId, tenantId), eq(propertiesTable.customerId, customerId)));
  for (const property of properties) {
    if (!addresses.includes(property.address.trim().toLowerCase())) continue;
    const [jobRow] = await db.select({ count: sql<number>`count(*)` }).from(jobsTable)
      .where(and(eq(jobsTable.tenantId, tenantId), eq(jobsTable.propertyId, property.id)));
    const [estimateRow] = await db.select({ count: sql<number>`count(*)` }).from(estimatesTable)
      .where(and(eq(estimatesTable.tenantId, tenantId), eq(estimatesTable.propertyId, property.id)));
    if (Number(jobRow?.count ?? 0) > 0 || Number(estimateRow?.count ?? 0) > 0) continue;
    await db.delete(propertiesTable).where(and(eq(propertiesTable.id, property.id), eq(propertiesTable.tenantId, tenantId)));
  }
}



const customersImportExportConfig: ImportExportEntityConfig = {
  entityKey: "customers",
  fields: [
    { key: "name", header: "Name", hint: "Use this when first and last name are together in one column" },
    { key: "firstName", header: "First Name", hint: "Use with Last Name when names are in separate columns" },
    { key: "lastName", header: "Last Name", hint: "Use with First Name when names are in separate columns" },
    { key: "email", header: "Email", hint: "Optional for historical customers; used to match existing customers when present" },
    { key: "phone", header: "Phone", hint: "The customer's primary phone number. Optional for historical customers", aliases: ["Phone Number", "Mobile", "Cell", "Primary Phone", "Customer Phone"] },
    { key: "secondaryPhone", header: "Secondary Phone", hint: "A second phone number. A column named Phone stays on the primary phone.", aliases: ["Phone 2", "Alt Phone", "Alternate Phone", "Other Phone"] },
    { key: "company", header: "Company" },
    { key: "customerType", header: "Customer Type" },
    { key: "referralSource", header: "Referral Source" },
    { key: "referringCustomerEmail", header: "Referring Customer Email", hint: "Required when Referral Source is customer_referral" },
    { key: "billingAddress", header: "Billing Address", hint: "Mailing address. A service property is created from it unless Physical Address is different." },
    { key: "billingCity", header: "Billing City" },
    { key: "billingState", header: "Billing State" },
    { key: "billingZip", header: "Billing Zip" },
    { key: "mailingAddress", header: "Mailing Address", hint: "Used when Billing Address is empty" },
    { key: "mailingCity", header: "Mailing City" },
    { key: "mailingState", header: "Mailing State" },
    { key: "mailingZip", header: "Mailing Zip" },
    { key: "physicalAddress", header: "Physical Address", hint: "Service property address. Leave blank to use the mailing address." },
    { key: "physicalCity", header: "Physical City" },
    { key: "physicalState", header: "Physical State" },
    { key: "physicalZip", header: "Physical Zip" },
    { key: "notes", header: "Notes" },
    { key: "tags", header: "Tags", hint: "Comma-separated" },
    { key: "smsOptOut", header: "SMS Opt Out", hint: "true/false" },
    { key: "emailOptOut", header: "Email Opt Out", hint: "true/false" },
  ],
  exportColumns: [
    { key: "id", header: "ID" },
    { key: "name", header: "Name" },
    { key: "email", header: "Email" },
    { key: "phone", header: "Phone" },
    { key: "secondaryPhone", header: "Secondary Phone" },
    { key: "company", header: "Company" },
    { key: "customerType", header: "Customer Type" },
    { key: "referralSource", header: "Referral Source" },
    { key: "referringCustomerEmail", header: "Referring Customer Email" },
    { key: "billingAddress", header: "Billing Address" },
    { key: "billingCity", header: "Billing City" },
    { key: "billingState", header: "Billing State" },
    { key: "billingZip", header: "Billing Zip" },
    { key: "physicalAddress", header: "Physical Address" },
    { key: "physicalCity", header: "Physical City" },
    { key: "physicalState", header: "Physical State" },
    { key: "physicalZip", header: "Physical Zip" },
    { key: "notes", header: "Notes" },
    { key: "tags", header: "Tags" },
    { key: "totalSpend", header: "Total Spend" },
    { key: "smsOptOut", header: "SMS Opt Out" },
    { key: "emailOptOut", header: "Email Opt Out" },
    { key: "createdAt", header: "Created At" },
  ],
  buildExportRows: async (tenantId, query) => {
    const requestedKind = query.recordKind === "lead" ? "lead" : query.recordKind === "all" ? null : "customer";
    const baseWhere = requestedKind
      ? and(eq(customersTable.tenantId, tenantId), eq(customersTable.recordKind, requestedKind))
      : eq(customersTable.tenantId, tenantId);
    const where = query.q
      ? and(baseWhere, or(
          ilike(customersTable.name, `%${query.q}%`),
          ilike(customersTable.company, `%${query.q}%`),
          ilike(customersTable.email, `%${query.q}%`),
          ilike(customersTable.phone, `%${query.q}%`),
          customerLinkedPropertySearch(tenantId, query.q),
          customerCallDispatchNoteSearch(tenantId, query.q),
        ))
      : baseWhere;
    const rows = await db.select().from(customersTable).where(where).orderBy(customersTable.createdAt);
    const referrerIds = rows.map((customer) => customer.referringCustomerId).filter((value): value is number => value !== null);
    const referrers = referrerIds.length > 0
      ? await db.select({ id: customersTable.id, email: customersTable.email }).from(customersTable)
          .where(and(eq(customersTable.tenantId, tenantId), inArray(customersTable.id, referrerIds)))
      : [];
    const emailById = new Map(referrers.map((customer) => [customer.id, customer.email]));
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      secondaryPhone: c.secondaryPhone ?? "",
      company: c.company ?? "",
      customerType: c.customerType ?? "",
      referralSource: c.referralSource ?? "",
      referringCustomerEmail: c.referringCustomerId ? emailById.get(c.referringCustomerId) ?? "" : "",
      billingAddress: c.billingAddress ?? "",
      billingCity: c.billingCity ?? "",
      billingState: c.billingState ?? "",
      billingZip: c.billingZip ?? "",
      physicalAddress: c.physicalAddress ?? "",
      physicalCity: c.physicalCity ?? "",
      physicalState: c.physicalState ?? "",
      physicalZip: c.physicalZip ?? "",
      notes: c.notes ?? "",
      tags: (c.tags ?? []).join("; "),
      totalSpend: c.totalSpend,
      smsOptOut: c.smsOptOut,
      emailOptOut: c.emailOptOut,
      createdAt: c.createdAt.toISOString(),
    }));
  },
  parseRow: async (tenantId, raw, rowNumber) => {
    const errors: string[] = [];
    const combinedName = optionalString(raw.name);
    const firstName = optionalString(raw.firstName);
    const lastName = optionalString(raw.lastName);
    const company = optionalString(raw.company);
    const name = (combinedName
      ?? [firstName, lastName].filter(Boolean).join(" "))
      || company
      || `Imported Customer (row ${rowNumber})`;
    const email = optionalString(raw.email);
    const phone = optionalString(raw.phone);

    const tags = raw.tags ? raw.tags.split(/[;,]/).map((t) => t.trim()).filter(Boolean) : [];
    const referralSource = optionalString(raw.referralSource) ?? null;
    const referringCustomerEmail = optionalString(raw.referringCustomerEmail);
    if (email && referringCustomerEmail?.toLowerCase() === email.toLowerCase()) {
      errors.push("A customer cannot refer themselves");
    }
    let referringCustomerId: number | null = null;
    if (referringCustomerEmail) {
      const [referrer] = await db.select({ id: customersTable.id }).from(customersTable)
        .where(and(eq(customersTable.tenantId, tenantId), sql`lower(${customersTable.email}) = lower(${referringCustomerEmail})`))
        .limit(1);
      if (!referrer) errors.push("Referring Customer Email must match a customer in this business");
      else referringCustomerId = referrer.id;
    }
    if (referralSource === CUSTOMER_REFERRAL_SOURCE && !referringCustomerId) {
      errors.push("Referring Customer Email is required for customer_referral");
    }
    if (referringCustomerId && referralSource !== CUSTOMER_REFERRAL_SOURCE) {
      errors.push("Referral Source must be customer_referral when a referring customer is supplied");
    }
    const adError = await customerAdSourceError(tenantId, referralSource);
    if (adError) errors.push(adError);
    if (errors.length > 0) return { ok: false, errors };
    return {
      ok: true,
      values: {
        name,
        email: email?.toLowerCase() ?? "",
        phone: storedPhone(phone ?? ""),
        secondaryPhone: storedPhoneOrNull(raw.secondaryPhone),
        company: company ?? null,
        customerType: optionalString(raw.customerType) ?? null,
        referralSource,
        referringCustomerId,
        ...importedCustomerAddresses(raw),
        notes: optionalString(raw.notes) ?? null,
        tags,
        smsOptOut: optionalBoolean(raw.smsOptOut) ?? false,
        emailOptOut: optionalBoolean(raw.emailOptOut) ?? false,
      },
    };
  },
  findExisting: async (tenantId, values) => {
    const existing = await findLikelyDuplicateCustomer(tenantId, {
      name: values.name,
      email: values.email,
      phone: values.phone,
      physicalAddress: values.physicalAddress,
    });
    return existing?.id ?? null;
  },
  insert: async (tenantId, values) => {
    values.tags = await tagsForStorage(tenantId, values.tags, [], true);
    const rowId = await db.transaction(async (tx) => {
      await assertCustomerPlanLimit(tenantId, 1, tx);
      const [row] = await tx.insert(customersTable).values({ tenantId, ...values } as typeof customersTable.$inferInsert).returning({ id: customersTable.id });
      return row.id;
    });
    await ensureImportedServiceProperty(tenantId, rowId, values);
    return rowId;
  },
  update: async (tenantId, id, values) => {
    const [current] = await db.select({ tags: customersTable.tags }).from(customersTable)
      .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId))).limit(1);
    values.tags = await tagsForStorage(tenantId, values.tags, current?.tags ?? [], true);
    await db.update(customersTable).set(values as Partial<typeof customersTable.$inferInsert>)
      .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)));
    await ensureImportedServiceProperty(tenantId, id, values);
  },
  getById: async (tenantId, id) => {
    const [row] = await db.select().from(customersTable).where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId))).limit(1);
    if (!row) return null;
    const { id: _id, tenantId: _t, createdAt: _c, ...rest } = row;
    return rest;
  },
  deleteById: async (tenantId, id) => {
    await deleteImportedServiceProperty(tenantId, id);
    await db.delete(customersTable).where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)));
  },
  getDependents: async (tenantId, id) => {
    const [jobRow] = await db.select({ count: sql<number>`count(*)` }).from(jobsTable).where(and(eq(jobsTable.tenantId, tenantId), eq(jobsTable.customerId, id)));
    const [invoiceRow] = await db.select({ count: sql<number>`count(*)` }).from(invoicesTable).where(and(eq(invoicesTable.tenantId, tenantId), eq(invoicesTable.customerId, id)));
    const [propRow] = await db.select({ count: sql<number>`count(*)` }).from(propertiesTable).where(and(eq(propertiesTable.tenantId, tenantId), eq(propertiesTable.customerId, id)));
    const jobCount = Number(jobRow?.count ?? 0);
    const invoiceCount = Number(invoiceRow?.count ?? 0);
    const propCount = Number(propRow?.count ?? 0);
    const parts: string[] = [];
    if (jobCount > 0) parts.push(`${jobCount} job${jobCount === 1 ? "" : "s"}`);
    if (invoiceCount > 0) parts.push(`${invoiceCount} invoice${invoiceCount === 1 ? "" : "s"}`);
    if (propCount > 0) parts.push(`${propCount} propert${propCount === 1 ? "y" : "ies"}`);
    return parts.length > 0 ? `still has ${parts.join(", ")} — delete those first, then undo this import again` : null;
  },
  duplicateConflict: async (tenantId, existingId, values, rowNumber): Promise<ImportDuplicateConflict | null> => {
    const columns = {
      id: customersTable.id,
      name: customersTable.name,
      email: customersTable.email,
      phone: customersTable.phone,
      physicalAddress: customersTable.physicalAddress,
      physicalCity: customersTable.physicalCity,
      physicalState: customersTable.physicalState,
      physicalZip: customersTable.physicalZip,
      archivedAt: customersTable.archivedAt,
      mergedIntoCustomerId: customersTable.mergedIntoCustomerId,
    };
    const [customer] = await db.select(columns).from(customersTable)
      .where(and(eq(customersTable.id, existingId), eq(customersTable.tenantId, tenantId))).limit(1);
    if (!customer) return null;
    let shown = customer;
    if (customer.mergedIntoCustomerId) {
      const [primary] = await db.select(columns).from(customersTable)
        .where(and(eq(customersTable.id, customer.mergedIntoCustomerId), eq(customersTable.tenantId, tenantId))).limit(1);
      if (primary) shown = primary;
    }
    return {
      row: rowNumber,
      existingCustomer: duplicateCustomerConflict(shown).existingCustomer,
      incoming: {
        name: String(values.name ?? ""),
        email: String(values.email ?? ""),
        phone: String(values.phone ?? ""),
        address: formatPostalAddress({
          address: typeof values.physicalAddress === "string" ? values.physicalAddress : null,
          city: typeof values.physicalCity === "string" ? values.physicalCity : null,
          state: typeof values.physicalState === "string" ? values.physicalState : null,
          zip: typeof values.physicalZip === "string" ? values.physicalZip : null,
        }),
        values,
      },
    };
  },
};
registerImportExportConfig(customersImportExportConfig);

router.get("/customers/export", async (req, res): Promise<void> => {
  await handleExportRequest(req, res, getTenantId(req), customersImportExportConfig);
});

router.post("/customers/import/preview", importUpload.single("file"), async (req, res): Promise<void> => {
  await handleImportPreview(req, res, getTenantId(req), customersImportExportConfig);
});

router.post("/customers/import/commit", importUpload.single("file"), async (req, res): Promise<void> => {
  await handleImportCommit(req, res, getTenantId(req), customersImportExportConfig);
});

type PaymentStanding = {
  status: "current" | "reminded" | "overdue" | "flagged" | "paused";
  oldestOverdueInvoiceId: number | null;
  daysOverdue: number | null;
  overdueAmount: number;
  pendingFlagId: number | null;
  isServicePaused: boolean;
};

async function countListedProperties(tenantId: number, customerId: number): Promise<number> {
  const rows = await db.select({
    id: propertiesTable.id,
    customerId: propertiesTable.customerId,
    isArchived: propertiesTable.isArchived,
    archivedAt: propertiesTable.archivedAt,
    address: propertiesTable.address,
    city: propertiesTable.city,
    state: propertiesTable.state,
    zip: propertiesTable.zip,
  }).from(propertiesTable).where(and(eq(propertiesTable.tenantId, tenantId), eq(propertiesTable.customerId, customerId)));
  return listedPropertyCount(rows, customerId);
}

async function lookupOrEmpty<T>(label: string, query: Promise<T>, fallback: T): Promise<T> {
  try {
    return await query;
  } catch (error) {
    logger.error({ err: error, label }, "Customer detail lookup failed; the customer record is still returned");
    return fallback;
  }
}

/** Computes a customer's payment standing from existing invoice/flag/job data — nothing is duplicated in storage. */
async function computePaymentStanding(tenantId: number, customerId: number): Promise<PaymentStanding> {
  const now = new Date();

  const [overdueInvoices, pendingFlags, pausedJobs] = await Promise.all([
    lookupOrEmpty("overdue invoices", db.select({
      id: invoicesTable.id,
      total: invoicesTable.total,
      dueDate: invoicesTable.dueDate,
      paymentRemindersSent: invoicesTable.paymentRemindersSent,
    }).from(invoicesTable).where(and(
      eq(invoicesTable.tenantId, tenantId),
      eq(invoicesTable.customerId, customerId),
      ne(invoicesTable.status, "paid"),
      sql`${invoicesTable.dueDate} IS NOT NULL AND ${invoicesTable.dueDate} < ${now.toISOString()}::timestamptz`,
    )).orderBy(invoicesTable.dueDate), [] as Array<{ id: number; total: number; dueDate: Date | null; paymentRemindersSent: unknown }>),
    lookupOrEmpty("stop service flags", db.select({ id: stopServiceFlagsTable.id }).from(stopServiceFlagsTable).where(and(
      eq(stopServiceFlagsTable.tenantId, tenantId),
      eq(stopServiceFlagsTable.customerId, customerId),
      eq(stopServiceFlagsTable.status, "pending"),
    )).limit(1), [] as Array<{ id: number }>),
    lookupOrEmpty("paused jobs", db.select({ id: jobsTable.id }).from(jobsTable).where(and(
      eq(jobsTable.tenantId, tenantId),
      eq(jobsTable.customerId, customerId),
      isNull(jobsTable.recurrenceParentId),
      eq(jobsTable.isRecurrencePaused, true),
    )).limit(1), [] as Array<{ id: number }>),
  ]);

  const pendingFlag = pendingFlags[0];
  const pausedJob = pausedJobs[0];
  const overdueAmount = overdueInvoices.reduce((sum, i) => sum + i.total, 0);
  const oldest = overdueInvoices[0] ?? null;
  const dueMs = oldest?.dueDate == null ? Number.NaN : new Date(oldest.dueDate).getTime();
  const daysOverdue = Number.isFinite(dueMs) ? Math.floor((now.getTime() - dueMs) / (1000 * 60 * 60 * 24)) : null;
  const remindersSent = Array.isArray(oldest?.paymentRemindersSent) ? oldest.paymentRemindersSent : [];

  let status: PaymentStanding["status"] = "current";
  if (pausedJob) status = "paused";
  else if (pendingFlag) status = "flagged";
  else if (oldest) status = remindersSent.length > 0 ? "reminded" : "overdue";

  return {
    status,
    oldestOverdueInvoiceId: oldest?.id ?? null,
    daysOverdue,
    overdueAmount,
    pendingFlagId: pendingFlag?.id ?? null,
    isServicePaused: !!pausedJob,
  };
}

type LastReminderFailure = {
  channel: string;
  errorNote: string;
  failedAt: string;
} | null;

function formatCustomer(
  c: typeof customersTable.$inferSelect,
  extras?: { propertyCount?: number; createdPropertyId?: number; primaryPropertyAddress?: string | null; thisYearSpend?: number; lastYearSpend?: number; paymentStanding?: PaymentStanding; lastReminderFailure?: LastReminderFailure; referringCustomerName?: string | null; tagLibrary?: string[]; contacts?: StoredContact[] }
) {
  const storedTags = c.tags ?? [];
  const contacts = extras?.contacts ?? [];
  const call = officeCallContact(c.accountKind, contacts);
  return {
    id: c.id,
    tenantId: c.tenantId,
    name: c.name,
    email: c.email,
    phone: c.phone,
    secondaryPhone: c.secondaryPhone ?? null,
    company: c.company ?? null,
    accountKind: accountKindOf(c.accountKind),
    contacts: contacts.map(contact => ({
      id: contact.id,
      name: contact.name,
      phone: contact.phone,
      email: contact.email,
      role: contact.role,
      isCallContact: contact.isCallContact,
    })),
    ...call,
    customerType: c.customerType ?? null,
    referralSource: c.referralSource ?? null,
    referringCustomerId: c.referringCustomerId ?? null,
    acquiredByEmployeeId:c.acquiredByEmployeeId??null,
    doorHangerVisitId:c.doorHangerVisitId??null,
    quoteLinkId:c.quoteLinkId??null,
    quoteLinkChannel:c.quoteLinkChannel??null,
    quoteLinkName:c.quoteLinkName??null,
    referringCustomerName: extras?.referringCustomerName ?? null,
    billingAddress: c.billingAddress ?? null,
    billingCity: c.billingCity ?? null,
    billingState: c.billingState ?? null,
    billingZip: c.billingZip ?? null,
    billingPropertyId: c.billingPropertyId ?? null,
    physicalAddress: c.physicalAddress ?? null,
    physicalCity: c.physicalCity ?? null,
    physicalState: c.physicalState ?? null,
    physicalZip: c.physicalZip ?? null,
    notes: c.notes ?? null,
    tags: extras?.tagLibrary ? attachSettingsTags(storedTags, extras.tagLibrary) : storedTags,
    customFieldValues: (c.customFieldValues as Record<string, unknown>) ?? {},
    totalSpend: c.totalSpend,
    acquiredFromCampaignId: c.acquiredFromCampaignId ?? null,
    smsOptOut: c.smsOptOut ?? false,
    emailOptOut: c.emailOptOut ?? false,
    receiveTexts: c.receiveTexts !== false,
    receiveEmails: c.receiveEmails !== false,
    preferredInvoiceDelivery: c.preferredInvoiceDelivery ?? null,
    preferredEstimateDelivery: c.preferredEstimateDelivery ?? null,
    preferredContactMethod: c.preferredContactMethod ?? null,
    autoInvoiceOnCompletion: c.autoInvoiceOnCompletion ?? false,
    requirePrepayment: c.requirePrepayment === true,
    paymentTermsDays: c.paymentTermsDays ?? 7,
    cardOnFile: !!c.stripeDefaultPaymentMethodId,
    profilePhotoUrl: c.profilePhotoUrl ?? null,
    thisYearSpend: extras?.thisYearSpend ?? null,
    lastYearSpend: extras?.lastYearSpend ?? null,
    propertyCount: extras?.propertyCount ?? 0,
    primaryPropertyAddress: extras?.primaryPropertyAddress ?? null,
    ...(extras?.createdPropertyId !== undefined ? { createdPropertyId: extras.createdPropertyId } : {}),
    paymentStanding: extras?.paymentStanding ?? null,
    lastReminderFailure: extras?.lastReminderFailure ?? null,
    hasPaymentMethod: !!c.stripeDefaultPaymentMethodId,
    paymentMethodType: c.stripeDefaultPaymentMethodId ? (c.stripeDefaultPaymentMethodType ?? "card") : null,
    noCardAlertSilenced: c.noCardAlertSilenced ?? false,
    cardRequirementBypassed: c.cardRequirementBypassed === true,
    cardExpiresAt: c.cardExpiresAt ?? null,
    googleReviewLeft: c.googleReviewLeft === true,
    googleReviewLeftAt: c.googleReviewLeftAt?.toISOString() ?? null,
    facebookReviewLeft: c.facebookReviewLeft === true,
    facebookReviewLeftAt: c.facebookReviewLeftAt?.toISOString() ?? null,
    lastReviewRequestSentAt: c.lastReviewRequestSentAt?.toISOString() ?? null,
    lastReviewRequestChannel: c.lastReviewRequestChannel ?? null,
    archivedAt: c.archivedAt?.toISOString() ?? null,
    hiddenAt: c.hiddenAt?.toISOString() ?? null,
    mergedIntoCustomerId:c.mergedIntoCustomerId??null,
    recordKind: c.recordKind === "lead" ? "lead" : "customer",
    engagement: c.engagement === "cold" || c.engagement === "warm" ? c.engagement : "active",
    createdAt: c.createdAt.toISOString(),
  };
}

async function presentCustomer(
  tenantId: number,
  customer: typeof customersTable.$inferSelect,
  extras?: Parameters<typeof formatCustomer>[1],
) {
  const tagLibrary = extras?.tagLibrary ?? await loadTagLibrary(tenantId);
  const contacts = extras?.contacts ?? (await contactsForCustomers(tenantId, [customer.id])).get(customer.id) ?? [];
  const reviews = await presentCustomerReviews(tenantId, customer);
  return { ...formatCustomer(customer, { ...extras, tagLibrary, contacts }), ...reviews };
}

/**
 * Fetch the most recent failed outbound reminder comms-log entry for each of the given customer IDs.
 * Returns a map of customerId → LastReminderFailure.
 */
async function fetchLastReminderFailures(tenantId: number, customerIds: number[]): Promise<Map<number, LastReminderFailure>> {
  if (customerIds.length === 0) return new Map();

  // Use DISTINCT ON to get the latest failure per customer
  const rows = await db.execute(sql`
    SELECT DISTINCT ON (customer_id)
      customer_id,
      channel,
      error_note,
      created_at
    FROM communications_log
    WHERE tenant_id = ${tenantId}
      AND customer_id = ANY(${sql.raw(`ARRAY[${customerIds.join(",")}]`)}::int[])
      AND direction = 'outbound'
      AND status = 'failed'
      AND message_type IN ('reminder_7d', 'reminder_24h')
    ORDER BY customer_id, created_at DESC
  `) as unknown as { rows: Array<{ customer_id: number; channel: string; error_note: string | null; created_at: Date }> };

  const map = new Map<number, LastReminderFailure>();
  for (const row of rows.rows) {
    map.set(row.customer_id, {
      channel: row.channel,
      errorNote: row.error_note ?? "Unknown error",
      failedAt: new Date(row.created_at).toISOString(),
    });
  }
  return map;
}

type CustomerListPage = {
  rows: Array<typeof customersTable.$inferSelect>;
  count: number;
  pageNum: number;
  limitNum: number | null;
};

async function readCustomerListRows(req: Request, tenantId: number, applyHiddenFilter: boolean): Promise<CustomerListPage | { empty: true; pageNum: number; limitNum: number | null }> {
  const { q, page, limit, hasReminderFailure, includeArchived, archivedOnly, includeHidden, hiddenOnly } = req.query as Record<string, string>;
  const { page: pageNum, limit: limitNum } = customerListPage(page, limit);
  const offset = limitNum == null ? 0 : (pageNum - 1) * limitNum;
  if (!applyHiddenFilter && hiddenOnly === "true") return { empty: true, pageNum, limitNum };

  const archiveWhere = hiddenOnly === "true"
    ? and(eq(customersTable.tenantId, tenantId), isNotNull(customersTable.hiddenAt))
    : req.query.activeOnly==="true"
    ? and(eq(customersTable.tenantId,tenantId),isNull(customersTable.archivedAt))
    : archivedOnly === "true"
    ? and(eq(customersTable.tenantId, tenantId), isNotNull(customersTable.archivedAt))
    : includeArchived === "true"
      ? eq(customersTable.tenantId, tenantId)
      : and(eq(customersTable.tenantId, tenantId), isNull(customersTable.archivedAt));
  const hiddenWhere = applyHiddenFilter && hiddenOnly !== "true" && includeHidden !== "true" ? isNull(customersTable.hiddenAt) : undefined;
  // A customer or lead directory asks for one kind. A typed search or picker
  // omits this, or sends "all", and must return both.
  const requestedKind = typeof req.query.recordKind === "string" ? req.query.recordKind : "";
  const kindWhere = requestedKind === "lead" || requestedKind === "customer"
    ? eq(customersTable.recordKind, requestedKind)
    : undefined;
  const baseWhere=and(archiveWhere,isNull(customersTable.mergedIntoCustomerId),hiddenWhere,kindWhere);
  const needle = `%${q}%`;
  const queryDigits = String(q).replace(/\D/g, "");
  let where = q
    ? and(baseWhere, or(
        ilike(customersTable.name, needle),
        ilike(customersTable.company, needle),
        ilike(customersTable.email, needle),
        ilike(customersTable.phone, needle),
        ilike(customersTable.secondaryPhone, needle),
        phoneColumnContainsDigits(customersTable.phone, q),
        phoneColumnContainsDigits(customersTable.secondaryPhone, q),
        customerLinkedPropertySearch(tenantId, q),
        customerCallDispatchNoteSearch(tenantId, q),
        sql`exists (
          select 1 from customer_contacts
          where customer_contacts.customer_id = ${customersTable.id}
            and customer_contacts.tenant_id = ${tenantId}
            and (
              customer_contacts.name ilike ${needle}
              or customer_contacts.phone ilike ${needle}
              or customer_contacts.email ilike ${needle}
              ${queryDigits.length >= 3 ? sql`or regexp_replace(coalesce(customer_contacts.phone, ''), '[^0-9]', '', 'g') LIKE ${"%" + queryDigits + "%"}` : sql``}
            )
        )`,
      ))
    : baseWhere;

  // If filtering by reminder failure, restrict to customers whose MOST RECENT outbound reminder attempt failed.
  // Using a subquery with DISTINCT ON so a later successful send clears the badge.
  if (hasReminderFailure === "true") {
    const failedCustomerIds = await db.execute(sql`
      SELECT customer_id FROM (
        SELECT DISTINCT ON (customer_id)
          customer_id,
          status
        FROM communications_log
        WHERE tenant_id = ${tenantId}
          AND direction = 'outbound'
          AND message_type IN ('reminder_7d', 'reminder_24h')
        ORDER BY customer_id, created_at DESC
      ) latest
      WHERE status = 'failed'
    `) as unknown as { rows: Array<{ customer_id: number }> };
    const ids = failedCustomerIds.rows.map(r => r.customer_id).filter((id): id is number => id !== null);
    if (ids.length === 0) return { empty: true, pageNum, limitNum };
    where = and(where, inArray(customersTable.id, ids));
  }

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(customersTable)
    .where(where);
  const columns = applyHiddenFilter ? undefined : customerColumnsWithoutHidden();
  const customerQuery = (columns ? db.select(columns) : db.select())
    .from(customersTable)
    .where(where)
    .orderBy(desc(customersTable.createdAt));
  const rows = (limitNum == null
    ? await customerQuery
    : await customerQuery.limit(limitNum).offset(offset)) as CustomerListPage["rows"];
  return { rows, count: Number(count), pageNum, limitNum };
}

async function loadCustomerListRows(req: Request, tenantId: number): Promise<CustomerListPage | { empty: true; pageNum: number; limitNum: number | null }> {
  try {
    return await readCustomerListRows(req, tenantId, true);
  } catch (error) {
    if (!isHiddenColumnMissing(error)) throw error;
    logger.error({ err: error }, "Customer list queried hidden_at before that column existed. Visible customers are still returned.");
    try {
      await db.execute(sql`ALTER TABLE customers ADD COLUMN IF NOT EXISTS hidden_at timestamptz`);
    } catch (alterError) {
      logger.error({ err: alterError }, "Could not add customers.hidden_at. Listing customers without the hidden filter.");
      return readCustomerListRows(req, tenantId, false);
    }
    try {
      return await readCustomerListRows(req, tenantId, true);
    } catch (retryError) {
      if (!isHiddenColumnMissing(retryError)) throw retryError;
      logger.error({ err: retryError }, "Customer list still cannot read hidden_at. Listing customers without the hidden filter.");
      return readCustomerListRows(req, tenantId, false);
    }
  }
}

router.get("/customers", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const loaded = await loadCustomerListRows(req, tenantId);
  if ("empty" in loaded) {
    res.json({ items: [], total: 0, page: loaded.pageNum, limit: loaded.limitNum });
    return;
  }
  const { rows, count, pageNum, limitNum } = loaded;

  const referrerIds = rows.map((row) => row.referringCustomerId).filter((value): value is number => value !== null);
  const [propertyRows, primaryProperties, failureMap, lastServiceRows, referrers] = await Promise.all([
    db
      .select({
        id: propertiesTable.id,
        customerId: propertiesTable.customerId,
        isArchived: propertiesTable.isArchived,
        archivedAt: propertiesTable.archivedAt,
        address: propertiesTable.address,
        city: propertiesTable.city,
        state: propertiesTable.state,
        zip: propertiesTable.zip,
      })
      .from(propertiesTable)
      .where(eq(propertiesTable.tenantId, tenantId)),
    rows.length > 0
      ? db.execute(sql`
          SELECT DISTINCT ON (p.customer_id)
            p.customer_id,
            p.address
          FROM properties p
          LEFT JOIN jobs j
            ON j.property_id = p.id
            AND j.tenant_id = ${tenantId}
            AND j.archived_at IS NULL
          WHERE p.tenant_id = ${tenantId}
            AND p.is_archived = false
            AND p.archived_at IS NULL
            AND p.customer_id = ANY(${sql.raw(`ARRAY[${rows.map(row => row.id).join(",")}]`)}::int[])
          GROUP BY p.id, p.customer_id, p.address, p.created_at
          ORDER BY p.customer_id, count(j.id) DESC, max(j.scheduled_at) DESC NULLS LAST, p.created_at ASC
        `) as unknown as Promise<{ rows: Array<{ customer_id: number; address: string }> }>
      : Promise.resolve({ rows: [] as Array<{ customer_id: number; address: string }> }),
    fetchLastReminderFailures(tenantId, rows.map(r => r.id)),
    rows.length > 0
      ? db
        .select({ customerId: jobsTable.customerId, lastDate: sql<string>`max(${jobsTable.scheduledAt})` })
        .from(jobsTable)
        .where(and(eq(jobsTable.tenantId, tenantId), inArray(jobsTable.customerId, rows.map(r => r.id)), eq(jobsTable.status, 'completed')))
        .groupBy(jobsTable.customerId)
      : Promise.resolve([]),
    referrerIds.length > 0
      ? db.select({ id: customersTable.id, name: customersTable.name }).from(customersTable)
          .where(and(eq(customersTable.tenantId, tenantId), inArray(customersTable.id, referrerIds)))
      : Promise.resolve([]),
  ]);

  const propMap = listedPropertyCounts(propertyRows);
  const propertiesByCustomer = new Map<number, typeof propertyRows>();
  for (const property of propertyRows) {
    const group = propertiesByCustomer.get(property.customerId);
    if (group) group.push(property);
    else propertiesByCustomer.set(property.customerId, [property]);
  }
  const primaryPropertyMap = Object.fromEntries(primaryProperties.rows.map(property => [property.customer_id, property.address]));
  const lastServiceMap = Object.fromEntries(lastServiceRows.map(r => [r.customerId, r.lastDate]));
  const referrerMap = Object.fromEntries(referrers.map(r => [r.id, r.name]));

  const planUsage = await readCustomerPlanUsage(tenantId);
  const tagLibrary = await loadTagLibrary(tenantId);
  const contactMap = await contactsForCustomers(tenantId, rows.map(row => row.id));
  res.json({
    items: rows.map(c => ({ ...formatCustomer(c, {
      propertyCount: propMap.get(c.id) ?? 0,
      primaryPropertyAddress: primaryPropertyMap[c.id] ?? null,
      lastReminderFailure: failureMap.get(c.id) ?? null,
      referringCustomerName: c.referringCustomerId ? referrerMap[c.referringCustomerId] ?? null : null,
      tagLibrary,
    }), lastServiceDate: lastServiceMap[c.id] ?? null, listAddress: customerListAddress(propertiesByCustomer.get(c.id) ?? [], c, c.id) })),
    total: Number(count),
    page: pageNum,
    limit: limitNum ?? Number(count),
    customerLimit: planUsage.limit,
    activeCustomerCount: planUsage.activeCount,
  });
});

router.post("/customers", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const {
    name, email, phone, secondaryPhone, company, customerType, referralSource, referringCustomerId,
    billingAddress, billingCity, billingState, billingZip,
    physicalAddress, physicalCity, physicalState, physicalZip, physicalLat, physicalLng, physicalPropertyType,
    notes, tags, customFieldValues,
    acquiredFromCampaignId,
  } = req.body;
  const forceSeparate = explicitDuplicateOverride(req.body);
  const creatingLead = req.body?.recordKind === "lead";
  const emailValue = typeof email === "string" ? email.trim() : "";
  const phoneValue = storedPhone(typeof phone === "string" ? phone : "");
  if (typeof name !== "string" || !name.trim()) {
    res.status(400).json({ error: "name is required" });
    return;
  }
  const accountKindInput = readAccountKind(req.body?.accountKind);
  if (!accountKindInput.ok) {
    res.status(400).json({ error: accountKindInput.error });
    return;
  }
  const contactInput = readContacts(req.body?.contacts);
  if (!contactInput.ok) {
    res.status(400).json({ error: contactInput.error });
    return;
  }
  const accountKind = accountKindInput.kind ?? "person";
  if (accountKind !== "business" && (contactInput.contacts?.length ?? 0) > 0) {
    res.status(400).json({ error: "A person keeps one name, phone, and email" });
    return;
  }
  if (creatingLead && !emailValue && !phoneValue) {
    res.status(400).json({ error: "Add a phone number or an email address" });
    return;
  }
  if (!creatingLead && !forceSeparate && (!emailValue || !phoneValue)) {
    res.status(400).json({ error: "name, email, and phone are required" });
    return;
  }
  const engagement = parseEngagement(req.body?.engagement) ?? (creatingLead ? "warm" : "active");
  const serviceAddress = typeof physicalAddress === "string" ? physicalAddress.trim() : "";

  if (!creatingLead && physicalAddress !== undefined && !serviceAddress) {
    res.status(400).json({ error: "physicalAddress must be a non-empty string when provided" });
    return;
  }
  const hasPhysicalCoordinates = physicalLat !== undefined || physicalLng !== undefined;
  if (hasPhysicalCoordinates && !serviceAddress) {
    res.status(400).json({ error: "physicalLat and physicalLng require physicalAddress" });
    return;
  }
  if (hasPhysicalCoordinates && (physicalLat === undefined || physicalLng === undefined
    || !Number.isFinite(Number(physicalLat)) || !Number.isFinite(Number(physicalLng)))) {
    res.status(400).json({ error: "physicalLat and physicalLng must both be finite numbers" });
    return;
  }
  if (physicalPropertyType !== undefined && (typeof physicalPropertyType !== "string" || !physicalPropertyType.trim())) {
    res.status(400).json({ error: "physicalPropertyType must be a non-empty string when provided" });
    return;
  }
  const duplicate = await findLikelyDuplicateCustomer(tenantId, { name, email: emailValue, phone: phoneValue, physicalAddress: serviceAddress || undefined });
  if (duplicate && !forceSeparate) {
    res.status(409).json(duplicateCustomerConflict(duplicate));
    return;
  }
  let referrer: { id: number; name: string } | null;
  try {
    referrer = await validateReferringCustomer(tenantId, referringCustomerId);
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
    return;
  }
  if (referralSource === CUSTOMER_REFERRAL_SOURCE && !referrer) {
    res.status(400).json({ error: "A referring customer is required for customer referrals" });
    return;
  }
  if (referrer && referralSource !== CUSTOMER_REFERRAL_SOURCE) {
    res.status(400).json({ error: "Referral source must be customer_referral when a referring customer is selected" });
    return;
  }
  const adSourceError = await customerAdSourceError(tenantId, typeof referralSource === "string" ? referralSource : null);
  if (adSourceError) {
    res.status(400).json({ error: adSourceError });
    return;
  }
  let preferenceUpdates: Awaited<ReturnType<typeof customerPreferenceUpdates>> = {};
  try {
    preferenceUpdates = await customerPreferenceUpdates(tenantId, req.body);
  } catch (error) {
    res.status((error as { status?: number }).status ?? 400).json({ error: (error as Error).message });
    return;
  }
  let nextTags: string[];
  try {
    nextTags = await tagsForStorage(tenantId, tags);
  } catch (error) {
    if (error instanceof HrError) { res.status(error.status).json({ error: error.message }); return; }
    throw error;
  }

  let physicalCoordinates: { lat: number; lng: number } | null = null;
  if (serviceAddress) {
    physicalCoordinates = hasPhysicalCoordinates
      ? { lat: Number(physicalLat), lng: Number(physicalLng) }
      : await geocodeAddress(serviceAddress, physicalCity, physicalState, physicalZip);
  }

  const propertyNickname = typeof req.body?.propertyNickname === "string" ? req.body.propertyNickname.trim().slice(0, 80) : "";
  const addressMatch = serviceAddress
    ? await findPropertyAddressMatch(tenantId, {
      address: serviceAddress,
      city: typeof physicalCity === "string" ? physicalCity : null,
      state: typeof physicalState === "string" ? physicalState : null,
      zip: typeof physicalZip === "string" ? physicalZip : null,
    })
    : null;
  if (addressMatch && req.body?.confirmPropertyTransfer !== true) {
    res.status(409).json(propertyExistsBody(addressMatch, addressMatch.isArchived ? "restore" : "transfer"));
    return;
  }

  let customer: typeof customersTable.$inferSelect;
  let createdPropertyId: number | undefined;
  try {
  ({ customer, createdPropertyId } = await db.transaction(async (tx) => {
    if (!creatingLead) await assertCustomerPlanLimit(tenantId, 1, tx);
    const [createdCustomer] = await tx.insert(customersTable).values({
      tenantId, name: name.trim(), email: emailValue, phone: phoneValue,
      recordKind: creatingLead ? "lead" : "customer",
      engagement,
      accountKind,
      secondaryPhone: storedPhoneOrNull(secondaryPhone), company: company ?? null, customerType: customerType ?? null,
      referralSource: referralSource ?? null, billingAddress: billingAddress ?? null, billingCity: billingCity ?? null,
      referringCustomerId: referrer?.id ?? null,
      billingState: billingState ?? null, billingZip: billingZip ?? null,
      physicalAddress: serviceAddress || null, physicalCity: physicalCity ?? null,
      physicalState: physicalState ?? null, physicalZip: physicalZip ?? null,
      notes: notes ?? null, tags: nextTags, customFieldValues: customFieldValues ?? {},
      acquiredFromCampaignId: acquiredFromCampaignId ? parseInt(acquiredFromCampaignId, 10) : null,
      receiveTexts: req.body?.receiveTexts !== false,
      receiveEmails: req.body?.receiveEmails !== false,
      smsOptOut: req.body?.receiveTexts === false,
      emailOptOut: req.body?.receiveEmails === false,
      ...preferenceUpdates,
    }).returning();
    if (accountKind === "business" && contactInput.contacts) {
      await replaceCustomerContacts(tx, tenantId, createdCustomer.id, contactInput.contacts);
    }
    await saveAcquisitionAttribution(tenantId,createdCustomer.id,{acquiredByEmployeeId:req.body.acquiredByEmployeeId,doorHangerVisitId:req.body.doorHangerVisitId},tx);
    createdCustomer.acquiredByEmployeeId=req.body.acquiredByEmployeeId??null;
    createdCustomer.doorHangerVisitId=req.body.doorHangerVisitId??null;
    if (!serviceAddress || addressMatch) return { customer: createdCustomer, createdPropertyId: undefined };
    await assertSoftwareCapacity(tx,tenantId,"properties");
    const [property] = await tx.insert(propertiesTable).values({
      tenantId, customerId: createdCustomer.id, address: serviceAddress,
      city: physicalCity ?? null, state: physicalState ?? null, zip: physicalZip ?? null,
      lat: physicalCoordinates?.lat ?? null, lng: physicalCoordinates?.lng ?? null,
      type: physicalPropertyType?.trim() || "residential",
      nickname: propertyNickname || null,
    }).returning({ id: propertiesTable.id });
    return { customer: createdCustomer, createdPropertyId: property.id };
  }));
  } catch (error) {
    if (error instanceof CustomerPlanLimitError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    throw error;
  }

  if (addressMatch) {
    const moved = await movePropertyToCustomer({
      tenantId,
      userId,
      propertyId: addressMatch.id,
      newCustomerId: customer.id,
      newCustomerName: customer.name,
      notes: addressMatch.isArchived ? "Restored archived property onto this customer" : "Transferred existing property onto this customer",
    });
    if (!moved.ok) {
      res.status(moved.status).json({ error: moved.error });
      return;
    }
    if (propertyNickname && !moved.property.nickname) {
      await db.update(propertiesTable).set({ nickname: propertyNickname }).where(and(eq(propertiesTable.id, moved.property.id), eq(propertiesTable.tenantId, tenantId)));
    }
    createdPropertyId = moved.property.id;
  }

  await db.insert(activityLogTable).values({ tenantId, userId, type: "customer_added", message: `New ${creatingLead ? "lead" : "customer"} "${name}" added${duplicate ? ` as a separate account after duplicate warning (matching record ${duplicate.id})` : ""}`, entityId: customer.id });
  void syncCustomerToMailchimp(tenantId, customer);

  res.status(201).json(await presentCustomer(tenantId, customer, { propertyCount: createdPropertyId ? 1 : 0, createdPropertyId, referringCustomerName: referrer?.name ?? null }));
});

router.get("/customers/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const [customer] = await db.select().from(customersTable).where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)));
  if (!customer) { res.status(404).json({ error: "Not found" }); return; }

  const now = new Date();
  const thisYearStart = new Date(now.getFullYear(), 0, 1).toISOString();
  const lastYearStart = new Date(now.getFullYear() - 1, 0, 1).toISOString();
  const lastYearEnd = new Date(now.getFullYear(), 0, 1).toISOString();

  const [
    propRows,
    thisYearRows,
    lastYearRows,
    paymentStanding,
    failureMap,
    referrer,
  ] = await Promise.all([
    lookupOrEmpty("property count", countListedProperties(tenantId, id).then(count => [{ count }]), [{ count: 0 }]),
    lookupOrEmpty("this year spend", db.select({ total: sql<number>`COALESCE(sum(total),0)::float` }).from(invoicesTable)
      .where(and(eq(invoicesTable.tenantId, tenantId), eq(invoicesTable.customerId, id), eq(invoicesTable.status, "paid"), sql`created_at >= ${thisYearStart}::timestamptz`)), [{ total: 0 }]),
    lookupOrEmpty("last year spend", db.select({ total: sql<number>`COALESCE(sum(total),0)::float` }).from(invoicesTable)
      .where(and(eq(invoicesTable.tenantId, tenantId), eq(invoicesTable.customerId, id), eq(invoicesTable.status, "paid"), sql`created_at >= ${lastYearStart}::timestamptz AND created_at < ${lastYearEnd}::timestamptz`)), [{ total: 0 }]),
    computePaymentStanding(tenantId, id),
    lookupOrEmpty("reminder failures", fetchLastReminderFailures(tenantId, [id]), new Map()),
    customer.referringCustomerId
      ? lookupOrEmpty("referring customer", db.select({ name: customersTable.name }).from(customersTable)
          .where(and(eq(customersTable.id, customer.referringCustomerId), eq(customersTable.tenantId, tenantId))).limit(1), [])
      : Promise.resolve([]),
  ]);

  const billing = await presentCustomerBilling(tenantId, id);
  res.json({
    ...(await presentCustomer(tenantId, customer, {
      propertyCount: propRows[0]?.count ?? 0,
      thisYearSpend: thisYearRows[0]?.total ?? 0,
      lastYearSpend: lastYearRows[0]?.total ?? 0,
      paymentStanding,
      lastReminderFailure: failureMap.get(id) ?? null,
      referringCustomerName: referrer[0]?.name ?? null,
    })),
    paymentTermsDays: billing?.paymentTermsDays ?? 7,
    paymentTerms: billing?.paymentTerms ?? "Net 7",
    prepaid: billing?.prepaid ?? false,
    prepaidBalance: billing?.prepaidBalance ?? 0,
    servicePlanStatus: billing?.servicePlanStatus ?? null,
    servicePlanName: billing?.servicePlanName ?? null,
    servicePlanStart: billing?.servicePlanStart ?? null,
    servicePlanEnd: billing?.servicePlanEnd ?? null,
    cardOnFile: billing?.cardOnFile ?? false,
    autopayOnFile: billing?.autopayOnFile ?? false,
    autopayMethodType: billing?.autopayMethodType ?? null,
    autopayLast4: billing?.autopayLast4 ?? null,
    autopayProcessor: billing?.autopayProcessor ?? null,
    autopayConsentAt: billing?.autopayConsentAt ?? null,
    autopayFailed: billing?.autopayFailed ?? false,
  });
});

router.post("/customers/:id/promote", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to office managers and above" });
    return;
  }
  const id = parseInt(String(req.params.id), 10);
  const [existing] = await db.select().from(customersTable)
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId))).limit(1);
  if (!existing) { res.status(404).json({ error: "Not found" }); return; }
  if (existing.mergedIntoCustomerId) {
    res.status(409).json({ error: "This duplicate has been merged. Use the retained customer record.", primaryId: existing.mergedIntoCustomerId });
    return;
  }
  if (existing.recordKind !== "lead") {
    res.status(409).json({ error: "This person is already a customer" });
    return;
  }
  const [updated] = await db.update(customersTable).set({
    recordKind: "customer",
    updatedAt: new Date(),
  }).where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId), eq(customersTable.recordKind, "lead"))).returning();
  if (!updated) { res.status(409).json({ error: "This person is already a customer" }); return; }
  await db.insert(activityLogTable).values({
    tenantId, userId, type: "lead_promoted", message: `Lead "${updated.name}" moved to customers`, entityId: id,
  });
  res.json(await presentCustomer(tenantId, updated));
});

router.patch("/customers/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const {
    name, email, phone, secondaryPhone, company, customerType, referralSource, referringCustomerId,
    billingAddress, billingCity, billingState, billingZip, physicalAddress, physicalCity, physicalState, physicalZip, notes, tags, customFieldValues,
    acquiredFromCampaignId, smsOptOut, emailOptOut, archivedAt,
  } = req.body;

  const [existing] = await db.select().from(customersTable)
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId))).limit(1);
  if (!existing) { res.status(404).json({ error: "Not found" }); return; }
  const accountKindInput = readAccountKind(req.body?.accountKind);
  if (!accountKindInput.ok) {
    res.status(400).json({ error: accountKindInput.error });
    return;
  }
  const contactInput = readContacts(req.body?.contacts);
  if (!contactInput.ok) {
    res.status(400).json({ error: contactInput.error });
    return;
  }
  const nextAccountKind = accountKindInput.kind ?? accountKindOf(existing.accountKind);
  if (nextAccountKind !== "business" && (contactInput.contacts?.length ?? 0) > 0) {
    res.status(400).json({ error: "A person keeps one name, phone, and email" });
    return;
  }
  const nextEngagement = req.body?.engagement === undefined ? undefined : parseEngagement(req.body.engagement);
  if (req.body?.engagement !== undefined && !nextEngagement) {
    res.status(400).json({ error: "engagement must be cold, warm, or active" });
    return;
  }
  if(existing.mergedIntoCustomerId){res.status(409).json({error:'This duplicate has been merged. Edit the retained customer instead.',primaryId:existing.mergedIntoCustomerId});return;}
  const nextReferralSource = referralSource !== undefined ? referralSource : existing.referralSource;
  if (referralSource !== undefined) {
    const adSourceError = await customerAdSourceError(tenantId, typeof referralSource === "string" ? referralSource : null, existing.referralSource);
    if (adSourceError) {
      res.status(400).json({ error: adSourceError });
      return;
    }
  }
  const nextReferringCustomerId = referringCustomerId !== undefined
    ? referringCustomerId
    : (referralSource !== undefined && referralSource !== CUSTOMER_REFERRAL_SOURCE ? null : existing.referringCustomerId);
  let referrer: { id: number; name: string } | null;
  try {
    referrer = await validateReferringCustomer(tenantId, nextReferringCustomerId, id);
  } catch (error) {
    res.status(400).json({ error: (error as Error).message });
    return;
  }
  if (nextReferralSource === CUSTOMER_REFERRAL_SOURCE && !referrer) {
    res.status(400).json({ error: "A referring customer is required for customer referrals" });
    return;
  }
  if (referrer && nextReferralSource !== CUSTOMER_REFERRAL_SOURCE) {
    res.status(400).json({ error: "Referral source must be customer_referral when a referring customer is selected" });
    return;
  }

  const updates: Partial<typeof customersTable.$inferInsert> = {};
  try {
    Object.assign(updates, await customerPreferenceUpdates(tenantId, req.body));
  } catch (error) {
    res.status((error as { status?: number }).status ?? 400).json({ error: (error as Error).message });
    return;
  }
  if (accountKindInput.kind) updates.accountKind = accountKindInput.kind;
  if (name) updates.name = name;
  if (email) updates.email = email;
  if (phone) updates.phone = storedPhone(phone);
  if (secondaryPhone !== undefined) updates.secondaryPhone = storedPhoneOrNull(secondaryPhone);
  if (company !== undefined) updates.company = company;
  if (customerType !== undefined) updates.customerType = customerType;
  if (referralSource !== undefined) updates.referralSource = referralSource;
  if (referralSource !== undefined || referringCustomerId !== undefined) updates.referringCustomerId = referrer?.id ?? null;
  const mailingControlled = Object.prototype.hasOwnProperty.call(req.body, "billingPropertyId");
  if (mailingControlled) {
    const raw = req.body.billingPropertyId;
    const useProperty = raw !== null && raw !== "";
    let property: { id: number; address: string; city: string | null; state: string | null; zip: string | null } | null = null;
    if (useProperty) {
      const propertyId = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isInteger(propertyId) || propertyId <= 0) {
        res.status(400).json({ error: MAILING_PROPERTY_ERROR });
        return;
      }
      const [row] = await db.select({
        id: propertiesTable.id,
        address: propertiesTable.address,
        city: propertiesTable.city,
        state: propertiesTable.state,
        zip: propertiesTable.zip,
      }).from(propertiesTable).where(and(
        eq(propertiesTable.id, propertyId),
        eq(propertiesTable.tenantId, tenantId),
        eq(propertiesTable.customerId, id),
      )).limit(1);
      property = row ?? null;
    }
    const resolved = resolveMailingChoice({
      mode: useProperty ? "property" : "billing",
      property,
      billingAddress: req.body.billingAddress,
      billingCity: req.body.billingCity,
      billingState: req.body.billingState,
      billingZip: req.body.billingZip,
      existing: {
        billingAddress: existing.billingAddress,
        billingCity: existing.billingCity,
        billingState: existing.billingState,
        billingZip: existing.billingZip,
      },
      provided: {
        address: Object.prototype.hasOwnProperty.call(req.body, "billingAddress"),
        city: Object.prototype.hasOwnProperty.call(req.body, "billingCity"),
        state: Object.prototype.hasOwnProperty.call(req.body, "billingState"),
        zip: Object.prototype.hasOwnProperty.call(req.body, "billingZip"),
      },
    });
    if (!resolved.ok) {
      res.status(400).json({ error: resolved.error });
      return;
    }
    Object.assign(updates, resolved.update);
  } else {
    if (billingAddress !== undefined) updates.billingAddress = billingAddress;
    if (billingCity !== undefined) updates.billingCity = billingCity;
    if (billingState !== undefined) updates.billingState = billingState;
    if (billingZip !== undefined) updates.billingZip = billingZip;
  }
  if (physicalAddress !== undefined) updates.physicalAddress = physicalAddress;
  if (physicalCity !== undefined) updates.physicalCity = physicalCity;
  if (physicalState !== undefined) updates.physicalState = physicalState;
  if (physicalZip !== undefined) updates.physicalZip = physicalZip;
  if (notes !== undefined) updates.notes = notes;
  if (tags !== undefined) {
    try {
      updates.tags = await tagsForStorage(tenantId, tags, existing.tags ?? []);
    } catch (error) {
      if (error instanceof HrError) { res.status(error.status).json({ error: error.message }); return; }
      throw error;
    }
  }
  if (customFieldValues !== undefined) updates.customFieldValues = customFieldValues;
  if (acquiredFromCampaignId !== undefined) {
    updates.acquiredFromCampaignId = acquiredFromCampaignId ? parseInt(acquiredFromCampaignId, 10) : null;
  }
  if (typeof req.body?.receiveTexts === "boolean") {
    updates.receiveTexts = req.body.receiveTexts;
    updates.smsOptOut = !req.body.receiveTexts;
  } else if (smsOptOut !== undefined) {
    updates.smsOptOut = smsOptOut === true;
    updates.receiveTexts = smsOptOut !== true;
  }
  if (typeof req.body?.receiveEmails === "boolean") {
    updates.receiveEmails = req.body.receiveEmails;
    updates.emailOptOut = !req.body.receiveEmails;
  } else if (emailOptOut !== undefined) {
    updates.emailOptOut = emailOptOut === true;
    updates.receiveEmails = emailOptOut !== true;
  }
  const { autoInvoiceOnCompletion, noCardAlertSilenced } = req.body;
  if (nextEngagement) updates.engagement = nextEngagement;
  if (autoInvoiceOnCompletion !== undefined) updates.autoInvoiceOnCompletion = autoInvoiceOnCompletion;
  if (req.body?.paymentTermsDays !== undefined) {
    const days = Number(req.body.paymentTermsDays);
    if (!Number.isInteger(days) || days < 0 || days > 365) {
      res.status(400).json({ error: "paymentTermsDays must be a whole number of days" });
      return;
    }
    updates.paymentTermsDays = days;
  }
  if (req.body?.requirePrepayment !== undefined) {
    if (typeof req.body.requirePrepayment !== "boolean") {
      res.status(400).json({ error: "Choose whether this customer requires prepayment" });
      return;
    }
    if (!await requireAdmin(req, res)) return;
    updates.requirePrepayment = req.body.requirePrepayment;
  }
  if (noCardAlertSilenced !== undefined) updates.noCardAlertSilenced = noCardAlertSilenced;
  const reviewUpdates = applyReviewUpdates(req.body ?? {}, existing);
  if (!reviewUpdates.ok) {
    res.status(400).json({ error: reviewUpdates.error });
    return;
  }
  Object.assign(updates, reviewUpdates.updates);
  if (archivedAt !== undefined) {
    if (!await requireAdmin(req, res)) return;
    if (archivedAt !== null && (
      typeof archivedAt !== "string"
      || !/^\d{4}-\d{2}-\d{2}T/.test(archivedAt)
      || Number.isNaN(Date.parse(archivedAt))
    )) {
      res.status(400).json({ error: "archivedAt must be an ISO timestamp string or null" });
      return;
    }
  }

  const [updated] = await db.transaction(async (tx) => {
    if (archivedAt !== undefined) {
      const lockedRows = await tx.execute(sql`
        SELECT archived_at
        FROM customers
        WHERE id = ${id} AND tenant_id = ${tenantId}
        FOR UPDATE
      `);
      const lockedCustomer = lockedRows.rows[0] as { archived_at: Date | null } | undefined;
      const currentArchivedAt = lockedCustomer?.archived_at
        ? new Date(lockedCustomer.archived_at)
        : null;
      const isArchiving = archivedAt !== null;
      const archiveStateChanged = isArchiving !== (currentArchivedAt !== null);

      if (archiveStateChanged && isArchiving) {
        const cascadeArchivedAt = new Date(archivedAt);
        updates.archivedAt = cascadeArchivedAt;
        await Promise.all([
          tx.update(estimatesTable)
            .set({ isArchived: true, archivedAt: cascadeArchivedAt })
            .where(and(
              eq(estimatesTable.tenantId, tenantId),
              eq(estimatesTable.customerId, id),
              isNull(estimatesTable.archivedAt),
            )),
          tx.update(invoicesTable)
            .set({ archivedAt: cascadeArchivedAt })
            .where(and(
              eq(invoicesTable.tenantId, tenantId),
              eq(invoicesTable.customerId, id),
              isNull(invoicesTable.archivedAt),
            )),
          tx.update(jobsTable)
            .set({ archivedAt: cascadeArchivedAt })
            .where(and(
              eq(jobsTable.tenantId, tenantId),
              eq(jobsTable.customerId, id),
              isNull(jobsTable.archivedAt),
            )),
        ]);
      } else if (archiveStateChanged && currentArchivedAt) {
        updates.archivedAt = null;
        await Promise.all([
          tx.update(estimatesTable)
            .set({ isArchived: false, archivedAt: null })
            .where(and(
              eq(estimatesTable.tenantId, tenantId),
              eq(estimatesTable.customerId, id),
              eq(estimatesTable.archivedAt, currentArchivedAt),
            )),
          tx.update(invoicesTable)
            .set({ archivedAt: null })
            .where(and(
              eq(invoicesTable.tenantId, tenantId),
              eq(invoicesTable.customerId, id),
              eq(invoicesTable.archivedAt, currentArchivedAt),
            )),
          tx.update(jobsTable)
            .set({ archivedAt: null })
            .where(and(
              eq(jobsTable.tenantId, tenantId),
              eq(jobsTable.customerId, id),
              eq(jobsTable.archivedAt, currentArchivedAt),
            )),
        ]);
      }
    }

    if("acquiredByEmployeeId" in req.body || "doorHangerVisitId" in req.body){
      await saveAcquisitionAttribution(tenantId,id,Object.fromEntries(["acquiredByEmployeeId","doorHangerVisitId"].filter(key=>key in req.body).map(key=>[key,req.body[key]])),tx);
    }
    if (nextAccountKind === "business" && contactInput.contacts) {
      await replaceCustomerContacts(tx, tenantId, id, contactInput.contacts);
    }
    if (Object.keys(updates).length === 0) {
      return tx.select()
        .from(customersTable)
        .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)))
        .limit(1);
    }

    return tx.update(customersTable)
      .set(updates)
      .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)))
      .returning();
  });

  if (!updated) { res.status(404).json({ error: "Not found" }); return; }
  if (archivedAt !== undefined) invalidateTenantReportCache(tenantId);
  if (tags !== undefined) void syncCustomerToMailchimp(tenantId, updated);

  const count = await countListedProperties(tenantId, id);
  res.json(await presentCustomer(tenantId, updated, { propertyCount: count, referringCustomerName: referrer?.name ?? null }));
});

router.delete("/customers/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);
  if (!await requireAdmin(req, res)) return;
  try {
    await permanentlyDeleteCustomer(tenantId, id);
  } catch (error: unknown) {
    if (error instanceof CustomerDeleteBlocked) {
      res.status(409).json({ error: error.message, code: error.code, canHide: error.canHide });
      return;
    }
    if (error instanceof CustomerDeleteSchemaError) {
      logger.error({ err: error, tenantId, customerId: id }, "Permanent customer delete stopped on a missing table or column");
      res.status(500).json({ error: error.message });
      return;
    }
    logger.error({ err: error, tenantId, customerId: id }, "Permanent customer delete failed");
    res.status(500).json({ error: "Could not permanently delete this customer. Nothing was deleted." });
    return;
  }
  res.sendStatus(204);
});

async function setCustomerHidden(req: import("express").Request, res: import("express").Response, hidden: boolean): Promise<void> {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);
  if (!await requireAdmin(req, res)) return;
  const [updated] = await db.update(customersTable)
    .set({ hiddenAt: hidden ? new Date() : null })
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)))
    .returning();
  if (!updated) { res.status(404).json({ error: "Not found" }); return; }
  res.json(await presentCustomer(tenantId, updated));
}

router.post("/customers/:id/hide", async (req, res): Promise<void> => {
  await setCustomerHidden(req, res, true);
});

router.post("/customers/:id/unhide", async (req, res): Promise<void> => {
  await setCustomerHidden(req, res, false);
});

// ── SEND CARD-SETUP LINK VIA SMS ─────────────────────────────────────────────

/** Send the customer a portal link so they can save a card on their profile. */
router.post("/customers/:id/send-card-link", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const [[customer], [tenant]] = await Promise.all([
    db.select().from(customersTable)
      .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId))),
    db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId)),
  ]);
  if (!customer) { res.status(404).json({ error: "Not found" }); return; }
  if (!customer.phone && !customer.email) {
    res.status(400).json({ error: "Customer has no phone number or email on file" });
    return;
  }

  const portalUrl = await tenantPortalHref(tenantId, "/portal/profile", req);

  const firstName = customer.name?.split(" ")[0] ?? "there";
  const businessName = tenant?.name ?? "your service provider";
  const message = `Hi ${firstName}! ${businessName} is requesting a payment method on file. You can securely add your card at: ${portalUrl}`;
  const sent: string[] = [];
  const errors: string[] = [];

  if (customer.phone && !customer.smsOptOut) {
    const smsConfig: SmsProviderConfig = {
      platform: (tenant?.phonePlatform as SmsProviderConfig["platform"]) ?? null,
      config: (tenant?.phonePlatformConfig as Record<string, string>) ?? {},
      fromNumber: tenant?.mainPhoneNumber ?? null,
    };
    const result = await sendSms(smsConfig, customer.phone, message,{tenantId});
    if (result.success) sent.push("sms");
    else errors.push(result.error ?? "Failed to send SMS");
  }

  if (customer.email && !customer.emailOptOut) {
    const emailConfig: EmailProviderConfig = {
      provider: (tenant?.emailProvider as EmailProviderConfig["provider"]) ?? null,
      config: (tenant?.emailProviderConfig as Record<string, string>) ?? {},
      fromAddress: tenant?.businessEmail ?? (tenant?.emailProviderConfig as Record<string, string>)?.["fromAddress"] ?? null,
    };
    const html = `<p>Hi ${firstName},</p><p>${businessName} is requesting a payment method on file. You can securely add your card from your customer profile.</p><p><a href="${portalUrl}" style="display:inline-block;padding:10px 20px;background:#1d4ed8;color:#fff;border-radius:6px;text-decoration:none">Save my card →</a></p>`;
    const { sendTrackedCustomerEmail } = await import("../lib/customerViewTracking");
    const result = await sendTrackedCustomerEmail(emailConfig, customer.email, "Please save a card on file", message, html, { tenantId, customerId: id, messageType: "card_setup" });
    if (result.success) sent.push("email");
    else errors.push(result.error ?? "Failed to send email");
  }

  if (!sent.length) {
    res.status(500).json({ error: errors[0] ?? "Failed to send the payment link", url: portalUrl });
    return;
  }
  res.json({ success: true, url: portalUrl, sent });
});

// Return the Stripe publishable key so the frontend can mount Elements
router.get("/stripe/config", async (_req, res): Promise<void> => {
  const { getStripePublishableKey } = await import("../lib/stripe");
  const key = getStripePublishableKey();
  res.json({ publishableKey: key ?? null, configured: !!key && !!getStripeClient() });
});

// ── PAYMENT SETUP / ATTACH ────────────────────────────────────────────────────

/** Create a Stripe SetupIntent so the frontend can collect and save a card. */
router.post("/customers/:id/setup-intent", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const [customer] = await db.select().from(customersTable)
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)));
  if (!customer) { res.status(404).json({ error: "Not found" }); return; }

  const stripe = getStripeClient();
  if (!stripe) { res.status(503).json({ error: "Stripe is not configured" }); return; }

  const { ensureStripeCustomer, getStripePublishableKey } = await import("../lib/stripe");
  const publishableKey = getStripePublishableKey();
  if (!publishableKey) { res.status(503).json({ error: "Stripe publishable key is not configured" }); return; }
  const stripeCustomerId = await ensureStripeCustomer(id, customer.name, customer.email, customer.stripeCustomerId);

  const setupIntent = await stripe.setupIntents.create({
    customer: stripeCustomerId,
    payment_method_types: ["card"],
    usage: "off_session",
  });

  res.json({ clientSecret: setupIntent.client_secret, publishableKey });
});

/** Attach a confirmed Stripe PaymentMethod ID to a customer. */
router.post("/customers/:id/attach-payment-method", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);
  const { paymentMethodId } = req.body;
  if (!paymentMethodId) { res.status(400).json({ error: "paymentMethodId is required" }); return; }

  const [customer] = await db.select().from(customersTable)
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)));
  if (!customer) { res.status(404).json({ error: "Not found" }); return; }

  const stripe = getStripeClient();
  if (!stripe) { res.status(503).json({ error: "Stripe is not configured" }); return; }

  const { ensureStripeCustomer } = await import("../lib/stripe");
  const stripeCustomerId = await ensureStripeCustomer(id, customer.name, customer.email, customer.stripeCustomerId);

  // Retrieve the PM to validate expiry BEFORE attaching
  const pm = await stripe.paymentMethods.retrieve(paymentMethodId);
  if (!pm.card) { res.status(400).json({ error: "Only card payment methods are supported" }); return; }

  // Card must not expire within 3 months from today
  const now = new Date();
  const threeMonthsLater = new Date(now.getFullYear(), now.getMonth() + 3, now.getDate());
  const cardExpiry = new Date(pm.card.exp_year, pm.card.exp_month, 0); // last day of expiry month
  if (cardExpiry < threeMonthsLater) {
    const exp = `${String(pm.card.exp_month).padStart(2, "0")}/${pm.card.exp_year}`;
    res.status(400).json({ error: `This card expires ${exp}. Please use a card with at least 3 months remaining.` });
    return;
  }

  // Attach the payment method to the Stripe customer and set as default
  const owner=typeof pm.customer==="string"?pm.customer:pm.customer?.id;
  if(owner && owner!==stripeCustomerId){res.status(422).json({error:"Card belongs to another customer."});return;}
  if(!owner)await stripe.paymentMethods.attach(paymentMethodId, { customer: stripeCustomerId });
  await stripe.customers.update(stripeCustomerId, {
    invoice_settings: { default_payment_method: paymentMethodId },
  });

  const [updated] = await db.update(customersTable)
    .set({
      stripeDefaultPaymentMethodId: paymentMethodId,
      stripeDefaultPaymentMethodType: "card",
      automaticPaymentAuthorizedAt: null,
      paymentAuthorizationMethodId: null,
      cardExpiresAt: cardExpiry.toISOString().split("T")[0],
      cardExpiryReminderSentAt: null,
    })
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)))
    .returning();

  if(req.body.authorizationAccepted===true)await authorizeSavedCard(tenantId,id,paymentMethodId,"staff-confirmed-customer-authorization");
  const count = await countListedProperties(tenantId, id);
  res.json(await presentCustomer(tenantId, updated, { propertyCount: count }));
});

// ── PAYMENT METHOD ────────────────────────────────────────────────────────────
router.get("/customers/:id/payment-method", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const [customer] = await db.select().from(customersTable)
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)));
  if (!customer) { res.status(404).json({ error: "Not found" }); return; }

  if (!customer.stripeDefaultPaymentMethodId) {
    res.json({ paymentMethod: null });
    return;
  }

  const stripe = getStripeClient();
  if (!stripe) {
    res.json({ paymentMethod: null });
    return;
  }

  try {
    const pm = await stripe.paymentMethods.retrieve(customer.stripeDefaultPaymentMethodId);
    if (pm.type === "card" && pm.card) {
      res.json({
        paymentMethod: {
          type: "card",
          brand: pm.card.brand,
          last4: pm.card.last4,
          expMonth: pm.card.exp_month,
          expYear: pm.card.exp_year,
          label: `${pm.card.brand.charAt(0).toUpperCase() + pm.card.brand.slice(1)} •••• ${pm.card.last4}`,
        },
      });
    } else if (pm.type === "us_bank_account" && pm.us_bank_account) {
      res.json({
        paymentMethod: {
          type: "bank",
          bankName: pm.us_bank_account.bank_name ?? "Bank",
          last4: pm.us_bank_account.last4,
          label: `${pm.us_bank_account.bank_name ?? "Bank"} •••• ${pm.us_bank_account.last4}`,
        },
      });
    } else {
      res.json({ paymentMethod: { type: pm.type, label: pm.type } });
    }
  } catch {
    res.json({ paymentMethod: null });
  }
});

// Remove saved payment method from a customer
router.delete("/customers/:id/payment-method", async (req, res): Promise<void> => {
  if (!(await requireAdmin(req, res))) return;
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const [customer] = await db.select().from(customersTable)
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)));
  if (!customer) { res.status(404).json({ error: "Not found" }); return; }

  if (!customer.stripeDefaultPaymentMethodId) {
    res.status(400).json({ error: "Customer has no saved payment method" });
    return;
  }

  // Attempt to detach from Stripe (best-effort; still clear our record even if Stripe fails)
  const stripe = getStripeClient();
  if (stripe) {
    try {
      await stripe.paymentMethods.detach(customer.stripeDefaultPaymentMethodId);
    } catch (err) {
      // Log but don't block — we'll still clear our reference
      logger.warn({ err, customerId: id }, "Stripe detach failed; clearing local reference anyway");
    }
  }

  await db.update(customersTable)
    .set({ stripeDefaultPaymentMethodId: null, cardExpiresAt: null, cardExpiryReminderSentAt: null,automaticPaymentAuthorizedAt:null,paymentAuthorizationMethodId:null })
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)));

  res.json({ success: true });
});

// ── SEND CARD EXPIRY REMINDER ─────────────────────────────────────────────────

/** Send a one-off card expiry reminder to a specific customer and record the send time. */
router.post("/customers/:id/send-expiry-reminder", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const [[customer], [tenant]] = await Promise.all([
    db.select().from(customersTable)
      .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId))),
    db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId)),
  ]);
  if (!customer) { res.status(404).json({ error: "Not found" }); return; }
  if (customer.archivedAt) {
    res.status(409).json({ error: "Archived customers cannot receive reminders" });
    return;
  }
  if (!customer.stripeDefaultPaymentMethodId) {
    res.status(400).json({ error: "Customer has no saved card" }); return;
  }

  const portalUrl = await tenantPortalHref(tenantId, "/portal/profile", req);
  const businessName = tenant?.name ?? "your service provider";
  const expLabel = customer.cardExpiresAt
    ? ` (expiring ${new Date(customer.cardExpiresAt).toLocaleString("en-US", { month: "long", year: "numeric" })})`
    : "";
  const firstName = customer.name?.split(" ")[0] ?? "there";

  const sent: string[] = [];

  // Email
  if (!customer.emailOptOut && customer.email) {
    const emailConfig: EmailProviderConfig = {
      provider: (tenant?.emailProvider as EmailProviderConfig["provider"]) ?? null,
      config: (tenant?.emailProviderConfig as Record<string, string>) ?? {},
      fromAddress: tenant?.businessEmail ?? (tenant?.emailProviderConfig as Record<string, string>)?.["fromAddress"] ?? null,
    };
    const html = `<p>Hi ${firstName},</p><p>The payment card${expLabel} we have on file for your account is expiring soon. Please log in to update your card to avoid any service interruptions.</p><p><a href="${portalUrl}" style="display:inline-block;padding:10px 20px;background:#1d4ed8;color:#fff;border-radius:6px;text-decoration:none">Update my payment card →</a></p><p>Thanks,<br>${businessName}</p>`;
    const { sendTrackedCustomerEmail } = await import("../lib/customerViewTracking");
    const result = await sendTrackedCustomerEmail(emailConfig, customer.email, `Action needed: update your card on file`, `Hi ${firstName}, your card${expLabel} is expiring soon. Update it here: ${portalUrl}`, html, { tenantId, customerId: id, messageType: "card_expiry" });
    if (result.success) sent.push("email");
    else logger.warn({ error: result.error, customerId: id }, "Card expiry email failed");
  }

  // SMS
  if (!customer.smsOptOut && customer.phone) {
    const smsConfig: SmsProviderConfig = {
      platform: (tenant?.phonePlatform as SmsProviderConfig["platform"]) ?? null,
      config: (tenant?.phonePlatformConfig as Record<string, string>) ?? {},
      fromNumber: tenant?.mainPhoneNumber ?? null,
    };
    const msg = `Hi ${firstName}! Your payment card${expLabel} on file with ${businessName} is expiring soon. Please update it here: ${portalUrl}`;
    const result = await sendSms(smsConfig, customer.phone, msg,{tenantId});
    if (result.success) sent.push("sms");
    else logger.warn({ error: result.error, customerId: id }, "Card expiry SMS failed");
  }

  // Record that a reminder was sent
  await db.update(customersTable)
    .set({ cardExpiryReminderSentAt: new Date() })
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)));

  res.json({ success: true, channels: sent });
});

// Property history — properties this customer previously owned
router.get("/customers/:id/property-history", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const rows = await db
    .select({
      history: propertyOwnershipHistoryTable,
      propertyAddress: propertiesTable.address,
      propertyCity: propertiesTable.city,
      propertyState: propertiesTable.state,
      newCustomerName: customersTable.name,
    })
    .from(propertyOwnershipHistoryTable)
    .leftJoin(propertiesTable, eq(propertyOwnershipHistoryTable.propertyId, propertiesTable.id))
    .leftJoin(customersTable, eq(propertyOwnershipHistoryTable.newCustomerId, customersTable.id))
    .where(and(
      eq(propertyOwnershipHistoryTable.tenantId, tenantId),
      eq(propertyOwnershipHistoryTable.previousCustomerId, id)
    ))
    .orderBy(desc(propertyOwnershipHistoryTable.transferredAt));

  res.json(rows.map(r => ({
    id: r.history.id,
    propertyId: r.history.propertyId,
    propertyAddress: r.propertyAddress,
    propertyCity: r.propertyCity,
    propertyState: r.propertyState,
    newCustomerId: r.history.newCustomerId,
    newCustomerName: r.newCustomerName,
    notes: r.history.notes,
    transferredAt: r.history.transferredAt.toISOString(),
  })));
});

// Invoice history for customer
router.get("/customers/:id/invoices", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const rows = await db
    .select()
    .from(invoicesTable)
    .where(and(eq(invoicesTable.tenantId, tenantId), eq(invoicesTable.customerId, id)))
    .orderBy(desc(invoicesTable.createdAt));

  res.json(rows.map(i => ({
    id: i.id,
    invoiceNumber: i.invoiceNumber,
    status: i.status,
    total: i.total,
    dueDate: i.dueDate?.toISOString() ?? null,
    paidAt: i.paidAt?.toISOString() ?? null,
    createdAt: i.createdAt.toISOString(),
  })));
});

// ---------------------------------------------------------------------------
// GET /customers/:id/portal-link — generate a magic-link URL for the portal
// ---------------------------------------------------------------------------
router.get("/customers/:id/portal-link", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(req.params.id, 10);

  const [customer] = await db
    .select()
    .from(customersTable)
    .where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)))
    .limit(1);

  if (!customer) {
    res.status(404).json({ error: "Customer not found" });
    return;
  }

  // The portal link opens the portal login page pre-filled with the customer's email.
  // The tenant is encoded as a query param so the portal knows which OTP to request.
  const url = customerPortalLoginUrlFromBase(await tenantPortalBase(tenantId, req), customer.email, tenantId);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  res.json({ url, expiresAt });
});

// ---------------------------------------------------------------------------
// POST /customers/:id/resume-service — office-approved resume of a paused
// recurring series. Mirrors the pause half of PATCH /jobs/:id/pause-series.
// ---------------------------------------------------------------------------
router.post("/customers/:id/resume-service", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) { res.status(403).json({ error: "Restricted to owner/office roles" }); return; }

  const id = parseInt(req.params.id, 10);
  const [customer] = await db.select().from(customersTable).where(and(eq(customersTable.id, id), eq(customersTable.tenantId, tenantId)));
  if (!customer) { res.status(404).json({ error: "Not found" }); return; }

  await db.update(jobsTable)
    .set({ isRecurrencePaused: false })
    .where(and(
      eq(jobsTable.tenantId, tenantId),
      eq(jobsTable.customerId, id),
      isNull(jobsTable.recurrenceParentId),
      eq(jobsTable.isRecurrencePaused, true),
    ));

  await db.insert(activityLogTable).values({ tenantId, userId, type: "service_resumed", message: `Recurring service resumed for ${customer.name}`, entityId: id });

  const propCount = await countListedProperties(tenantId, id);
  const paymentStanding = await computePaymentStanding(tenantId, id);
  res.json(await presentCustomer(tenantId, customer, { propertyCount: propCount, paymentStanding }));
});

// ---------------------------------------------------------------------------
// GET /customers/:id/auto-invoice-failures
// Returns any auto-invoice creation or email delivery failures for this
// customer so staff can see them and trigger a manual resend.
// ---------------------------------------------------------------------------
router.get("/customers/:id/auto-invoice-failures", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const customerId = parseInt(rawId, 10);

  // 1. Invoice creation failures — entityId = jobId
  const jobRows = await db
    .select({ id: jobsTable.id })
    .from(jobsTable)
    .where(and(eq(jobsTable.tenantId, tenantId), eq(jobsTable.customerId, customerId)));
  const jobIds = jobRows.map(j => j.id);

  // 2. Invoice email delivery failures — entityId = invoiceId
  const invRows = await db
    .select({ id: invoicesTable.id, invoiceNumber: invoicesTable.invoiceNumber, jobId: invoicesTable.jobId })
    .from(invoicesTable)
    .where(and(eq(invoicesTable.tenantId, tenantId), eq(invoicesTable.customerId, customerId)));
  const invIds = invRows.map(i => i.id);
  const invById = new Map(invRows.map(i => [i.id, i]));

  const [creationFailures, emailFailures] = await Promise.all([
    jobIds.length > 0
      ? db
          .select()
          .from(activityLogTable)
          .where(
            and(
              eq(activityLogTable.tenantId, tenantId),
              eq(activityLogTable.type, "auto_invoice_failed"),
              inArray(activityLogTable.entityId, jobIds),
            ),
          )
          .orderBy(desc(activityLogTable.createdAt))
      : Promise.resolve([]),
    invIds.length > 0
      ? db
          .select()
          .from(activityLogTable)
          .where(
            and(
              eq(activityLogTable.tenantId, tenantId),
              eq(activityLogTable.type, "auto_invoice_email_failed"),
              inArray(activityLogTable.entityId, invIds),
            ),
          )
          .orderBy(desc(activityLogTable.createdAt))
      : Promise.resolve([]),
  ]);

  const results = [
    ...creationFailures.map(e => ({
      id: e.id,
      kind: "creation" as const,
      message: e.message,
      jobId: e.entityId,
      invoiceId: null,
      createdAt: e.createdAt.toISOString(),
    })),
    ...emailFailures.map(e => {
      const inv = e.entityId != null ? invById.get(e.entityId) : undefined;
      return {
        id: e.id,
        kind: "email" as const,
        message: e.message,
        jobId: inv?.jobId ?? null,
        invoiceId: e.entityId,
        invoiceNumber: inv?.invoiceNumber ?? null,
        createdAt: e.createdAt.toISOString(),
      };
    }),
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  res.json(results);
});

export default router;
