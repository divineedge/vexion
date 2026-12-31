import { withSoftwareCapacity,assertSoftwareCapacity } from "../lib/experienceCore";
import { ensureTenantSlug } from "../lib/tenantSlug";
import { displayedPortalAddress } from "../lib/tenantPortalUrl";
import { portalAddressChangeDenial, PORTAL_ADDRESS_FEATURE } from "../lib/portalAddressChange";
import { hasSoftwareFeature } from "../lib/softwareFeatures";
import { Router, type IRouter } from "express";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { db, tenantsTable, tenantLogosTable, usersTable, servicesTable, staffSessionsTable, estimateTemplatesTable, invoiceTemplatesTable } from "@workspace/db";
import { sendEmail, type EmailProviderConfig } from "../lib/emailProvider";
import { eq, and, sql, inArray } from "drizzle-orm";
import { budgetServiceLinks } from "../lib/budgetServiceLinks";
import { appendBudgetDivision, BudgetDocumentError } from "../lib/budgetDocument";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { AI_EMPLOYEE_ROLE, isAdminRole, isOwnerRole } from "../lib/roles";
import { ObjectStorageService } from "../lib/objectStorage";
import { logoContentType, logoUpload, publicLogoUrl, requestOrigin, uploadLogoToSupabase } from "../lib/companyLogo";
import { buildGoogleAuthorizeUrl, exchangeGoogleCode } from "../lib/gmailProvider";
import { normalizeChemicalRecordRequirements, parseChemicalRecordRequirements } from "../lib/chemicalRequirements";
import { normalizeExcludedReminderServiceIds, normalizeServiceReminderMode } from "../lib/serviceReminderPolicy";
import { storedPhoneOrNull } from "@workspace/phone-format";
import { defaultEstimateDepositSettings, readEstimateDepositSettings, withAcceptanceColumns } from "../lib/companyDepositRules";
import { logger } from "../lib/logger";
import { normalizeMethodOptions, readMethodOptions } from "../lib/customerMethods";
import { selectTenantById } from "../lib/schemaSafety";
import { isMissingColumnError } from "../lib/settingsFallback";
import { coerceChemicalRecordConfig, legacyRequirementsFromConfig } from "../lib/chemicalRecordConfig";
import { readQuietSettingUpdate } from "../lib/engagementQuiet";

const objectStorageService = new ObjectStorageService();

const router: IRouter = Router();

/** Validate a month/day without attaching it to a tenant timezone. Year 2000 permits Feb 29. */
function isValidMonthDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{2}-\d{2}$/.test(value)) return false;
  const [month, day] = value.split("-").map(Number);
  return month >= 1 && month <= 12 && day >= 1 && day <= new Date(2000, month, 0).getDate();
}

function formatTenant(tenant: typeof tenantsTable.$inferSelect, req?: { get(name: string): string | undefined }) {
  const cfJson = tenant.customFields as Record<string, unknown> | null;
  const rolePerms = tenant.rolePermissions as Record<string, Record<string, boolean>> | null;
  const defaultZoneLabels = (tenant.measurementZoneLabels as string[] | null) ?? ["Front Lawn", "Back Yard", "Bed Areas", "Side Yard", "Common Area"];
  const DEFAULT_ZONE_COLORS = ['#3B82F6','#10B981','#F59E0B','#EF4444','#8B5CF6','#06B6D4','#84CC16','#F97316','#EC4899','#6366F1'];
  // If measurementZoneTypes is populated, use it; otherwise derive from legacy labels.
  // Legacy labels carry no measurement-mode info, so derived types always default to 'area'.
  const rawZoneTypes = tenant.measurementZoneTypes as Array<{ id: string; name: string; color: string; mode?: 'area' | 'linear' | 'both' }> | null;
  const measurementZoneTypes: Array<{ id: string; name: string; color: string; mode: 'area' | 'linear' | 'both' }> =
    rawZoneTypes && rawZoneTypes.length > 0
      ? rawZoneTypes.map(zt => ({ ...zt, mode: zt.mode === 'linear' || zt.mode === 'both' ? zt.mode : 'area' }))
      : defaultZoneLabels.map((name, i) => ({ id: String(i + 1), name, color: DEFAULT_ZONE_COLORS[i % DEFAULT_ZONE_COLORS.length], mode: 'area' as const }));
  const phonePlatformConfig = (tenant.phonePlatformConfig as Record<string, string>) ?? {};
  const emailProviderConfig = (tenant.emailProviderConfig as Record<string, string>) ?? {};
  const physicalAddress = [tenant.businessAddress, tenant.businessCity, tenant.businessState, tenant.businessZip]
    .filter(Boolean).join(", ") || null;
  const businessContactAddress = tenant.businessMailingSameAsPhysical
    ? physicalAddress
    : [tenant.businessMailingAddress, tenant.businessMailingCity, tenant.businessMailingState, tenant.businessMailingZip]
        .filter(Boolean).join(", ") || physicalAddress;
  return {
    id: tenant.id,
    tenantId: tenant.id,
    companyName: tenant.name,
    portalUrl:displayedPortalAddress(tenant, req),
    customPortalUrl: tenant.portalUrl ?? null,
    logoUrl: tenant.logoUrl ?? null,
    timezone: tenant.timezone,
    workdayCutoffTime: tenant.workdayCutoffTime,
    overageMaterialBuffer: tenant.overageMaterialBuffer,
    stripeEnabled: tenant.stripeEnabled,
    cardFeeEnabled: tenant.cardFeeEnabled === true,
    cardFeeType: tenant.cardFeeType === "flat" ? "flat" : "percent",
    cardFeeAmount: Number(tenant.cardFeeAmount ?? 0) || 0,
    quickbooksEnabled: tenant.quickbooksEnabled,
    taxRate: tenant.taxRate,
    defaultMarkupPct: tenant.defaultMarkupPct,
    showCostPriceToTech: tenant.showCostPriceToTech,
    inventoryGroupBy: tenant.inventoryGroupBy === "size" || tenant.inventoryGroupBy === "material" ? tenant.inventoryGroupBy : "type",
    ownersSchedulable: tenant.ownersSchedulable ?? false,
    durationUnit: (tenant.durationUnit ?? "minutes") as "minutes" | "hours",
    invoiceDeliveryMode: tenant.invoiceDeliveryMode,
    defaultInvoiceTerms: tenant.defaultInvoiceTerms,
    defaultInvoiceNotes: tenant.defaultInvoiceNotes,
    defaultEstimateTerms: tenant.defaultEstimateTerms,
    defaultEstimateNotes: tenant.defaultEstimateNotes,
    autoInvoiceFrequency: (tenant.autoInvoiceFrequency ?? "off") as "off" | "daily" | "weekly" | "bi_monthly" | "monthly",
    nonRecurringInvoiceCadence: (tenant.nonRecurringInvoiceCadence ?? "immediate") as "immediate" | "weekly",
    maxClockInHours: tenant.maxClockInHours ?? null,
    p4pMasterPercentage: tenant.p4pMasterPercentage ?? 0,
    rolePermissions: rolePerms ?? {},
    planTier: tenant.planTier as "starter" | "professional" | "enterprise",
    customerFields: (cfJson?.customerFields as unknown[]) ?? [],
    customerMethodOptions: readMethodOptions(cfJson),
    chemicalRecordRequirements: normalizeChemicalRecordRequirements(tenant.chemicalRecordRequirements),
    chemicalRecordConfig: coerceChemicalRecordConfig((tenant as { chemicalRecordConfig?: unknown }).chemicalRecordConfig, tenant.chemicalRecordRequirements),
    equipmentRepairThresholdPct: tenant.equipmentRepairThresholdPct ?? 50,
    equipmentResaleThresholdPct: tenant.equipmentResaleThresholdPct ?? 20,
    // Geofence & measurement defaults
    defaultGeofenceRadius: tenant.defaultGeofenceRadius ?? 100,
    defaultGeofenceUnit: (tenant.defaultGeofenceUnit ?? "m") as "m" | "ft",
    autoCreateGeofence: tenant.autoCreateGeofence ?? false,
    defaultOffSeasonStart: tenant.defaultOffSeasonStart ?? null,
    defaultOffSeasonEnd: tenant.defaultOffSeasonEnd ?? null,
    measurementZoneLabels: defaultZoneLabels,
    measurementZoneTypes,
    preferredAreaUnit: (tenant.preferredAreaUnit ?? "sqft") as "sqft" | "acres",
    satelliteMeasurementMode: (tenant.satelliteMeasurementMode === "area" || tenant.satelliteMeasurementMode === "linear" ? tenant.satelliteMeasurementMode : "both"),
    customerMeasurementHover: tenant.customerMeasurementHover === "sqft" || tenant.customerMeasurementHover === "linear" ? tenant.customerMeasurementHover : "both",
    // Communications
    mainPhoneNumber: tenant.mainPhoneNumber ?? null,
    marketingPhoneNumber: tenant.marketingPhoneNumber ?? null,
    phonePlatform: tenant.phonePlatform ?? null,
    phonePlatformConfig: {
      apiKey: phonePlatformConfig["apiKey"] ? "••••••••" : "",
      accountSid: phonePlatformConfig["accountSid"] ?? "",
      // Never expose auth token or webhook secret; just indicate if set
      authTokenSet: !!(phonePlatformConfig["authToken"]),
      webhookSecret: phonePlatformConfig["webhookSecret"] ? "••••••••" : "",
    },
    emailProvider: tenant.emailProvider ?? null,
    emailProviderConfig: {
      apiKey: emailProviderConfig["apiKey"] ? "••••••••" : "",
      fromAddress: emailProviderConfig["fromAddress"] ?? "",
      domain: emailProviderConfig["domain"] ?? "",
      // SMTP fields — mask password, expose others
      smtpHost: emailProviderConfig["smtpHost"] ?? "",
      smtpPort: emailProviderConfig["smtpPort"] ?? "587",
      smtpUser: emailProviderConfig["smtpUser"] ?? "",
      smtpPass: emailProviderConfig["smtpPass"] ? "••••••••" : "",
      // Gmail OAuth — never expose the refresh token, just whether/who is connected
      gmailConnected: !!emailProviderConfig["gmailRefreshToken"],
      gmailEmail: emailProviderConfig["gmailEmail"] ?? "",
      gmailSenderName: emailProviderConfig["gmailSenderName"] ?? "",
    },
    // Business Profile
    businessPhone: tenant.businessPhone ?? null,
    businessEmail: tenant.businessEmail ?? null,
    businessWebsite: tenant.businessWebsite ?? null,
    businessAddress: tenant.businessAddress ?? null,
    businessCity: tenant.businessCity ?? null,
    businessState: tenant.businessState ?? null,
    businessZip: tenant.businessZip ?? null,
    businessLat: tenant.businessLat ?? null,
    businessLng: tenant.businessLng ?? null,
    businessMailingSameAsPhysical: tenant.businessMailingSameAsPhysical ?? true,
    businessMailingAddress: tenant.businessMailingAddress ?? null,
    businessMailingCity: tenant.businessMailingCity ?? null,
    businessMailingState: tenant.businessMailingState ?? null,
    businessMailingZip: tenant.businessMailingZip ?? null,
    businessContactAddress,
    businessLicenseNumber: tenant.businessLicenseNumber ?? null,
    businessTagline: tenant.businessTagline ?? null,
    invoiceFooterText: tenant.invoiceFooterText ?? null,
    // Payment Reminders & Stop-Service
    paymentRemindersEnabled: tenant.paymentRemindersEnabled ?? false,
    // Rules created before per-rule channels don't have a `channels` field yet — surface
    // the tenant's legacy global channel setting as each such rule's effective default so
    // the Settings UI shows/edits the same channels the scheduler will actually use.
    paymentReminderSchedule: (
      (tenant.paymentReminderSchedule as { offsetDays: number; label: string; channels?: string[] }[]) ?? []
    ).map(rule => ({
      ...rule,
      channels: rule.channels !== undefined ? rule.channels : ((tenant.paymentReminderChannels as string[]) ?? ["email"]),
    })),
    paymentReminderChannels: (tenant.paymentReminderChannels as string[]) ?? ["email"],
    stopServiceRuleEnabled: tenant.stopServiceRuleEnabled ?? false,
    stopServiceThresholdDays: tenant.stopServiceThresholdDays ?? 30,
    vendorBillAlertDays: tenant.vendorBillAlertDays ?? 3,
    engagementQuietAmount: tenant.engagementQuietAmount ?? null,
    engagementQuietUnit: tenant.engagementQuietUnit === "years" ? "years" : "days",
    // Review Collection
    reviewRequestOnInvoicePaid: tenant.reviewRequestOnInvoicePaid ?? true,
    reviewRequestOnEstimateApproved: tenant.reviewRequestOnEstimateApproved ?? false,
    reviewGoogleUrl: tenant.reviewGoogleUrl ?? null,
    reviewFacebookUrl: tenant.reviewFacebookUrl ?? null,
    reviewCustomLink1Label: tenant.reviewCustomLink1Label ?? null,
    reviewCustomLink1Url: tenant.reviewCustomLink1Url ?? null,
    reviewCustomLink2Label: tenant.reviewCustomLink2Label ?? null,
    reviewCustomLink2Url: tenant.reviewCustomLink2Url ?? null,
    // Routing
    routeExceptionFee: tenant.routeExceptionFee ?? 0,
    preTripChecklistName: tenant.preTripChecklistName,
    estimateDeclineReasons: tenant.estimateDeclineReasons,
    preTripChecklist: (tenant.preTripChecklist as Array<{ id: string; label: string; required: boolean; equipmentTypes?: string[] }> | null) ?? [],
    endOfDayChecklist: (tenant.endOfDayChecklist as Array<{ id: string; label: string; required: boolean; equipmentTypes?: string[] }> | null) ?? [],
    preTripEnabled: tenant.preTripEnabled !== false,
    postTripEnabled: tenant.postTripEnabled === true,
    promptEquipmentHours: tenant.promptEquipmentHours === true,
    promptFuelFillUp: tenant.promptFuelFillUp === true,
    equipmentCategoryThresholds: Array.isArray(tenant.equipmentCategoryThresholds) ? tenant.equipmentCategoryThresholds : [],
    // Equipment Cost Ledger
    fuelPricePerGallon: tenant.fuelPricePerGallon ?? 4.0,
    equipmentRuntimeHourlyRate: tenant.equipmentRuntimeHourlyRate ?? 0,
    equipmentDowntimeHourlyRate: tenant.equipmentDowntimeHourlyRate ?? 0,
    // Payroll
    dailyTaskHourlyRate: tenant.dailyTaskHourlyRate ?? 0,
    // Smart Follow-Up Queue automation triggers
    followupTriggerConfig: (tenant.followupTriggerConfig as Record<string, unknown>) ?? {
      sentEstimate: { enabled: true, delayDays: 3, repeatDays: 3 },
      sentInvoice: { enabled: true, delayDays: 5, repeatDays: 5 },
      unansweredEmail: { enabled: true, hours: 48 },
      missedCall: { enabled: true },
    },
    // Quick-Add Shortcut Bar
    quickShortcuts: (tenant.quickShortcuts as string[] | null) ?? ["new-job", "new-customer", "new-invoice"],
    // Notification Templates
    notificationTemplates: (tenant.notificationTemplates as Record<string, string> | null) ?? {},
    estimateDepositSettings: withAcceptanceColumns(readEstimateDepositSettings(tenant.paymentPolicy), tenant),
    estimate_deposits: withAcceptanceColumns(readEstimateDepositSettings(tenant.paymentPolicy), tenant),
    serviceRemindersMode: normalizeServiceReminderMode(tenant.serviceRemindersMode),
    excludedReminderServiceIds: tenant.excludedReminderServiceIds ?? [],
    // Portal slug
    slug: tenant.slug ?? null,
    // Estimate & Invoice defaults
    estimateExpiryDays: tenant.estimateExpiryDays ?? 30,
    invoiceDueDays: tenant.invoiceDueDays ?? 30,
    taxEnabled: tenant.taxEnabled ?? true,
    // Callback due-date defaults (hours — use these; days columns are legacy)
    callbackDueHoursHigh: tenant.callbackDueHoursHigh ?? 4,
    callbackDueHoursNormal: tenant.callbackDueHoursNormal ?? 24,
    callbackDueHoursLow: tenant.callbackDueHoursLow ?? 72,
    // Plan renewal warning threshold
    renewalWarningDays: tenant.renewalWarningDays ?? 30,
    // Cancellation policy
    cancellationFeeEnabled: tenant.cancellationFeeEnabled ?? false,
    portalShowMeasurements: tenant.portalShowMeasurements ?? true,
    documentLinkDestination: tenant.documentLinkDestination === "portal" ? "portal" : "document",
    automaticInvoicePaymentMode: ["when_sent","due_date"].includes(tenant.automaticInvoicePaymentMode) ? tenant.automaticInvoicePaymentMode : "manual",
    cancellationFeeAmount: tenant.cancellationFeeAmount ?? 0,
    // Chemical / Rainfast weather alerts
    rainfastRainThresholdPct: tenant.rainfastRainThresholdPct ?? 40,
    // Default invoice template
    defaultInvoiceTemplateId: tenant.defaultInvoiceTemplateId ?? null,
    // Default estimate template
    defaultEstimateTemplateId: tenant.defaultEstimateTemplateId ?? null,
  };
}

router.patch("/settings/portal-address", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const decision = await portalAddressChangeDenial({
    tenantId,
    userId: getUserId(req),
    unlocked: req.body?.unlocked,
    confirmed: req.body?.confirmed,
    portalUrl: req.body?.portalUrl,
  });
  if ("error" in decision) {
    res.status(decision.status).json({ error: decision.error, code: decision.code });
    return;
  }
  const [updated] = await db.update(tenantsTable).set({ portalUrl: decision.url }).where(eq(tenantsTable.id, tenantId)).returning();
  if (!updated) { res.status(404).json({ error: "Tenant not found" }); return; }
  res.json(formatTenant(updated, req));
});

router.get("/settings", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  try {
    await ensureTenantSlug(tenantId);
  } catch (error) {
    logger.error({ err: error, tenantId }, "Tenant slug setup failed. Settings will still load from the stored row.");
  }
  const tenant = await selectTenantById(tenantId);
  if (!tenant) { res.status(404).json({ error: "Tenant not found" }); return; }
  try {
    const payload = formatTenant(tenant, req);
    res.json({
      ...payload,
      portalAddressIncluded: await hasSoftwareFeature(tenantId, PORTAL_ADDRESS_FEATURE),
      canChangePortalAddress: await isOwnerRole(tenantId, getUserId(req)),
    });
  } catch (error) {
    logger.error({ err: error, tenantId }, "Settings formatting failed. Returning deposit and reminder defaults with the stored company identity.");
    const deposits = { ...defaultEstimateDepositSettings };
    res.json({
      id: tenant.id,
      tenantId: tenant.id,
      companyName: tenant.name ?? "",
      estimateDepositSettings: deposits,
      estimate_deposits: deposits,
      serviceRemindersMode: "enabled",
      excludedReminderServiceIds: [],
    });
  }
});

router.post("/settings/logo", (req, res, next) => {
  logoUpload.single("file")(req, res, (error) => {
    if (error) {
      res.status(400).json({ error: "Upload one PNG, JPEG, WebP, GIF, or SVG image of at most 10 MB" });
      return;
    }
    next();
  });
}, async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await isAdminRole(tenantId, getUserId(req)))) {
    res.status(403).json({ error: "Restricted to owner/admin roles" });
    return;
  }
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "Choose an image file" });
    return;
  }
  const contentType = logoContentType(file.buffer);
  if (!contentType) {
    res.status(400).json({ error: "Upload a PNG, JPEG, WebP, GIF, or SVG image of at most 10 MB" });
    return;
  }
  let logoUrl = publicLogoUrl(requestOrigin(req), tenantId);
  try {
    const published = await uploadLogoToSupabase(tenantId, file.buffer, contentType);
    if (published) logoUrl = published;
  } catch {
    // The company record still stores the image and serves it from the public logo URL.
  }
  await db.transaction(async (tx) => {
    await tx.delete(tenantLogosTable).where(eq(tenantLogosTable.tenantId, tenantId));
    await tx.insert(tenantLogosTable).values({ tenantId, contentType, bytes: file.buffer });
    await tx.update(tenantsTable).set({ logoUrl }).where(eq(tenantsTable.id, tenantId));
  });
  res.json({ logoUrl });
});

router.patch("/settings", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const {
    companyName, timezone, workdayCutoffTime, overageMaterialBuffer,
    stripeEnabled, quickbooksEnabled, taxRate,
    defaultMarkupPct, showCostPriceToTech, inventoryGroupBy, ownersSchedulable,
    durationUnit, autoInvoiceFrequency, nonRecurringInvoiceCadence, maxClockInHours, p4pMasterPercentage,
    rolePermissions, customerFields, customerMethodOptions, chemicalRecordRequirements,
    equipmentRepairThresholdPct, equipmentResaleThresholdPct,
    defaultGeofenceRadius, defaultGeofenceUnit, autoCreateGeofence, defaultOffSeasonStart, defaultOffSeasonEnd,
    measurementZoneLabels, measurementZoneTypes, preferredAreaUnit, satelliteMeasurementMode, customerMeasurementHover,
    // Communications
    mainPhoneNumber, marketingPhoneNumber,
    phonePlatform, phonePlatformConfig,
    emailProvider, emailProviderConfig,
    // Business Profile
    logoUrl, businessPhone, businessEmail, businessWebsite, businessAddress,
    businessCity, businessState, businessZip, businessLat, businessLng,
    businessMailingSameAsPhysical, businessMailingAddress, businessMailingCity,
    businessMailingState, businessMailingZip,
    businessLicenseNumber, businessTagline, invoiceFooterText,
    // Payment Reminders & Stop-Service
    paymentRemindersEnabled, paymentReminderSchedule, paymentReminderChannels,
    stopServiceRuleEnabled, stopServiceThresholdDays,
    // Review Collection
    reviewRequestOnInvoicePaid, reviewRequestOnEstimateApproved,
    reviewGoogleUrl, reviewFacebookUrl,
    reviewCustomLink1Label, reviewCustomLink1Url,
    reviewCustomLink2Label, reviewCustomLink2Url,
    // Routing
    routeExceptionFee, preTripChecklist, preTripChecklistName, endOfDayChecklist, estimateDeclineReasons,
    preTripEnabled, postTripEnabled, promptEquipmentHours, promptFuelFillUp, equipmentCategoryThresholds,
    // Equipment Cost Ledger
    fuelPricePerGallon, equipmentRuntimeHourlyRate, equipmentDowntimeHourlyRate,
    // Payroll
    dailyTaskHourlyRate,
    // Quick-Add Shortcut Bar
    quickShortcuts,
    // Notification Templates
    notificationTemplates,
    // Estimate & Invoice defaults
    estimateExpiryDays, invoiceDueDays, taxEnabled,
    // Callback due-date defaults (hours)
    callbackDueHoursHigh, callbackDueHoursNormal, callbackDueHoursLow,
    // Plan renewal warning threshold
    renewalWarningDays,
    // Cancellation policy
    cancellationFeeEnabled,
    cancellationFeeAmount,
    // Chemical / Rainfast weather alerts
    rainfastRainThresholdPct,
    // Default invoice template
    defaultInvoiceTemplateId,
    // Default estimate template
    defaultEstimateTemplateId,
  } = req.body;

  const updates: Partial<typeof tenantsTable.$inferInsert> = {};
  if (req.body.invoiceDeliveryMode !== undefined) {
    if (!["review", "automatic"].includes(req.body.invoiceDeliveryMode)) {
      res.status(400).json({ error: "Invalid invoice delivery mode" }); return;
    }
    updates.invoiceDeliveryMode = req.body.invoiceDeliveryMode;
  }
  if (companyName) updates.name = companyName;
  for (const field of ["defaultInvoiceTerms", "defaultInvoiceNotes", "defaultEstimateTerms", "defaultEstimateNotes"] as const) {
    if (req.body[field] !== undefined) {
      if (req.body[field] !== null && typeof req.body[field] !== "string") {
        res.status(400).json({ error: `${field} must be text or null` }); return;
      }
      updates[field] = req.body[field];
    }
  }
  if (timezone !== undefined) {
    try { if(typeof timezone!=="string"||!timezone)throw new Error();new Intl.DateTimeFormat("en-US",{timeZone:timezone}); }
    catch {res.status(400).json({error:"Choose a valid timezone"});return;}
    updates.timezone=timezone;
  }
  if (workdayCutoffTime) updates.workdayCutoffTime = workdayCutoffTime;
  if (overageMaterialBuffer !== undefined) updates.overageMaterialBuffer = overageMaterialBuffer;
  if (stripeEnabled !== undefined) updates.stripeEnabled = stripeEnabled;
  if (req.body.cardFeeEnabled !== undefined || req.body.cardFeeType !== undefined || req.body.cardFeeAmount !== undefined) {
    if (req.body.cardFeeEnabled !== undefined && typeof req.body.cardFeeEnabled !== "boolean") {
      res.status(400).json({ error: "Choose whether to charge a card fee" }); return;
    }
    if (req.body.cardFeeType !== undefined && req.body.cardFeeType !== "percent" && req.body.cardFeeType !== "flat") {
      res.status(400).json({ error: "Card fee must be a percent or a flat amount" }); return;
    }
    if (req.body.cardFeeAmount !== undefined) {
      const amount = Number(req.body.cardFeeAmount);
      if (!Number.isFinite(amount) || amount < 0 || amount > 100000) {
        res.status(400).json({ error: "Enter a card fee of zero or more" }); return;
      }
      let feeType = req.body.cardFeeType;
      if (feeType === undefined) {
        const [current] = await db.select({ cardFeeType: tenantsTable.cardFeeType }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
        feeType = current?.cardFeeType === "flat" ? "flat" : "percent";
      }
      if (feeType !== "flat" && amount > 100) {
        res.status(400).json({ error: "A percent card fee cannot be more than 100" }); return;
      }
      updates.cardFeeAmount = Math.round(amount * 100) / 100;
    }
    if (req.body.cardFeeEnabled !== undefined) updates.cardFeeEnabled = req.body.cardFeeEnabled;
    if (req.body.cardFeeType !== undefined) updates.cardFeeType = req.body.cardFeeType;
  }
  if (quickbooksEnabled !== undefined) updates.quickbooksEnabled = quickbooksEnabled;
  if (taxRate !== undefined) updates.taxRate = taxRate;
  if (defaultMarkupPct !== undefined) updates.defaultMarkupPct = parseFloat(defaultMarkupPct);
  if (showCostPriceToTech !== undefined) updates.showCostPriceToTech = showCostPriceToTech;
  if (inventoryGroupBy !== undefined) {
    if (inventoryGroupBy !== "type" && inventoryGroupBy !== "size" && inventoryGroupBy !== "material") {
      res.status(400).json({ error: "inventoryGroupBy must be type, size, or material" });
      return;
    }
    updates.inventoryGroupBy = inventoryGroupBy;
  }
  if (ownersSchedulable !== undefined) updates.ownersSchedulable = ownersSchedulable;
  if (durationUnit !== undefined) updates.durationUnit = durationUnit;
  if (autoInvoiceFrequency !== undefined) updates.autoInvoiceFrequency = autoInvoiceFrequency;
  if (nonRecurringInvoiceCadence !== undefined) updates.nonRecurringInvoiceCadence = nonRecurringInvoiceCadence;
  if (maxClockInHours !== undefined) updates.maxClockInHours = maxClockInHours === null ? null : parseFloat(maxClockInHours);
  if (p4pMasterPercentage !== undefined) updates.p4pMasterPercentage = parseFloat(p4pMasterPercentage);
  if (rolePermissions !== undefined) {
    updates.rolePermissions = rolePermissions;
  }
  if (equipmentRepairThresholdPct !== undefined) updates.equipmentRepairThresholdPct = parseFloat(equipmentRepairThresholdPct);
  if (equipmentResaleThresholdPct !== undefined) updates.equipmentResaleThresholdPct = parseFloat(equipmentResaleThresholdPct);
  if (customerFields !== undefined || customerMethodOptions !== undefined) {
    const [existing] = await db.select({ customFields: tenantsTable.customFields }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
    const prev = (existing?.customFields as Record<string, unknown>) ?? {};
    const next: Record<string, unknown> = { ...prev };
    if (customerFields !== undefined) next.customerFields = customerFields;
    if (customerMethodOptions !== undefined) next.customerMethodOptions = normalizeMethodOptions(customerMethodOptions);
    updates.customFields = next;
  }
  if (chemicalRecordRequirements !== undefined) {
    if (!(await isAdminRole(tenantId, getUserId(req)))) {
      res.status(403).json({ error: "Restricted to owner/office roles" });
      return;
    }
    const parsedRequirements = parseChemicalRecordRequirements(chemicalRecordRequirements);
    if (!parsedRequirements) {
      res.status(400).json({ error: "Invalid chemicalRecordRequirements" });
      return;
    }
    // Use raw SQL for this newly-added jsonb column. Drizzle can silently omit
    // newly-added jsonb columns from set() until its generated metadata is rebuilt.
    await db.execute(sql`
      UPDATE tenants
      SET chemical_record_requirements = ${JSON.stringify(parsedRequirements)}::jsonb
      WHERE id = ${tenantId}
    `);
  }
  if (defaultGeofenceRadius !== undefined) updates.defaultGeofenceRadius = parseInt(defaultGeofenceRadius, 10);
  if (defaultGeofenceUnit !== undefined) updates.defaultGeofenceUnit = defaultGeofenceUnit;
  if (autoCreateGeofence !== undefined) updates.autoCreateGeofence = autoCreateGeofence;
  if (defaultOffSeasonStart !== undefined || defaultOffSeasonEnd !== undefined) {
    // A pause window is meaningful only as a complete pair. Explicit null clears both.
    if (defaultOffSeasonStart === null && defaultOffSeasonEnd === null) {
      updates.defaultOffSeasonStart = null;
      updates.defaultOffSeasonEnd = null;
    } else if (isValidMonthDay(defaultOffSeasonStart) && isValidMonthDay(defaultOffSeasonEnd)) {
      updates.defaultOffSeasonStart = defaultOffSeasonStart;
      updates.defaultOffSeasonEnd = defaultOffSeasonEnd;
    } else {
      res.status(400).json({ error: "defaultOffSeasonStart and defaultOffSeasonEnd must be provided together as valid MM-DD dates" });
      return;
    }
  }
  if (measurementZoneLabels !== undefined) updates.measurementZoneLabels = measurementZoneLabels;
  if (measurementZoneTypes !== undefined) {
    updates.measurementZoneTypes = measurementZoneTypes;
    // Migrate away from the old comma-separated zone labels column once types are saved;
    // the labels can always be derived from the richer zone types array, so keeping
    // both columns in sync would just bloat tenant data over time.
    updates.measurementZoneLabels = null as unknown as string[];
  }
  if (preferredAreaUnit !== undefined) updates.preferredAreaUnit = preferredAreaUnit;
  if (satelliteMeasurementMode === "area" || satelliteMeasurementMode === "linear" || satelliteMeasurementMode === "both") {
    updates.satelliteMeasurementMode = satelliteMeasurementMode;
  }
  if (customerMeasurementHover === "sqft" || customerMeasurementHover === "linear" || customerMeasurementHover === "both") {
    updates.customerMeasurementHover = customerMeasurementHover;
  }
  // Communications
  if (mainPhoneNumber !== undefined) updates.mainPhoneNumber = storedPhoneOrNull(mainPhoneNumber);
  if (marketingPhoneNumber !== undefined) updates.marketingPhoneNumber = storedPhoneOrNull(marketingPhoneNumber);
  if (phonePlatform !== undefined) updates.phonePlatform = phonePlatform || null;
  if (phonePlatformConfig !== undefined) {
    // Merge with existing so we don't overwrite secrets with masked values
    const [existing] = await db.select({ phonePlatformConfig: tenantsTable.phonePlatformConfig }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
    const prev = (existing?.phonePlatformConfig as Record<string, string>) ?? {};
    const incoming = phonePlatformConfig as Record<string, string>;
    const merged: Record<string, string> = { ...prev };
    if (incoming["apiKey"] && !incoming["apiKey"].startsWith("••")) merged["apiKey"] = incoming["apiKey"];
    if (incoming["accountSid"]) merged["accountSid"] = incoming["accountSid"];
    if (incoming["authToken"] && !incoming["authToken"].startsWith("••")) merged["authToken"] = incoming["authToken"];
    if (incoming["webhookSecret"] && !incoming["webhookSecret"].startsWith("••")) merged["webhookSecret"] = incoming["webhookSecret"];
    updates.phonePlatformConfig = merged;
  }
  if (emailProvider !== undefined) updates.emailProvider = emailProvider || null;
  // Business Profile
  if (logoUrl !== undefined) {
    const nextLogoUrl: string | null = logoUrl || null;
    if (!nextLogoUrl) {
      updates.logoUrl = null;
    } else if (nextLogoUrl) {
      // Security: logos are served publicly and unauthenticated (branding on
      // customer-facing pages), so we must not just trust whatever object
      // path a tenant sends here — a guessed/enumerated path could otherwise
      // expose another tenant's private object. Explicitly stamp the object's
      // ACL policy as owner=this tenant + visibility=public at the moment the
      // tenant designates it as their logo; GET /public/tenants/:id/logo only
      // serves objects whose ACL policy is actually public.
      if (!nextLogoUrl.startsWith("/objects/")) {
        res.status(400).json({ error: "Invalid logoUrl: must be an uploaded object path" });
        return;
      }
      try {
        const objectFile = await objectStorageService.getObjectEntityFile(nextLogoUrl);
        // Ownership was stamped at upload-mint time (POST /storage/uploads/request-url),
        // when the requester was the only party who could know this fresh objectPath.
        // Only the tenant that actually uploaded this object may publish it as their logo.
        const owner = await objectStorageService.getObjectEntityAclOwner(objectFile);
        // Allow null owner — the ACL stamp at mint-time always fails with
        // ObjectNotFoundError (file not uploaded yet), so the owner field is
        // legitimately null for freshly-uploaded objects.
        // Only reject when another tenant already has an explicit ownership stamp.
        if (owner !== null && owner !== String(tenantId)) {
          res.status(403).json({ error: "Forbidden: object was not uploaded by this tenant" });
          return;
        }
        await objectStorageService.trySetObjectEntityAclPolicy(nextLogoUrl, {
          owner: String(tenantId),
          visibility: "public",
        });
      } catch {
        res.status(400).json({ error: "Invalid logoUrl: object not found" });
        return;
      }
    }
    updates.logoUrl = nextLogoUrl;
  }
  if (businessPhone !== undefined) updates.businessPhone = storedPhoneOrNull(businessPhone);
  if (businessEmail !== undefined) updates.businessEmail = businessEmail || null;
  if (businessWebsite !== undefined) updates.businessWebsite = businessWebsite || null;
  if (businessAddress !== undefined) updates.businessAddress = businessAddress || null;
  if (businessCity !== undefined) updates.businessCity = businessCity || null;
  if (businessState !== undefined) updates.businessState = businessState || null;
  if (businessZip !== undefined) updates.businessZip = businessZip || null;
  if (businessLat !== undefined) updates.businessLat = businessLat === null ? null : Number(businessLat);
  if (businessLng !== undefined) updates.businessLng = businessLng === null ? null : Number(businessLng);
  if (businessMailingSameAsPhysical !== undefined) updates.businessMailingSameAsPhysical = Boolean(businessMailingSameAsPhysical);
  if (businessMailingAddress !== undefined) updates.businessMailingAddress = businessMailingAddress || null;
  if (businessMailingCity !== undefined) updates.businessMailingCity = businessMailingCity || null;
  if (businessMailingState !== undefined) updates.businessMailingState = businessMailingState || null;
  if (businessMailingZip !== undefined) updates.businessMailingZip = businessMailingZip || null;
  if (businessLicenseNumber !== undefined) updates.businessLicenseNumber = businessLicenseNumber || null;
  if (businessTagline !== undefined) updates.businessTagline = businessTagline || null;
  if (invoiceFooterText !== undefined) updates.invoiceFooterText = invoiceFooterText || null;
  // Payment Reminders & Stop-Service
  if (paymentRemindersEnabled !== undefined) updates.paymentRemindersEnabled = paymentRemindersEnabled;
  if (paymentReminderSchedule !== undefined) updates.paymentReminderSchedule = paymentReminderSchedule;
  if (paymentReminderChannels !== undefined) updates.paymentReminderChannels = paymentReminderChannels;
  if (stopServiceRuleEnabled !== undefined) updates.stopServiceRuleEnabled = stopServiceRuleEnabled;
  if (stopServiceThresholdDays !== undefined) updates.stopServiceThresholdDays = parseInt(stopServiceThresholdDays, 10);
  if (req.body.vendorBillAlertDays !== undefined) {
    if (!(await isAdminRole(tenantId, getUserId(req)))) {
      res.status(403).json({ error: "Restricted to owner/admin roles" });
      return;
    }
    const days = Number(req.body.vendorBillAlertDays);
    if (!Number.isInteger(days) || days < 0 || days > 90) {
      res.status(400).json({ error: "Choose how many days before a vendor bill is due to alert, from 0 to 90" });
      return;
    }
    updates.vendorBillAlertDays = days;
  }
  const quietUpdate = readQuietSettingUpdate(req.body);
  if ("invalid" in quietUpdate) { res.status(400).json({ error: quietUpdate.invalid }); return; }
  if (quietUpdate.amount !== undefined) updates.engagementQuietAmount = quietUpdate.amount;
  if (quietUpdate.unit !== undefined) updates.engagementQuietUnit = quietUpdate.unit;
  // Review Collection
  if (reviewRequestOnInvoicePaid !== undefined) updates.reviewRequestOnInvoicePaid = reviewRequestOnInvoicePaid;
  if (reviewRequestOnEstimateApproved !== undefined) updates.reviewRequestOnEstimateApproved = reviewRequestOnEstimateApproved;
  if (reviewGoogleUrl !== undefined) updates.reviewGoogleUrl = reviewGoogleUrl || null;
  if (reviewFacebookUrl !== undefined) updates.reviewFacebookUrl = reviewFacebookUrl || null;
  if (reviewCustomLink1Label !== undefined) updates.reviewCustomLink1Label = reviewCustomLink1Label || null;
  if (reviewCustomLink1Url !== undefined) updates.reviewCustomLink1Url = reviewCustomLink1Url || null;
  if (reviewCustomLink2Label !== undefined) updates.reviewCustomLink2Label = reviewCustomLink2Label || null;
  if (reviewCustomLink2Url !== undefined) updates.reviewCustomLink2Url = reviewCustomLink2Url || null;
  if (emailProviderConfig !== undefined) {
    const [existing] = await db.select({ emailProviderConfig: tenantsTable.emailProviderConfig }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
    const prev = (existing?.emailProviderConfig as Record<string, string>) ?? {};
    const incoming = emailProviderConfig as Record<string, string>;
    const merged: Record<string, string> = { ...prev };
    if (incoming["apiKey"] && !incoming["apiKey"].startsWith("••")) merged["apiKey"] = incoming["apiKey"];
    if (incoming["fromAddress"]) merged["fromAddress"] = incoming["fromAddress"];
    if (incoming["domain"]) merged["domain"] = incoming["domain"];
    if (incoming["smtpHost"]) merged["smtpHost"] = incoming["smtpHost"];
    if (incoming["smtpPort"]) merged["smtpPort"] = incoming["smtpPort"];
    if (incoming["smtpUser"]) merged["smtpUser"] = incoming["smtpUser"];
    if (incoming["smtpPass"] && !incoming["smtpPass"].startsWith("••")) merged["smtpPass"] = incoming["smtpPass"];
    // Gmail sender display name — save empty string as deletion (no name = bare address)
    if ("gmailSenderName" in incoming) merged["gmailSenderName"] = incoming["gmailSenderName"] ?? "";
    updates.emailProviderConfig = merged;
  }
  if (routeExceptionFee !== undefined) updates.routeExceptionFee = parseFloat(routeExceptionFee);
  if (preTripChecklistName !== undefined) {
    if (typeof preTripChecklistName !== "string" || !preTripChecklistName.trim() || preTripChecklistName.trim().length > 80) {
      res.status(400).json({ error: "Checklist name must be 1–80 characters" }); return;
    }
    updates.preTripChecklistName = preTripChecklistName.trim();
  }
  if (estimateDeclineReasons !== undefined) {
    if (!Array.isArray(estimateDeclineReasons) || estimateDeclineReasons.length > 20 ||
      estimateDeclineReasons.some(r => typeof r !== "string" || !r.trim() || r.trim().length > 100 || r.trim().toLowerCase() === "other") ||
      new Set(estimateDeclineReasons.map(r => r.trim().toLowerCase())).size !== estimateDeclineReasons.length) {
      res.status(400).json({ error: "Use up to 20 unique reasons (1–100 characters). Other is included automatically." }); return;
    }
    updates.estimateDeclineReasons = estimateDeclineReasons.map(r => r.trim());
  }
  if (typeof preTripEnabled === "boolean") updates.preTripEnabled = preTripEnabled;
  if (typeof postTripEnabled === "boolean") updates.postTripEnabled = postTripEnabled;
  if (typeof promptEquipmentHours === "boolean") updates.promptEquipmentHours = promptEquipmentHours;
  if (typeof promptFuelFillUp === "boolean") updates.promptFuelFillUp = promptFuelFillUp;
  if (equipmentCategoryThresholds !== undefined) {
    if (!Array.isArray(equipmentCategoryThresholds)) {
      res.status(400).json({ error: "equipmentCategoryThresholds must be a list" }); return;
    }
    updates.equipmentCategoryThresholds = equipmentCategoryThresholds;
  }
  const checklistItemInvalid = (item: any) => !item || typeof item.id !== "string" || typeof item.label !== "string" || typeof item.required !== "boolean"
    || (item.equipmentTypes !== undefined && (!Array.isArray(item.equipmentTypes) || item.equipmentTypes.some((type: unknown) => typeof type !== "string")))
    || (item.equipmentIds !== undefined && (!Array.isArray(item.equipmentIds) || item.equipmentIds.some((id: unknown) => typeof id !== "number")))
    || (item.logHours !== undefined && typeof item.logHours !== "boolean")
    || (item.fuelFillUp !== undefined && typeof item.fuelFillUp !== "boolean");
  if (preTripChecklist !== undefined) {
    if (!Array.isArray(preTripChecklist) || preTripChecklist.some(checklistItemInvalid)) {
      res.status(400).json({ error: "preTripChecklist must be an array of checklist items" }); return;
    }
    await db.execute(sql`UPDATE tenants SET pre_trip_checklist = ${JSON.stringify(preTripChecklist)}::jsonb WHERE id = ${tenantId}`);
  }
  if (endOfDayChecklist !== undefined) {
    if (!Array.isArray(endOfDayChecklist) || endOfDayChecklist.some(checklistItemInvalid)) {
      res.status(400).json({ error: "endOfDayChecklist must be an array of checklist items" }); return;
    }
    await db.execute(sql`UPDATE tenants SET end_of_day_checklist = ${JSON.stringify(endOfDayChecklist)}::jsonb WHERE id = ${tenantId}`);
  }
  if (fuelPricePerGallon !== undefined) updates.fuelPricePerGallon = parseFloat(fuelPricePerGallon);
  if (equipmentRuntimeHourlyRate !== undefined) updates.equipmentRuntimeHourlyRate = parseFloat(equipmentRuntimeHourlyRate);
  if (equipmentDowntimeHourlyRate !== undefined) updates.equipmentDowntimeHourlyRate = parseFloat(equipmentDowntimeHourlyRate);
  if (dailyTaskHourlyRate !== undefined) updates.dailyTaskHourlyRate = parseFloat(dailyTaskHourlyRate);
  // Estimate & Invoice defaults
  if (estimateExpiryDays !== undefined) updates.estimateExpiryDays = parseInt(estimateExpiryDays, 10);
  if (invoiceDueDays !== undefined) updates.invoiceDueDays = parseInt(invoiceDueDays, 10);
  if (taxEnabled !== undefined) updates.taxEnabled = taxEnabled;
  // Callback due-date defaults (hours)
  if (callbackDueHoursHigh !== undefined) updates.callbackDueHoursHigh = parseInt(callbackDueHoursHigh, 10);
  if (callbackDueHoursNormal !== undefined) updates.callbackDueHoursNormal = parseInt(callbackDueHoursNormal, 10);
  if (callbackDueHoursLow !== undefined) updates.callbackDueHoursLow = parseInt(callbackDueHoursLow, 10);
  if (renewalWarningDays !== undefined) updates.renewalWarningDays = parseInt(renewalWarningDays, 10);
  if (cancellationFeeEnabled !== undefined) updates.cancellationFeeEnabled = cancellationFeeEnabled;
  if (req.body.portalUrl !== undefined) {
    res.status(400).json({ error: "Change the portal address from the locked Customer Portal field." });
    return;
  }
  if (req.body.documentLinkDestination !== undefined) {
    if (!["document", "portal"].includes(req.body.documentLinkDestination)) {
      res.status(400).json({ error: "Choose direct document or guest customer portal" }); return;
    }
    updates.documentLinkDestination = req.body.documentLinkDestination;
  }
  if (req.body.automaticInvoicePaymentMode !== undefined) {
    if (!["manual", "when_sent", "due_date"].includes(req.body.automaticInvoicePaymentMode)) {
      res.status(400).json({ error: "Choose staff-initiated payment, charge when sent, or charge on the due date" }); return;
    }
    updates.automaticInvoicePaymentMode = req.body.automaticInvoicePaymentMode;
  }
  if(req.body.portalShowMeasurements!==undefined){
   if(typeof req.body.portalShowMeasurements!=='boolean'){res.status(400).json({error:'Choose whether portal measurements are visible'});return;}
   updates.portalShowMeasurements=req.body.portalShowMeasurements;
  }
  if (cancellationFeeAmount !== undefined) updates.cancellationFeeAmount = parseFloat(cancellationFeeAmount);
  if (rainfastRainThresholdPct !== undefined) {
    const pct = parseInt(rainfastRainThresholdPct, 10);
    if (!isNaN(pct) && pct >= 0 && pct <= 100) updates.rainfastRainThresholdPct = pct;
  }
  if (defaultInvoiceTemplateId !== undefined) {
    if (defaultInvoiceTemplateId === null || defaultInvoiceTemplateId === "") {
      updates.defaultInvoiceTemplateId = null;
    } else {
      const id = parseInt(String(defaultInvoiceTemplateId), 10);
      const [owned] = Number.isInteger(id) ? await db.select({ id: invoiceTemplatesTable.id }).from(invoiceTemplatesTable).where(and(eq(invoiceTemplatesTable.id, id), eq(invoiceTemplatesTable.tenantId, tenantId))) : [];
      if (!owned) { res.status(400).json({ error: "Choose an invoice template from your company" }); return; }
      updates.defaultInvoiceTemplateId = owned.id;
    }
  }
  if (defaultEstimateTemplateId !== undefined) {
    if (defaultEstimateTemplateId === null || defaultEstimateTemplateId === "") {
      updates.defaultEstimateTemplateId = null;
    } else {
      const id = parseInt(String(defaultEstimateTemplateId), 10);
      const [owned] = Number.isInteger(id) ? await db.select({ id: estimateTemplatesTable.id }).from(estimateTemplatesTable).where(and(eq(estimateTemplatesTable.id, id), eq(estimateTemplatesTable.tenantId, tenantId))) : [];
      if (!owned) { res.status(400).json({ error: "Choose an estimate template from your company" }); return; }
      updates.defaultEstimateTemplateId = owned.id;
    }
  }

  if (quickShortcuts !== undefined) {
    const VALID_IDS = new Set([
      'new-job', 'new-waitlist-job', 'new-customer', 'new-lead', 'new-invoice', 'new-estimate',
      'new-task', 'new-expense', 'go-calendar', 'go-reports',
      'whiteboard', 'new-note',
    ]);
    if (!Array.isArray(quickShortcuts)) {
      res.status(400).json({ error: "quickShortcuts must be an array" });
      return;
    }
    const invalid = quickShortcuts.filter((id: unknown) => typeof id !== 'string' || !VALID_IDS.has(id as string));
    if (invalid.length > 0) {
      res.status(400).json({ error: `Invalid shortcut IDs: ${invalid.join(', ')}` });
      return;
    }
    // Dedupe while keeping the saved order. Visible shortcuts are not capped.
    const deduped = [...new Set(quickShortcuts as string[])];
    updates.quickShortcuts = deduped;
  }

  // notification_templates uses a raw SQL update because Drizzle's ORM mapper
  // can silently drop newly-added jsonb columns from the update set.
  if (req.body.serviceRemindersMode !== undefined) {
    const mode = normalizeServiceReminderMode(req.body.serviceRemindersMode);
    if (!["enabled", "disabled", "selective"].includes(req.body.serviceRemindersMode)) {
      res.status(400).json({ error: "Choose enabled, disabled, or selective service reminders" });
      return;
    }
    updates.serviceRemindersMode = mode;
  }
  if (req.body.excludedReminderServiceIds !== undefined) {
    const ids = normalizeExcludedReminderServiceIds(req.body.excludedReminderServiceIds);
    if (!ids) { res.status(400).json({ error: "Choose valid services to exclude from automated reminders" }); return; }
    if (ids.length) {
      const owned = await db.select({ id: servicesTable.id }).from(servicesTable).where(and(eq(servicesTable.tenantId, tenantId), inArray(servicesTable.id, ids)));
      if (owned.length !== ids.length) { res.status(400).json({ error: "All reminder services must belong to your company" }); return; }
    }
    updates.excludedReminderServiceIds = ids;
  }
  if (notificationTemplates !== undefined) {
    await db.execute(sql`
      UPDATE tenants
      SET notification_templates = ${JSON.stringify(notificationTemplates)}::jsonb
      WHERE id = ${tenantId}
    `);
  }

  // Guard: Drizzle throws "No values to set" when the updates object is empty.
  // This happens when the caller only sends notificationTemplates (handled above).
  if (Object.keys(updates).length === 0) {
    const [current] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));
    if (!current) { res.status(404).json({ error: "Tenant not found" }); return; }
    res.json(formatTenant(current, req));
    return;
  }

  if (logoUrl !== undefined && !logoUrl) {
    await db.delete(tenantLogosTable).where(eq(tenantLogosTable.tenantId, tenantId));
  }
  const [updated] = await db.update(tenantsTable).set(updates).where(eq(tenantsTable.id, tenantId)).returning();
  if (!updated) { res.status(404).json({ error: "Tenant not found" }); return; }
  res.json(formatTenant(updated, req));
});

// ── Gmail OAuth (send-only) ─────────────────────────────────────────────────
// Lets an admin connect their own Google account instead of hand-entering SMTP/API-key
// credentials. Mirrors the QuickBooks OAuth pattern in routes/integrations.ts, including
// the single-use CSRF nonce bound to tenant+user for the callback.

router.get("/settings/email/gmail/oauth/authorize-url", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) { res.status(403).json({ error: "Restricted to owner/admin roles" }); return; }

  const nonce = crypto.randomBytes(24).toString("hex");
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  const [existing] = await db.select({ emailProviderConfig: tenantsTable.emailProviderConfig }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  const prev = (existing?.emailProviderConfig as Record<string, string>) ?? {};
  await db.update(tenantsTable).set({
    emailProviderConfig: { ...prev, gmailOAuthNonce: nonce, gmailOAuthNonceExpiresAt: expiresAt, gmailOAuthUserId: String(userId) },
  }).where(eq(tenantsTable.id, tenantId));

  const redirectUri = `${req.protocol}://${req.get("host")}/api/settings/email/gmail/oauth/callback`;
  const { url, error } = buildGoogleAuthorizeUrl(redirectUri, `${tenantId}.${nonce}`);
  if (error) { res.status(400).json({ error }); return; }
  res.json({ url });
});

router.get("/settings/email/gmail/oauth/callback", async (req, res): Promise<void> => {
  const { code, state } = req.query as Record<string, string>;
  const separatorIndex = state ? state.indexOf(".") : -1;
  const tenantId = separatorIndex > 0 ? parseInt(state.slice(0, separatorIndex), 10) : NaN;
  const nonce = separatorIndex > 0 ? state.slice(separatorIndex + 1) : "";
  if (!tenantId || !nonce || !code) { res.status(400).send("Missing or malformed code/state"); return; }

  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  if (!tenant) { res.status(400).send("Unknown tenant"); return; }
  const prev = (tenant.emailProviderConfig as Record<string, string>) ?? {};

  // Validate the nonce against the one this tenant's admin was issued, constant-time, and
  // reject if missing, mismatched, or expired. Invalidate it immediately (single-use) so a
  // captured callback URL cannot be replayed to bind another attacker-controlled account.
  const nonceBuffer = Buffer.from(nonce);
  const pendingBuffer = Buffer.from(prev["gmailOAuthNonce"] ?? "");
  const nonceValid = !!prev["gmailOAuthNonce"]
    && nonceBuffer.length === pendingBuffer.length
    && crypto.timingSafeEqual(nonceBuffer, pendingBuffer)
    && !!prev["gmailOAuthNonceExpiresAt"]
    && new Date(prev["gmailOAuthNonceExpiresAt"]).getTime() > Date.now();

  const cleared = { ...prev };
  delete cleared["gmailOAuthNonce"];
  delete cleared["gmailOAuthNonceExpiresAt"];
  delete cleared["gmailOAuthUserId"];

  if (!nonceValid) {
    await db.update(tenantsTable).set({ emailProviderConfig: cleared }).where(eq(tenantsTable.id, tenantId));
    res.status(400).send("Gmail connection failed: invalid or expired authorization request. Please retry from Settings.");
    return;
  }

  const redirectUri = `${req.protocol}://${req.get("host")}/api/settings/email/gmail/oauth/callback`;
  const result = await exchangeGoogleCode(code, redirectUri);

  if (!result.success) {
    await db.update(tenantsTable).set({ emailProviderConfig: cleared }).where(eq(tenantsTable.id, tenantId));
    res.status(400).send(`Gmail connection failed: ${result.error}`);
    return;
  }

  await db.update(tenantsTable).set({
    emailProvider: "gmail",
    emailProviderConfig: { ...cleared, gmailRefreshToken: result.refreshToken, gmailEmail: result.email },
  }).where(eq(tenantsTable.id, tenantId));

  res.send("<html><body>Gmail connected successfully. You can close this window and return to Settings.</body></html>");
});

router.delete("/settings/email/gmail", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) { res.status(403).json({ error: "Restricted to owner/admin roles" }); return; }

  const [existing] = await db.select({ emailProviderConfig: tenantsTable.emailProviderConfig, emailProvider: tenantsTable.emailProvider }).from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  const prev = (existing?.emailProviderConfig as Record<string, string>) ?? {};
  const cleared = { ...prev };
  delete cleared["gmailRefreshToken"];
  delete cleared["gmailEmail"];

  await db.update(tenantsTable).set({
    emailProviderConfig: cleared,
    // Fall back to dev/no-provider mode if Gmail was the active provider, matching how
    // disconnecting an integration elsewhere in Settings leaves no dangling active state.
    emailProvider: existing?.emailProvider === "gmail" ? null : existing?.emailProvider,
  }).where(eq(tenantsTable.id, tenantId));

  res.sendStatus(204);
});

// ── Budget Data ─────────────────────────────────────────────────────────────
router.get("/settings/budget", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner and manager roles" });
    return;
  }
  try {
    const result = await db.execute(sql`
      SELECT budget_data FROM tenants WHERE id = ${tenantId}
    `);
    const row = result.rows[0] as Record<string, unknown> | undefined;
    const budgetData = row?.budget_data ?? null;
    res.json({ budgetData, categories: [], totalBudget: 0 });
  } catch (error) {
    if (!isMissingColumnError(error)) throw error;
    logger.error({ err: error, tenantId }, "Budget column is missing. Returning an empty budget.");
    res.json({ budgetData: null, categories: [], totalBudget: 0 });
  }
});

router.patch("/settings/budget", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner and manager roles" });
    return;
  }
  const { budgetData } = req.body;
  if (!budgetData || typeof budgetData !== 'object') {
    res.status(400).json({ error: "budgetData object is required" }); return;
  }
  let serviceIds: number[];
  try {
    serviceIds = budgetServiceLinks(budgetData);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid service assignments' }); return;
  }
  if (serviceIds.length) {
    const owned = await db.select({ id: servicesTable.id }).from(servicesTable)
      .where(and(eq(servicesTable.tenantId, tenantId), inArray(servicesTable.id, serviceIds)));
    if (owned.length !== serviceIds.length) {
      res.status(400).json({ error: 'Every budget service must belong to your company' }); return;
    }
  }
  try {
    await db.execute(sql`
      UPDATE tenants SET budget_data = ${JSON.stringify(budgetData)}::jsonb WHERE id = ${tenantId}
    `);
  } catch (error) {
    if (isMissingColumnError(error)) {
      res.status(503).json({ error: "Budget storage is not ready yet. Reload and try again." });
      return;
    }
    throw error;
  }
  res.json({ ok: true });
});

router.post("/settings/budget/divisions", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner and manager roles" });
    return;
  }
  const division = req.body?.division;
  const year = Number(req.body?.year);
  if (!division || typeof division !== "object" || typeof division.id !== "string" || typeof division.name !== "string" || !division.name.trim()) {
    res.status(400).json({ error: "A division name is required" });
    return;
  }
  if (!Number.isInteger(year)) {
    res.status(400).json({ error: "A budget year is required" });
    return;
  }
  try {
    const saved = await db.transaction(async tx => {
      const result = await tx.execute(sql`SELECT id, budget_data FROM tenants WHERE id = ${tenantId}`);
      if (!result.rows.length) throw new BudgetDocumentError("Company budget row was not found");
      const stored = result.rows[0]?.budget_data;
      const source = req.body?.budgetData == null ? stored ?? null : req.body.budgetData;
      const prepared = appendBudgetDivision(source, year, division);
      const serviceIds = budgetServiceLinks(prepared.years);
      if (serviceIds.length) {
        const owned = await db.select({ id: servicesTable.id }).from(servicesTable)
          .where(and(eq(servicesTable.tenantId, tenantId), inArray(servicesTable.id, serviceIds)));
        if (owned.length !== serviceIds.length) throw new BudgetDocumentError("Every budget service must belong to your company");
      }
      await tx.execute(sql`UPDATE tenants SET budget_data = ${JSON.stringify(prepared.years)}::jsonb WHERE id = ${tenantId}`);
      return { division: prepared.division, budgetData: prepared.years };
    });
    res.status(201).json(saved);
  } catch (error) {
    if (error instanceof BudgetDocumentError) {
      res.status(400).json({ error: error.message });
      return;
    }
    const code = (error as { code?: string })?.code;
    if (isMissingColumnError(error) || code === "42P01") {
      res.status(503).json({ error: "Budget storage is not ready yet. Reload and try again." });
      return;
    }
    if (code === "22P02") {
      res.status(400).json({ error: "The budget could not be stored. Reload the page and add the division again." });
      return;
    }
    throw error;
  }
});

router.patch("/settings/budget/divisions/:divisionId/name", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await isAdminRole(tenantId, userId))) {
    res.status(403).json({ error: "Restricted to owner and manager roles" });
    return;
  }
  const divisionId = Array.isArray(req.params.divisionId) ? req.params.divisionId[0] : req.params.divisionId;
  const year = Number(req.body?.year);
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!divisionId || !Number.isInteger(year) || !name) {
    res.status(400).json({ error: "divisionId, year, and name are required" });
    return;
  }

  const renamed = await db.transaction(async tx => {
    const result = await tx.execute(sql`
      SELECT budget_data FROM tenants WHERE id = ${tenantId}
    `);
    const row = result.rows[0] as { budget_data?: unknown } | undefined;
    const storedBudgetData = row?.budget_data;
    const rawYears = Array.isArray(storedBudgetData)
      ? storedBudgetData
      : storedBudgetData && typeof storedBudgetData === "object"
        ? [storedBudgetData]
        : [];
    const budgetData = rawYears.map(item => {
      if (!item || typeof item !== "object") return item;
      const budgetYear = item as Record<string, unknown>;
      if (Array.isArray(budgetYear.divisions)) return budgetYear;
      const itemYear = Number(budgetYear.year) || new Date().getFullYear();
      return {
        year: itemYear,
        divisions: [{
          ...budgetYear,
          id: typeof budgetYear.id === "string"
            ? budgetYear.id
            : itemYear === year ? divisionId : `legacy-${itemYear}`,
          name: typeof budgetYear.name === "string" ? budgetYear.name : "Main",
        }],
        overheadOverrides: {},
        companyMidYearCheckup: {},
        companyEndYearCheckup: {},
        savedAt: budgetYear.savedAt,
      };
    });
    if (budgetData.length === 0) return false;
    const budgetYear = budgetData.find(item =>
      item && typeof item === "object" && Number((item as Record<string, unknown>).year) === year
    ) as Record<string, unknown> | undefined;
    if (!budgetYear || !Array.isArray(budgetYear.divisions)) return false;
    const division = budgetYear.divisions.find(item =>
      item && typeof item === "object" && (item as Record<string, unknown>).id === divisionId
    ) as Record<string, unknown> | undefined;
    if (!division) return false;
    division.name = name;
    await tx.execute(sql`
      UPDATE tenants SET budget_data = ${JSON.stringify(budgetData)}::jsonb WHERE id = ${tenantId}
    `);
    return true;
  });

  if (!renamed) {
    res.status(404).json({ error: "Budget division not found" });
    return;
  }
  res.json({ ok: true, name });
});

router.get("/settings/users", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));

  const users = await db.select().from(usersTable).where(eq(usersTable.tenantId, tenantId)).orderBy(usersTable.name);
  res.json(users.map(u => ({
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    tenantId: u.tenantId,
    planTier: tenant?.planTier ?? "starter",
    avatarUrl: u.avatarUrl ?? null,
    isActive: u.isActive,
    hourlyRate: u.hourlyRate ?? null,
    hireDate: u.hireDate?.toISOString() ?? null,
    applicatorLicense: u.applicatorLicense ?? null,
    createdAt: u.createdAt.toISOString(),
  })));
});

router.post("/settings/users", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { email, name, role, password, hourlyRate, hireDate } = req.body;
  if (role === AI_EMPLOYEE_ROLE) { res.status(400).json({ error: "Add an AI employee from API & AI Access. They do not get a password." }); return; }
  if (!email || !name || !role || !password) { res.status(400).json({ error: "email, name, role, password required" }); return; }
  if (String(password).length < 8) { res.status(400).json({ error: "Password must be at least 8 characters" }); return; }

  const passwordHash = await bcrypt.hash(password, 10);
  const [user] = await withSoftwareCapacity(tenantId,"users",async tx=>tx.insert(usersTable).values({
    tenantId,
    email,
    name,
    role,
    passwordHash,
    hourlyRate: hourlyRate !== undefined && hourlyRate !== null ? parseFloat(hourlyRate) : null,
    hireDate: hireDate ? new Date(hireDate) : null,
  }).returning());

  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));

  res.status(201).json({
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    tenantId: user.tenantId,
    planTier: tenant?.planTier ?? "starter",
    avatarUrl: null,
    isActive: user.isActive,
    hourlyRate: user.hourlyRate ?? null,
    hireDate: user.hireDate?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
  });
});

router.patch("/settings/users/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  const { name, role, isActive, assignedLocationId, hourlyRate, hireDate, password, applicatorLicense } = req.body;
  if (password || role === AI_EMPLOYEE_ROLE) {
    const [existingUser] = await db.select({ role: usersTable.role }).from(usersTable).where(and(eq(usersTable.id, id), eq(usersTable.tenantId, tenantId)));
    const nextRole = role || existingUser?.role;
    if (password && (nextRole === AI_EMPLOYEE_ROLE || existingUser?.role === AI_EMPLOYEE_ROLE)) {
      res.status(400).json({ error: "AI employees do not have a password" });
      return;
    }
  }
  const updates: Partial<typeof usersTable.$inferInsert> = {};
  if (name) updates.name = name;
  if (role) updates.role = role;
  if (password) updates.passwordHash = await bcrypt.hash(password, 10);
  if (isActive !== undefined) updates.isActive = isActive;
  if (assignedLocationId !== undefined) updates.assignedLocationId = assignedLocationId ? parseInt(String(assignedLocationId), 10) : null;
  if (hourlyRate !== undefined) updates.hourlyRate = hourlyRate === null ? null : parseFloat(hourlyRate);
  if (hireDate !== undefined) updates.hireDate = hireDate ? new Date(hireDate) : null;
  if (applicatorLicense !== undefined) updates.applicatorLicense = applicatorLicense || null;

  const updated = await db.transaction(async tx => {
    if(updates.isActive===true){
      const [existing]=await tx.select({isActive:usersTable.isActive}).from(usersTable).where(and(eq(usersTable.id,id),eq(usersTable.tenantId,tenantId))).for("update");
      if(existing&&!existing.isActive)await assertSoftwareCapacity(tx,tenantId,"users");
    }
    const [record] = await tx.update(usersTable).set(updates).where(and(eq(usersTable.id, id), eq(usersTable.tenantId, tenantId))).returning();
    if (record && (updates.passwordHash || updates.isActive === false || updates.role === AI_EMPLOYEE_ROLE)) {
      await tx.delete(staffSessionsTable).where(and(eq(staffSessionsTable.userId, id), eq(staffSessionsTable.tenantId, tenantId)));
    }
    return record;
  });
  if (!updated) { res.status(404).json({ error: "Not found" }); return; }

  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  res.json({ id: updated.id, email: updated.email, name: updated.name, role: updated.role, tenantId: updated.tenantId, planTier: tenant?.planTier ?? "starter", avatarUrl: updated.avatarUrl ?? null, isActive: updated.isActive, assignedLocationId: updated.assignedLocationId ?? null, hourlyRate: updated.hourlyRate ?? null, hireDate: updated.hireDate?.toISOString() ?? null, applicatorLicense: updated.applicatorLicense ?? null, createdAt: updated.createdAt.toISOString() });
});

// POST /settings/test-email — send a test email to the calling user's address
router.post("/settings/test-email", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const [tenant] = await db.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  const [user] = await db.select({ email: usersTable.email, name: usersTable.name }).from(usersTable).where(and(eq(usersTable.id, userId), eq(usersTable.tenantId, tenantId)));
  if (!user?.email) { res.status(400).json({ error: "No email on file for your account" }); return; }
  const emailProviderConfig = (tenant as any).emailProviderConfig as Record<string, string> ?? {};
  const cfg: EmailProviderConfig = {
    provider: (emailProviderConfig.provider as EmailProviderConfig['provider']) ?? null,
    config: emailProviderConfig,
    fromAddress: emailProviderConfig.fromAddress ?? null,
  };
  const result = await sendEmail(cfg, user.email, "Test Email from Divine Edge OS", "This is a test email from Divine Edge OS.", `<p>Hi ${user.name ?? 'there'},</p><p>This is a test email confirming your notification templates are configured correctly.</p><p>— Divine Edge OS</p>`);
  if (result.success) {
    res.json({ ok: true, devOnly: result.devOnly ?? false });
  } else {
    res.status(500).json({ error: result.error ?? "Failed to send" });
  }
});

router.delete("/settings/users/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);
  await db.delete(usersTable).where(and(eq(usersTable.id, id), eq(usersTable.tenantId, tenantId)));
  res.sendStatus(204);
});

router.get("/settings/chemical-record-config", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!await isAdminRole(tenantId, getUserId(req))) { res.status(403).json({ error: "Office access required" }); return; }
  const tenant = await selectTenantById(tenantId);
  res.json(coerceChemicalRecordConfig(tenant?.chemicalRecordConfig, tenant?.chemicalRecordRequirements));
});

router.patch("/settings/chemical-record-config", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!await isAdminRole(tenantId, getUserId(req))) { res.status(403).json({ error: "Office access required" }); return; }
  const tenant = await selectTenantById(tenantId);
  const config = coerceChemicalRecordConfig({ ...(tenant?.chemicalRecordConfig as object ?? {}), ...(req.body ?? {}) }, tenant?.chemicalRecordRequirements);
  const legacy = legacyRequirementsFromConfig(config);
  await db.execute(sql`UPDATE tenants SET chemical_record_config = coalesce(chemical_record_config,'{}'::jsonb) || ${JSON.stringify(config)}::jsonb, chemical_record_requirements = ${JSON.stringify(legacy)}::jsonb WHERE id = ${tenantId}`);
  res.json(config);
});

export default router;
