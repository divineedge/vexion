import { and, desc, eq, inArray, isNull, ne, notExists, or, sql } from "drizzle-orm";
import {
  crewMembersTable,
  crewsTable,
  customersTable,
  db,
  divisionsTable,
  estimatesTable,
  jobMessageReadsTable,
  jobMessagesTable,
  jobsTable,
  portalMessagesTable,
  staffMessageConversationsTable,
  staffMessageReadsTable,
  staffMessagesTable,
  taskNotificationsTable,
  usersTable,
  websiteIntakeSubmissionsTable,
} from "@workspace/db";
import { visibleJobMessageIds } from "./jobMessageAccess";
import { completeActionTask } from "./operationsDashboard";
import { ADMIN_ROLES, getCallerRole, isAdminRole } from "./roles";
import { reviewWebsiteSubmission } from "./websiteIntake";

const LEGACY_MANAGEMENT_ROLES = new Set(["owner", "admin", "manager", "admin_office"]);
const WHITEBOARD_TYPES = ["note_sent", "note_added", "note_reminder", "note_comment"] as const;

export type StaffAlertKind =
  | "portal_message"
  | "staff_message"
  | "estimate_accepted"
  | "information_request"
  | "ai_draft"
  | "vendor_bill_due"
  | "whiteboard";

export type StaffAlert = {
  kind: StaffAlertKind;
  source: string;
  sourceId: number | string;
  title: string;
  detail: string;
  href: string;
  createdAt: string;
  handleHint: string;
  draftKind?: string;
};

export type StaffAlertsPayload = {
  alerts: StaffAlert[];
  whiteboardUnread: number;
};

async function canManageAllStaffThreads(tenantId: number, userId: number): Promise<boolean> {
  const role = await getCallerRole(tenantId, userId);
  return ADMIN_ROLES.has(role) || LEGACY_MANAGEMENT_ROLES.has(role);
}

function jsonIds(value: unknown): number[] {
  if (Array.isArray(value)) return value.map(Number).filter(Number.isInteger);
  if (typeof value === "string") {
    try { return jsonIds(JSON.parse(value)); } catch { return []; }
  }
  return [];
}

function staffConversationPair(
  conversation: typeof staffMessageConversationsTable.$inferSelect,
): [number, number] | null {
  if (conversation.audienceType !== "staff") return null;
  const scoped = /^staff:(\d+):sender:(\d+)$/.exec(conversation.audienceKey);
  if (scoped) return [Number(scoped[2]), Number(scoped[1])];
  const canonical = /^staff:(\d+):(\d+)$/.exec(conversation.audienceKey);
  if (canonical) return [Number(canonical[1]), Number(canonical[2])];
  if (Number.isInteger(conversation.audienceId) && Number.isInteger(conversation.createdBy)) {
    return [conversation.createdBy, conversation.audienceId as number];
  }
  return null;
}

async function conversationMembers(
  tenantId: number,
  conversation: typeof staffMessageConversationsTable.$inferSelect,
): Promise<number[]> {
  if (conversation.audienceType === "staff") {
    const pair = staffConversationPair(conversation);
    if (!pair) return [];
    const ids = [...new Set(pair)];
    const active = await db.select({ id: usersTable.id }).from(usersTable)
      .where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true), inArray(usersTable.id, ids)));
    return active.map((row) => row.id);
  }
  if (conversation.audienceType === "company") {
    const rows = await db.select({ id: usersTable.id }).from(usersTable)
      .where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true)));
    return rows.map((row) => row.id);
  }
  if (conversation.audienceType === "technicians") {
    const rows = await db.select({ id: usersTable.id }).from(usersTable)
      .where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true), eq(usersTable.role, "technician")));
    return rows.map((row) => row.id);
  }
  if (conversation.audienceType === "admins") {
    const rows = await db.select({ id: usersTable.id, role: usersTable.role }).from(usersTable)
      .where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true)));
    return rows.filter((row) => ADMIN_ROLES.has(row.role) || LEGACY_MANAGEMENT_ROLES.has(row.role)).map((row) => row.id);
  }
  if (!Number.isInteger(conversation.audienceId)) return [];
  const id = conversation.audienceId as number;
  if (conversation.audienceType === "crew") {
    const [crew] = await db.select({ id: crewsTable.id, managerId: crewsTable.managerId }).from(crewsTable)
      .where(and(eq(crewsTable.id, id), eq(crewsTable.tenantId, tenantId))).limit(1);
    if (!crew) return [];
    const members = await db.select({ userId: crewMembersTable.userId }).from(crewMembersTable)
      .where(and(eq(crewMembersTable.crewId, id), eq(crewMembersTable.tenantId, tenantId)));
    const ids = members.map((row) => row.userId);
    if (crew.managerId) ids.push(crew.managerId);
    if (!ids.length) return [];
    const active = await db.select({ id: usersTable.id }).from(usersTable)
      .where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true), inArray(usersTable.id, [...new Set(ids)])));
    return active.map((row) => row.id);
  }
  if (conversation.audienceType === "division") {
    const [division] = await db.select().from(divisionsTable)
      .where(and(eq(divisionsTable.id, id), eq(divisionsTable.tenantId, tenantId), eq(divisionsTable.isArchived, 0))).limit(1);
    if (!division) return [];
    const explicitIds = jsonIds(division.technicianIds);
    const crewIds = jsonIds(division.crewIds);
    if (crewIds.length) {
      const members = await db.select({ userId: crewMembersTable.userId }).from(crewMembersTable)
        .where(and(eq(crewMembersTable.tenantId, tenantId), inArray(crewMembersTable.crewId, crewIds)));
      explicitIds.push(...members.map((row) => row.userId));
    }
    if (!explicitIds.length) return [];
    const active = await db.select({ id: usersTable.id }).from(usersTable)
      .where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true), inArray(usersTable.id, [...new Set(explicitIds)])));
    return active.map((row) => row.id);
  }
  return [];
}

async function alertConversationIds(tenantId: number, userId: number): Promise<number[]> {
  const conversations = await db.select().from(staffMessageConversationsTable)
    .where(eq(staffMessageConversationsTable.tenantId, tenantId));
  const visible: number[] = [];
  for (const conversation of conversations) {
    const members = await conversationMembers(tenantId, conversation);
    if (members.includes(userId)) {
      visible.push(conversation.id);
      continue;
    }
    if (conversation.audienceType !== "staff" && conversation.createdBy === userId) visible.push(conversation.id);
  }
  return visible;
}

async function unreadStaffMessageAlerts(tenantId: number, userId: number): Promise<StaffAlert[]> {
  const manageAll = await canManageAllStaffThreads(tenantId, userId);
  const generalConditions = [
    eq(staffMessagesTable.tenantId, tenantId),
    isNull(staffMessagesTable.conversationId),
    ne(staffMessagesTable.senderId, userId),
    notExists(db.select({ id: staffMessageReadsTable.messageId }).from(staffMessageReadsTable).where(and(
      eq(staffMessageReadsTable.messageId, staffMessagesTable.id),
      eq(staffMessageReadsTable.userId, userId),
    ))),
  ];
  if (manageAll) {
    generalConditions.push(or(
      eq(staffMessagesTable.threadUserId, userId),
      eq(staffMessagesTable.senderId, staffMessagesTable.threadUserId),
    )!);
  } else {
    generalConditions.push(eq(staffMessagesTable.threadUserId, userId));
  }

  const generalRows = await db.select({
    id: staffMessagesTable.id,
    body: staffMessagesTable.body,
    createdAt: staffMessagesTable.createdAt,
    senderId: staffMessagesTable.senderId,
    threadUserId: staffMessagesTable.threadUserId,
    senderName: usersTable.name,
  }).from(staffMessagesTable)
    .leftJoin(usersTable, and(eq(usersTable.id, staffMessagesTable.senderId), eq(usersTable.tenantId, tenantId)))
    .where(and(...generalConditions))
    .orderBy(desc(staffMessagesTable.createdAt))
    .limit(25);

  const alerts: StaffAlert[] = generalRows.map((row) => ({
    kind: "staff_message" as const,
    source: "staff_message",
    sourceId: row.id,
    title: `${row.senderName ?? "A staff member"} sent you a message`,
    detail: row.body.slice(0, 180),
    href: "/staff-messages",
    createdAt: row.createdAt.toISOString(),
    handleHint: "Open the conversation to read it, or mark it handled here.",
  }));

  const groupIds = await alertConversationIds(tenantId, userId);
  if (groupIds.length) {
    const groupRows = await db.select({
      id: staffMessagesTable.id,
      body: staffMessagesTable.body,
      createdAt: staffMessagesTable.createdAt,
      conversationId: staffMessagesTable.conversationId,
      senderName: usersTable.name,
    }).from(staffMessagesTable)
      .leftJoin(usersTable, and(eq(usersTable.id, staffMessagesTable.senderId), eq(usersTable.tenantId, tenantId)))
      .where(and(
        eq(staffMessagesTable.tenantId, tenantId),
        inArray(staffMessagesTable.conversationId, groupIds),
        ne(staffMessagesTable.senderId, userId),
        notExists(db.select({ id: staffMessageReadsTable.messageId }).from(staffMessageReadsTable).where(and(
          eq(staffMessageReadsTable.messageId, staffMessagesTable.id),
          eq(staffMessageReadsTable.userId, userId),
        ))),
      ))
      .orderBy(desc(staffMessagesTable.createdAt))
      .limit(25);
    for (const row of groupRows) {
      alerts.push({
        kind: "staff_message",
        source: "staff_message",
        sourceId: row.id,
        title: `${row.senderName ?? "A staff member"} sent a staff message`,
        detail: row.body.slice(0, 180),
        href: "/staff-messages",
        createdAt: row.createdAt.toISOString(),
        handleHint: "Open the conversation to read it, or mark it handled here.",
      });
    }
  }

  const jobIds = await visibleJobMessageIds(tenantId, userId);
  if (jobIds.length) {
    const jobRows = await db.select({
      id: jobMessagesTable.id,
      body: jobMessagesTable.body,
      createdAt: jobMessagesTable.createdAt,
      jobId: jobMessagesTable.jobId,
      senderName: usersTable.name,
    }).from(jobMessagesTable)
      .leftJoin(usersTable, and(eq(usersTable.id, jobMessagesTable.senderId), eq(usersTable.tenantId, tenantId)))
      .where(and(
        eq(jobMessagesTable.tenantId, tenantId),
        inArray(jobMessagesTable.jobId, jobIds),
        ne(jobMessagesTable.senderId, userId),
        notExists(db.select({ id: jobMessageReadsTable.messageId }).from(jobMessageReadsTable).where(and(
          eq(jobMessageReadsTable.messageId, jobMessagesTable.id),
          eq(jobMessageReadsTable.userId, userId),
        ))),
      ))
      .orderBy(desc(jobMessagesTable.createdAt))
      .limit(25);
    for (const row of jobRows) {
      alerts.push({
        kind: "staff_message",
        source: "job_message",
        sourceId: row.id,
        title: `${row.senderName ?? "A staff member"} sent a job message`,
        detail: row.body.slice(0, 180),
        href: `/schedule?jobId=${row.jobId}`,
        createdAt: row.createdAt.toISOString(),
        handleHint: "Open the job conversation to read it, or mark it handled here.",
      });
    }
  }

  return alerts;
}

async function unreadWhiteboardAlerts(tenantId: number, userId: number): Promise<StaffAlert[]> {
  const rows = await db.select({
    id: taskNotificationsTable.id,
    type: taskNotificationsTable.type,
    message: taskNotificationsTable.message,
    linkPath: taskNotificationsTable.linkPath,
    createdAt: taskNotificationsTable.createdAt,
  }).from(taskNotificationsTable)
    .where(and(
      eq(taskNotificationsTable.tenantId, tenantId),
      eq(taskNotificationsTable.recipientUserId, userId),
      eq(taskNotificationsTable.isRead, false),
      inArray(taskNotificationsTable.type, [...WHITEBOARD_TYPES]),
    ))
    .orderBy(desc(taskNotificationsTable.createdAt))
    .limit(25);

  return rows.map((row) => {
    const splitAt = row.message.indexOf(": ");
    const title = (splitAt > 0 ? row.message.slice(0, splitAt) : row.message).slice(0, 180);
    const detail = (splitAt > 0 ? row.message.slice(splitAt + 2) : row.message).slice(0, 180);
    return {
      kind: "whiteboard" as const,
      source: "whiteboard",
      sourceId: row.id,
      title,
      detail,
      href: row.linkPath || "/whiteboard",
      createdAt: row.createdAt.toISOString(),
      handleHint: "Open the whiteboard note to read it, or mark it handled here.",
    };
  });
}

export async function listStaffAlerts(tenantId: number, userId: number): Promise<StaffAlertsPayload> {
  const office = await isAdminRole(tenantId, userId);
  const alerts: StaffAlert[] = [];

  if (office) {
    const portalRows = await db.execute(sql`
      SELECT m.id, m.body, m.created_at, m.customer_id, c.name AS customer_name
      FROM portal_messages m
      JOIN customers c ON c.id = m.customer_id AND c.tenant_id = m.tenant_id
      WHERE m.tenant_id = ${tenantId} AND m.direction = 'inbound' AND m.handled_at IS NULL AND c.archived_at IS NULL
      ORDER BY m.created_at DESC LIMIT 25
    `);
    for (const row of portalRows.rows) {
      alerts.push({
        kind: "portal_message",
        source: "portal_message",
        sourceId: Number(row.id),
        title: `${row.customer_name ?? "A customer"} sent a portal message`,
        detail: String(row.body ?? "").slice(0, 180),
        href: `/portal-inbox/${row.customer_id}`,
        createdAt: new Date(String(row.created_at)).toISOString(),
        handleHint: "Reply in Portal Inbox, or mark the message handled.",
      });
    }

    const estimateRows = await db.execute(sql`
      SELECT e.id, e.total, e.approved_at, e.updated_at, c.name AS customer_name
      FROM estimates e
      LEFT JOIN customers c ON c.id = e.customer_id AND c.tenant_id = e.tenant_id
      WHERE e.tenant_id = ${tenantId} AND e.is_archived = false AND e.response_handled_at IS NULL
        AND e.status = 'approved'
      ORDER BY COALESCE(e.approved_at, e.updated_at) DESC LIMIT 25
    `);
    for (const row of estimateRows.rows) {
      const when = row.approved_at ?? row.updated_at;
      alerts.push({
        kind: "estimate_accepted",
        source: "estimate_response",
        sourceId: Number(row.id),
        title: `${row.customer_name ?? "A customer"} accepted an estimate`,
        detail: `Estimate #${row.id}`,
        href: `/estimates?estimateId=${row.id}`,
        createdAt: when ? new Date(String(when)).toISOString() : new Date().toISOString(),
        handleHint: "Schedule or convert the estimate, or mark the acceptance handled.",
      });
    }

    const quoteRows = await db.select({
      id: websiteIntakeSubmissionsTable.id,
      createdAt: websiteIntakeSubmissionsTable.createdAt,
      payload: websiteIntakeSubmissionsTable.payload,
    }).from(websiteIntakeSubmissionsTable)
      .where(and(
        eq(websiteIntakeSubmissionsTable.tenantId, tenantId),
        eq(websiteIntakeSubmissionsTable.kind, "quote"),
        eq(websiteIntakeSubmissionsTable.status, "pending"),
      ))
      .orderBy(desc(websiteIntakeSubmissionsTable.createdAt))
      .limit(25);
    for (const row of quoteRows) {
      const answers = (row.payload as { answers?: { name?: unknown } } | null)?.answers;
      const name = typeof answers?.name === "string" && answers.name.trim() ? answers.name.trim() : "A visitor";
      alerts.push({
        kind: "information_request",
        source: "website_quote",
        sourceId: row.id,
        title: `${name} requested information`,
        detail: "Website estimate inquiry awaiting review",
        href: "/website-forms?kind=quote&tab=inbox",
        createdAt: row.createdAt.toISOString(),
        handleHint: "Review the website inquiry, or mark it handled.",
      });
    }

    const { groupedPendingDraftAlert } = await import("./aiDraftAlerts");
    const draftAlert = await groupedPendingDraftAlert(tenantId);
    if (draftAlert) {
      alerts.push({
        kind: draftAlert.kind,
        source: draftAlert.source,
        sourceId: draftAlert.sourceId,
        title: draftAlert.title,
        detail: draftAlert.detail,
        href: draftAlert.href,
        createdAt: draftAlert.createdAt,
        handleHint: draftAlert.handleHint,
        draftKind: draftAlert.draftKind,
      });
    }

    const { listVendorBillAlerts } = await import("./vendorBillAlerts");
    for (const bill of await listVendorBillAlerts(tenantId)) {
      const label = bill.invoiceNumber || "Vendor bill";
      alerts.push({
        kind: "vendor_bill_due",
        source: "vendor_bill_due",
        sourceId: bill.id,
        title: bill.overdue ? `${label} is overdue` : `${label} is due soon`,
        detail: `${bill.vendorName ?? "Vendor"} · due ${bill.dueDate}`,
        href: `/vendors/documents/${bill.id}`,
        createdAt: `${bill.dueDate}T00:00:00.000Z`,
        handleHint: "Open the vendor bill. This alert stays until the bill is paid or archived.",
      });
    }

    const requestRows = await db.select({
      id: jobsTable.id,
      title: jobsTable.title,
      description: jobsTable.description,
      createdAt: jobsTable.createdAt,
      customerName: customersTable.name,
    }).from(jobsTable)
      .leftJoin(customersTable, and(eq(customersTable.id, jobsTable.customerId), eq(customersTable.tenantId, tenantId)))
      .where(and(
        eq(jobsTable.tenantId, tenantId),
        eq(jobsTable.source, "portal"),
        eq(jobsTable.status, "pending"),
      ))
      .orderBy(desc(jobsTable.createdAt))
      .limit(25);
    for (const row of requestRows) {
      alerts.push({
        kind: "information_request",
        source: "portal_request",
        sourceId: row.id,
        title: `${row.customerName ?? "A customer"} requested information`,
        detail: (row.description || row.title || "Portal service request").slice(0, 180),
        href: `/schedule?jobId=${row.id}`,
        createdAt: row.createdAt.toISOString(),
        handleHint: "Schedule or otherwise take care of the portal request.",
      });
    }
  }

  alerts.push(...await unreadStaffMessageAlerts(tenantId, userId));
  alerts.push(...await unreadWhiteboardAlerts(tenantId, userId));
  alerts.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));

  const [whiteboard] = await db.select({ count: sql<number>`count(*)::int` })
    .from(taskNotificationsTable)
    .where(and(
      eq(taskNotificationsTable.tenantId, tenantId),
      eq(taskNotificationsTable.recipientUserId, userId),
      eq(taskNotificationsTable.isRead, false),
      inArray(taskNotificationsTable.type, [...WHITEBOARD_TYPES]),
    ));

  return {
    alerts,
    whiteboardUnread: whiteboard?.count ?? 0,
  };
}

async function markStaffMessageRead(tenantId: number, userId: number, messageId: number): Promise<{ ok: true } | { error: string; status: number }> {
  const [message] = await db.select().from(staffMessagesTable)
    .where(and(eq(staffMessagesTable.id, messageId), eq(staffMessagesTable.tenantId, tenantId)));
  if (!message) return { error: "Staff message not found", status: 404 };
  if (message.senderId === userId) return { ok: true };
  await db.insert(staffMessageReadsTable).values({ messageId, userId }).onConflictDoNothing();
  return { ok: true };
}

async function markJobMessageRead(tenantId: number, userId: number, messageId: number): Promise<{ ok: true } | { error: string; status: number }> {
  const [message] = await db.select().from(jobMessagesTable)
    .where(and(eq(jobMessagesTable.id, messageId), eq(jobMessagesTable.tenantId, tenantId)));
  if (!message) return { error: "Job message not found", status: 404 };
  const visible = await visibleJobMessageIds(tenantId, userId);
  if (!visible.includes(message.jobId)) return { error: "Job message not found", status: 404 };
  await db.insert(jobMessageReadsTable).values({ messageId, userId }).onConflictDoNothing();
  return { ok: true };
}

export async function handleStaffAlert(
  tenantId: number,
  userId: number,
  source: string,
  sourceId: number | string,
): Promise<{ ok: true } | { error: string; status: number }> {
  if (source === "vendor_bill_due") {
    if (!(await isAdminRole(tenantId, userId))) return { error: "Office access is required", status: 403 };
    return { error: "Pay or archive this vendor bill to clear the alert", status: 409 };
  }
  if (typeof sourceId !== "number" || !Number.isInteger(sourceId) || sourceId <= 0) return { error: "Choose an alert to handle", status: 400 };

  if (source === "portal_message") {
    if (!(await isAdminRole(tenantId, userId))) return { error: "Office access is required", status: 403 };
    const result = await completeActionTask(tenantId, userId, "portal_message", sourceId);
    if ("error" in result) return result;
    return { ok: true };
  }
  if (source === "estimate_response") {
    if (!(await isAdminRole(tenantId, userId))) return { error: "Office access is required", status: 403 };
    const result = await completeActionTask(tenantId, userId, "estimate_response", sourceId);
    if ("error" in result) return result;
    return { ok: true };
  }
  if (source === "staff_message") return markStaffMessageRead(tenantId, userId, sourceId);
  if (source === "job_message") return markJobMessageRead(tenantId, userId, sourceId);
  if (source === "whiteboard") return markWhiteboardAlertHandled(tenantId, userId, sourceId);
  if (source === "website_quote") {
    if (!(await isAdminRole(tenantId, userId))) return { error: "Office access is required", status: 403 };
    const [row] = await db.select({ id: websiteIntakeSubmissionsTable.id, status: websiteIntakeSubmissionsTable.status, kind: websiteIntakeSubmissionsTable.kind })
      .from(websiteIntakeSubmissionsTable)
      .where(and(eq(websiteIntakeSubmissionsTable.id, sourceId), eq(websiteIntakeSubmissionsTable.tenantId, tenantId)));
    if (!row || row.kind !== "quote") return { error: "Information request not found", status: 404 };
    if (row.status !== "pending") return { ok: true };
    await reviewWebsiteSubmission(tenantId, userId, sourceId, { action: "review" });
    await db.update(taskNotificationsTable).set({ isRead: true }).where(and(
      eq(taskNotificationsTable.tenantId, tenantId),
      eq(taskNotificationsTable.type, "website_quote"),
      eq(taskNotificationsTable.isRead, false),
    ));
    return { ok: true };
  }
  if (source === "portal_request") {
    return { error: "Schedule this portal request to handle it", status: 409 };
  }
  if (source === "ai_draft") {
    if (!(await isAdminRole(tenantId, userId))) return { error: "Office access is required", status: 403 };
    return { error: "Approve or reject this draft from the AI Employees Hub", status: 409 };
  }
  return { error: "Choose an alert to handle", status: 400 };
}

async function markWhiteboardAlertHandled(
  tenantId: number,
  userId: number,
  notificationId: number,
): Promise<{ ok: true } | { error: string; status: number }> {
  const [row] = await db.select({
    id: taskNotificationsTable.id,
    recipientUserId: taskNotificationsTable.recipientUserId,
    type: taskNotificationsTable.type,
  }).from(taskNotificationsTable).where(and(
    eq(taskNotificationsTable.id, notificationId),
    eq(taskNotificationsTable.tenantId, tenantId),
  ));
  if (!row || row.recipientUserId !== userId || !WHITEBOARD_TYPES.includes(row.type as typeof WHITEBOARD_TYPES[number])) {
    return { error: "Whiteboard alert not found", status: 404 };
  }
  await db.update(taskNotificationsTable).set({ isRead: true }).where(and(
    eq(taskNotificationsTable.id, notificationId),
    eq(taskNotificationsTable.tenantId, tenantId),
    eq(taskNotificationsTable.recipientUserId, userId),
  ));
  return { ok: true };
}

export async function markWhiteboardNoteSeen(tenantId: number, userId: number, noteId: number): Promise<void> {
  await db.update(taskNotificationsTable).set({ isRead: true }).where(and(
    eq(taskNotificationsTable.tenantId, tenantId),
    eq(taskNotificationsTable.recipientUserId, userId),
    eq(taskNotificationsTable.isRead, false),
    inArray(taskNotificationsTable.type, [...WHITEBOARD_TYPES]),
    eq(taskNotificationsTable.linkPath, `/whiteboard?noteId=${noteId}`),
  ));
}

export async function markEstimateResponseHandled(tenantId: number, userId: number, estimateId: number): Promise<void> {
  await db.update(estimatesTable).set({
    responseHandledAt: new Date(),
    responseHandledByUserId: userId,
  }).where(and(
    eq(estimatesTable.id, estimateId),
    eq(estimatesTable.tenantId, tenantId),
    sql`${estimatesTable.status} IN ('approved', 'declined')`,
    sql`${estimatesTable.responseHandledAt} IS NULL`,
  ));
}

export async function markPortalThreadHandled(tenantId: number, userId: number, customerId: number): Promise<void> {
  await db.update(portalMessagesTable).set({
    handledAt: new Date(),
    handledByUserId: userId,
    readAt: new Date(),
  }).where(and(
    eq(portalMessagesTable.tenantId, tenantId),
    eq(portalMessagesTable.customerId, customerId),
    eq(portalMessagesTable.direction, "inbound"),
    isNull(portalMessagesTable.handledAt),
  ));
}

export async function notifyOfficeEstimateAccepted(tenantId: number, estimateId: number, customerName: string): Promise<void> {
  const office = await db.select({ id: usersTable.id }).from(usersTable).where(and(
    eq(usersTable.tenantId, tenantId),
    eq(usersTable.isActive, true),
    inArray(usersTable.role, ["company_owner", "office_manager", "department_manager"]),
  ));
  if (!office.length) return;
  await db.insert(taskNotificationsTable).values(office.map((user) => ({
    tenantId,
    recipientUserId: user.id,
    taskId: null,
    type: "estimate_accepted",
    message: `${customerName} accepted estimate #${estimateId}`,
    linkPath: `/estimates?estimateId=${estimateId}`,
    isRead: false,
  })));
  const { notifyStaffAlertPhones } = await import("./staffWebPush");
  void notifyStaffAlertPhones({
    tenantId,
    recipientUserIds: office.map((user) => user.id),
    eventKey: `estimate-accepted:${estimateId}`,
    title: `${customerName} accepted an estimate`,
    body: `Estimate #${estimateId}`,
    url: `/estimates?estimateId=${estimateId}`,
    data: { type: "estimate_accepted", estimateId },
  });
}
