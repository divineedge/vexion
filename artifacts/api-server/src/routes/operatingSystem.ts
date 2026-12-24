import { Router, type IRouter } from "express";
import {
  db, operatingSettingsTable, operatingDirectionTable, operatingCoreFocusTable,
  operatingPrioritiesTable, operatingIssuesTable, operatingMeetingsTable,
  operatingAssignmentsTable, operatingCheckupsTable, usersTable, divisionsTable,
  internalTasksTable, taskNotificationsTable, aiProviderConnectionsTable,
} from "@workspace/db";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getTenantId, getUserId } from "../lib/tenantHelper";
import { ADMIN_ROLES, getCallerRole } from "../lib/roles";
import {
  currentQuarter, resolvedLabels, sanitizeCustomLabels, sanitizeHiddenItems,
  type OperatingItemKey,
} from "../lib/operatingLabels";
import { callAiProvider, isAiProviderId, openProviderKey, type AiProviderId } from "../lib/aiProvider";

const router: IRouter = Router();

function asId(value: unknown): number | null {
  const id = typeof value === "number" ? value : parseInt(String(value ?? ""), 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function asText(value: unknown, max = 4000): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

async function loadSettings(tenantId: number) {
  const [row] = await db.select().from(operatingSettingsTable).where(eq(operatingSettingsTable.tenantId, tenantId));
  const hiddenItems = sanitizeHiddenItems(row?.hiddenItems ?? []);
  const customLabels = sanitizeCustomLabels(row?.customLabels ?? {});
  return {
    hiddenItems,
    customLabels,
    labels: resolvedLabels(customLabels, hiddenItems),
  };
}

function hidden(settings: { hiddenItems: string[] }, key: OperatingItemKey): boolean {
  return settings.hiddenItems.includes(key);
}

async function requireVisible(tenantId: number, key: OperatingItemKey, res: { status: (code: number) => { json: (body: unknown) => void } }): Promise<boolean> {
  const settings = await loadSettings(tenantId);
  if (hidden(settings, key)) {
    res.status(404).json({ error: "This item is hidden for your company" });
    return false;
  }
  return true;
}

async function userMap(tenantId: number) {
  const users = await db.select({ id: usersTable.id, name: usersTable.name, role: usersTable.role, managerId: usersTable.managerId })
    .from(usersTable).where(and(eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true)));
  return { users, names: new Map(users.map((user) => [user.id, user.name])) };
}

async function ensureDirection(tenantId: number) {
  const [existing] = await db.select().from(operatingDirectionTable).where(eq(operatingDirectionTable.tenantId, tenantId));
  if (existing) return existing;
  const [created] = await db.insert(operatingDirectionTable).values({ tenantId }).returning();
  return created;
}

async function connectedProvider(tenantId: number): Promise<{ provider: AiProviderId; apiKey: string; baseUrl: string | null } | null> {
  const rows = await db.select().from(aiProviderConnectionsTable)
    .where(and(eq(aiProviderConnectionsTable.tenantId, tenantId), eq(aiProviderConnectionsTable.enabled, true)));
  for (const row of rows) {
    if (!isAiProviderId(row.provider)) continue;
    const apiKey = openProviderKey(row.apiKeyEncrypted);
    if (!apiKey) continue;
    return { provider: row.provider, apiKey, baseUrl: row.provider === "custom" ? row.baseUrl : null };
  }
  return null;
}

async function assignmentView(tenantId: number, rows: Array<typeof operatingAssignmentsTable.$inferSelect>) {
  const { names } = await userMap(tenantId);
  const taskIds = rows.map((row) => row.taskId).filter((id): id is number => id != null);
  const tasks = taskIds.length
    ? await db.select().from(internalTasksTable).where(and(eq(internalTasksTable.tenantId, tenantId), inArray(internalTasksTable.id, taskIds)))
    : [];
  const taskMap = new Map(tasks.map((task) => [task.id, task]));
  return rows.map((row) => {
    const task = row.taskId ? taskMap.get(row.taskId) : undefined;
    const status = row.status === "draft" ? "draft" : (task?.status === "done" ? "done" : (task?.status ?? row.status));
    return {
      ...row,
      status,
      assignedToName: row.assignedToUserId ? names.get(row.assignedToUserId) ?? null : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      taskStatus: task?.status ?? null,
    };
  });
}

async function createLiveAssignment(input: {
  tenantId: number;
  userId: number;
  meetingId: number | null;
  title: string;
  assignedToUserId: number;
  dueDate: string | null;
  assignmentId?: number;
}) {
  const due = input.dueDate ?? new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const [task] = await db.insert(internalTasksTable).values({
    tenantId: input.tenantId,
    title: input.title,
    description: input.meetingId ? `From meeting ${input.meetingId}` : "Operating assignment",
    taskType: "custom",
    createdById: input.userId,
    assignedToUserId: input.assignedToUserId,
    assignedToRole: null,
    priority: "normal",
    status: "open",
    dueDate: due,
    contextType: input.meetingId ? "operating_meeting" : null,
    contextId: input.meetingId,
    source: "operating_meeting",
    sourceId: input.meetingId,
  }).returning();
  const [actor] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, input.userId));
  await db.insert(taskNotificationsTable).values({
    tenantId: input.tenantId,
    recipientUserId: input.assignedToUserId,
    taskId: task.id,
    type: "assigned",
    message: `${actor?.name ?? "Someone"} assigned you a task: "${task.title}"`,
    isRead: false,
  });
  if (input.assignmentId) {
    const [updated] = await db.update(operatingAssignmentsTable).set({
      taskId: task.id,
      assignedToUserId: input.assignedToUserId,
      dueDate: due,
      status: "open",
      title: input.title,
    }).where(and(eq(operatingAssignmentsTable.id, input.assignmentId), eq(operatingAssignmentsTable.tenantId, input.tenantId))).returning();
    return updated;
  }
  const [created] = await db.insert(operatingAssignmentsTable).values({
    tenantId: input.tenantId,
    meetingId: input.meetingId,
    taskId: task.id,
    title: input.title,
    assignedToUserId: input.assignedToUserId,
    dueDate: due,
    status: "open",
    createdById: input.userId,
  }).returning();
  return created;
}

router.get("/operating/settings", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const settings = await loadSettings(tenantId);
  const provider = await connectedProvider(tenantId);
  res.json({ ...settings, aiAvailable: !!provider });
});

router.patch("/operating/settings", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  if (role !== "company_owner" && role !== "office_manager") {
    res.status(403).json({ error: "Only the owner or office admin can change these settings" });
    return;
  }
  const current = await loadSettings(tenantId);
  const hiddenItems = req.body?.hiddenItems !== undefined ? sanitizeHiddenItems(req.body.hiddenItems) : current.hiddenItems;
  const customLabels = req.body?.customLabels !== undefined ? sanitizeCustomLabels(req.body.customLabels) : current.customLabels;
  const [existing] = await db.select().from(operatingSettingsTable).where(eq(operatingSettingsTable.tenantId, tenantId));
  if (existing) {
    await db.update(operatingSettingsTable).set({ hiddenItems, customLabels }).where(eq(operatingSettingsTable.tenantId, tenantId));
  } else {
    await db.insert(operatingSettingsTable).values({ tenantId, hiddenItems, customLabels });
  }
  const settings = await loadSettings(tenantId);
  const provider = await connectedProvider(tenantId);
  res.json({ ...settings, aiAvailable: !!provider });
});

router.get("/operating/direction", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const direction = await ensureDirection(tenantId);
  const focuses = await db.select().from(operatingCoreFocusTable).where(eq(operatingCoreFocusTable.tenantId, tenantId));
  const divisions = await db.select({ id: divisionsTable.id, name: divisionsTable.name }).from(divisionsTable)
    .where(and(eq(divisionsTable.tenantId, tenantId), eq(divisionsTable.isArchived, 0)));
  const personal = focuses.find((row) => row.level === "person" && row.userId === userId) ?? null;
  res.json({
    direction,
    divisionFocus: focuses.filter((row) => row.level === "division"),
    personalFocus: personal,
    divisions,
  });
});

router.patch("/operating/direction", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  await ensureDirection(tenantId);
  const updates: Partial<typeof operatingDirectionTable.$inferInsert> = {};
  if (req.body?.coreValues !== undefined) {
    if (role !== "company_owner") { res.status(403).json({ error: "Only the owner can change core values" }); return; }
    const values = Array.isArray(req.body.coreValues)
      ? req.body.coreValues.map((value: unknown) => asText(value, 80)).filter(Boolean).slice(0, 7)
      : [];
    updates.coreValues = values;
  }
  const officeEdit = role === "company_owner" || role === "office_manager";
  if (!officeEdit && req.body?.coreValues === undefined) {
    res.status(403).json({ error: "Only the owner or office admin can edit company direction" });
    return;
  }
  if (officeEdit) {
    if (req.body?.coreFocusPurpose !== undefined) updates.coreFocusPurpose = asText(req.body.coreFocusPurpose);
    if (req.body?.coreFocusNiche !== undefined) updates.coreFocusNiche = asText(req.body.coreFocusNiche);
    if (req.body?.tenYearTarget !== undefined) updates.tenYearTarget = asText(req.body.tenYearTarget);
    if (req.body?.fiveYearPicture !== undefined) updates.fiveYearPicture = asText(req.body.fiveYearPicture);
    if (req.body?.threeYearPicture !== undefined) updates.threeYearPicture = asText(req.body.threeYearPicture);
    if (req.body?.oneYearPlan !== undefined) updates.oneYearPlan = asText(req.body.oneYearPlan);
    if (req.body?.marketingTargetMarket !== undefined) updates.marketingTargetMarket = asText(req.body.marketingTargetMarket);
    if (req.body?.marketingDifferences !== undefined) updates.marketingDifferences = asText(req.body.marketingDifferences);
    if (req.body?.marketingProcess !== undefined) updates.marketingProcess = asText(req.body.marketingProcess);
    if (req.body?.marketingPromise !== undefined) updates.marketingPromise = asText(req.body.marketingPromise);
  }
  const [updated] = await db.update(operatingDirectionTable).set(updates).where(eq(operatingDirectionTable.tenantId, tenantId)).returning();
  res.json(updated);
});

router.put("/operating/core-focus", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  const level = req.body?.level === "division" || req.body?.level === "person" ? req.body.level : null;
  if (!level) { res.status(400).json({ error: "Choose division or person" }); return; }
  const purpose = asText(req.body?.purpose);
  const niche = asText(req.body?.niche);
  if (level === "person") {
    const [existing] = await db.select().from(operatingCoreFocusTable)
      .where(and(eq(operatingCoreFocusTable.tenantId, tenantId), eq(operatingCoreFocusTable.level, "person"), eq(operatingCoreFocusTable.userId, userId)));
    const sharedWithManager = req.body?.sharedWithManager === true;
    const row = existing
      ? (await db.update(operatingCoreFocusTable).set({ purpose, niche, sharedWithManager }).where(eq(operatingCoreFocusTable.id, existing.id)).returning())[0]
      : (await db.insert(operatingCoreFocusTable).values({ tenantId, level, userId, purpose, niche, sharedWithManager }).returning())[0];
    res.json(row);
    return;
  }
  const divisionId = asId(req.body?.divisionId);
  if (!divisionId) { res.status(400).json({ error: "Choose a division" }); return; }
  if (!(role === "company_owner" || role === "office_manager" || role === "department_manager" || role === "crew_manager")) {
    res.status(403).json({ error: "You cannot edit division core focus" });
    return;
  }
  const [existing] = await db.select().from(operatingCoreFocusTable)
    .where(and(eq(operatingCoreFocusTable.tenantId, tenantId), eq(operatingCoreFocusTable.level, "division"), eq(operatingCoreFocusTable.divisionId, divisionId)));
  const row = existing
    ? (await db.update(operatingCoreFocusTable).set({ purpose, niche }).where(eq(operatingCoreFocusTable.id, existing.id)).returning())[0]
    : (await db.insert(operatingCoreFocusTable).values({ tenantId, level, divisionId, purpose, niche }).returning())[0];
  res.json(row);
});

router.get("/operating/priorities", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await requireVisible(tenantId, "quarterPriorities", res))) return;
  const quarter = typeof req.query.quarter === "string" && req.query.quarter ? req.query.quarter : currentQuarter();
  const rows = await db.select().from(operatingPrioritiesTable)
    .where(and(eq(operatingPrioritiesTable.tenantId, tenantId), eq(operatingPrioritiesTable.quarter, quarter), isNull(operatingPrioritiesTable.archivedAt)))
    .orderBy(operatingPrioritiesTable.id);
  const { names } = await userMap(tenantId);
  res.json({ quarter, priorities: rows.map((row) => ({ ...row, ownerName: row.ownerUserId ? names.get(row.ownerUserId) ?? null : null })) });
});

router.post("/operating/priorities", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  if (!(await requireVisible(tenantId, "quarterPriorities", res))) return;
  if (!ADMIN_ROLES.has(role)) { res.status(403).json({ error: "Only office leadership can add quarter priorities" }); return; }
  const title = asText(req.body?.title, 200);
  if (!title) { res.status(400).json({ error: "Title is required" }); return; }
  const [row] = await db.insert(operatingPrioritiesTable).values({
    tenantId,
    title,
    ownerUserId: asId(req.body?.ownerUserId),
    quarter: asText(req.body?.quarter, 12) || currentQuarter(),
    doneDefinition: asText(req.body?.doneDefinition),
    createdById: userId,
  }).returning();
  res.status(201).json(row);
});

router.patch("/operating/priorities/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  if (!(await requireVisible(tenantId, "quarterPriorities", res))) return;
  const id = asId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid priority" }); return; }
  const [row] = await db.select().from(operatingPrioritiesTable).where(and(eq(operatingPrioritiesTable.id, id), eq(operatingPrioritiesTable.tenantId, tenantId)));
  if (!row) { res.status(404).json({ error: "Priority not found" }); return; }
  if (!ADMIN_ROLES.has(role) && row.ownerUserId !== userId) { res.status(403).json({ error: "You cannot edit this priority" }); return; }
  const updates: Partial<typeof operatingPrioritiesTable.$inferInsert> = {};
  if (typeof req.body?.title === "string" && req.body.title.trim()) updates.title = req.body.title.trim().slice(0, 200);
  if (req.body?.ownerUserId !== undefined) updates.ownerUserId = asId(req.body.ownerUserId);
  if (typeof req.body?.doneDefinition === "string") updates.doneDefinition = req.body.doneDefinition.trim();
  if (["on_track", "off_track", "done", "not_done"].includes(req.body?.status)) updates.status = req.body.status;
  if (req.body?.archived === true) updates.archivedAt = new Date();
  const [updated] = await db.update(operatingPrioritiesTable).set(updates).where(eq(operatingPrioritiesTable.id, id)).returning();
  res.json(updated);
});

router.get("/operating/issues", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await requireVisible(tenantId, "issues", res))) return;
  const rows = await db.select().from(operatingIssuesTable)
    .where(and(eq(operatingIssuesTable.tenantId, tenantId), isNull(operatingIssuesTable.archivedAt)))
    .orderBy(desc(operatingIssuesTable.createdAt));
  res.json({ issues: rows });
});

router.post("/operating/issues", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await requireVisible(tenantId, "issues", res))) return;
  const title = asText(req.body?.title, 200);
  if (!title) { res.status(400).json({ error: "Title is required" }); return; }
  const [row] = await db.insert(operatingIssuesTable).values({
    tenantId,
    title,
    details: asText(req.body?.details),
    horizon: req.body?.horizon === "long_term" ? "long_term" : "short_term",
    createdById: userId,
  }).returning();
  res.status(201).json(row);
});

router.patch("/operating/issues/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await requireVisible(tenantId, "issues", res))) return;
  const id = asId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid issue" }); return; }
  const updates: Partial<typeof operatingIssuesTable.$inferInsert> = {};
  if (typeof req.body?.title === "string" && req.body.title.trim()) updates.title = req.body.title.trim().slice(0, 200);
  if (typeof req.body?.details === "string") updates.details = req.body.details.trim();
  if (req.body?.horizon === "long_term" || req.body?.horizon === "short_term") updates.horizon = req.body.horizon;
  if (req.body?.status === "open" || req.body?.status === "solved") updates.status = req.body.status;
  if (req.body?.archived === true) updates.archivedAt = new Date();
  const [updated] = await db.update(operatingIssuesTable).set(updates)
    .where(and(eq(operatingIssuesTable.id, id), eq(operatingIssuesTable.tenantId, tenantId))).returning();
  if (!updated) { res.status(404).json({ error: "Issue not found" }); return; }
  res.json(updated);
});

router.get("/operating/meetings", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await requireVisible(tenantId, "meetings", res))) return;
  const rows = await db.select().from(operatingMeetingsTable)
    .where(eq(operatingMeetingsTable.tenantId, tenantId))
    .orderBy(desc(operatingMeetingsTable.meetingDate), desc(operatingMeetingsTable.id));
  res.json({ meetings: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() })) });
});

router.post("/operating/meetings", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await requireVisible(tenantId, "meetings", res))) return;
  const meetingDate = asText(req.body?.meetingDate, 10) || new Date().toISOString().slice(0, 10);
  const [row] = await db.insert(operatingMeetingsTable).values({
    tenantId,
    title: asText(req.body?.title, 120) || "Weekly meeting",
    meetingDate,
    notes: asText(req.body?.notes, 20000),
    attendeeIds: Array.isArray(req.body?.attendeeIds) ? req.body.attendeeIds.map(asId).filter((id: number | null): id is number => id != null) : [],
    createdById: userId,
  }).returning();
  res.status(201).json(row);
});

router.get("/operating/meetings/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await requireVisible(tenantId, "meetings", res))) return;
  const id = asId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid meeting" }); return; }
  const [meeting] = await db.select().from(operatingMeetingsTable)
    .where(and(eq(operatingMeetingsTable.id, id), eq(operatingMeetingsTable.tenantId, tenantId)));
  if (!meeting) { res.status(404).json({ error: "Meeting not found" }); return; }
  const assignments = await db.select().from(operatingAssignmentsTable)
    .where(and(eq(operatingAssignmentsTable.tenantId, tenantId), eq(operatingAssignmentsTable.meetingId, id)));
  const previous = await db.select().from(operatingMeetingsTable)
    .where(and(eq(operatingMeetingsTable.tenantId, tenantId)))
    .orderBy(desc(operatingMeetingsTable.meetingDate), desc(operatingMeetingsTable.id));
  const previousMeeting = previous.find((row) => row.id !== meeting.id && (row.meetingDate < meeting.meetingDate || (row.meetingDate === meeting.meetingDate && row.id < meeting.id)));
  const previousAssignments = previousMeeting
    ? await db.select().from(operatingAssignmentsTable).where(and(eq(operatingAssignmentsTable.tenantId, tenantId), eq(operatingAssignmentsTable.meetingId, previousMeeting.id)))
    : [];
  const settings = await loadSettings(tenantId);
  res.json({
    meeting: { ...meeting, rating: hidden(settings, "meetingRating") ? null : meeting.rating },
    assignments: await assignmentView(tenantId, assignments),
    previousProgress: previousMeeting ? {
      meetingId: previousMeeting.id,
      meetingDate: previousMeeting.meetingDate,
      title: previousMeeting.title,
      assignments: await assignmentView(tenantId, previousAssignments.filter((row) => row.status !== "draft")),
    } : null,
    showRating: !hidden(settings, "meetingRating"),
  });
});

router.patch("/operating/meetings/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await requireVisible(tenantId, "meetings", res))) return;
  const id = asId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid meeting" }); return; }
  const settings = await loadSettings(tenantId);
  const updates: Partial<typeof operatingMeetingsTable.$inferInsert> = {};
  if (typeof req.body?.title === "string") updates.title = req.body.title.trim().slice(0, 120) || "Weekly meeting";
  if (typeof req.body?.notes === "string") updates.notes = req.body.notes.slice(0, 20000);
  if (typeof req.body?.transcript === "string") updates.transcript = req.body.transcript.slice(0, 50000);
  if (typeof req.body?.meetingDate === "string") updates.meetingDate = req.body.meetingDate.slice(0, 10);
  if (Array.isArray(req.body?.attendeeIds)) updates.attendeeIds = req.body.attendeeIds.map(asId).filter((value: number | null): value is number => value != null);
  if (req.body?.rating !== undefined) {
    if (hidden(settings, "meetingRating")) { res.status(404).json({ error: "Meeting rating is hidden for your company" }); return; }
    const rating = Number(req.body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 10) { res.status(400).json({ error: "Rating must be from 1 to 10" }); return; }
    updates.rating = rating;
  }
  const [updated] = await db.update(operatingMeetingsTable).set(updates)
    .where(and(eq(operatingMeetingsTable.id, id), eq(operatingMeetingsTable.tenantId, tenantId))).returning();
  if (!updated) { res.status(404).json({ error: "Meeting not found" }); return; }
  res.json(updated);
});

router.post("/operating/meetings/:id/assignments", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await requireVisible(tenantId, "meetings", res))) return;
  if (!(await requireVisible(tenantId, "assignments", res))) return;
  const meetingId = asId(req.params.id);
  const title = asText(req.body?.title, 200);
  const assignedToUserId = asId(req.body?.assignedToUserId);
  if (!meetingId || !title || !assignedToUserId) { res.status(400).json({ error: "Title and a person are required" }); return; }
  const [meeting] = await db.select({ id: operatingMeetingsTable.id }).from(operatingMeetingsTable)
    .where(and(eq(operatingMeetingsTable.id, meetingId), eq(operatingMeetingsTable.tenantId, tenantId)));
  if (!meeting) { res.status(404).json({ error: "Meeting not found" }); return; }
  const [person] = await db.select({ id: usersTable.id }).from(usersTable)
    .where(and(eq(usersTable.id, assignedToUserId), eq(usersTable.tenantId, tenantId), eq(usersTable.isActive, true)));
  if (!person) { res.status(400).json({ error: "Choose a person in this company" }); return; }
  const created = await createLiveAssignment({
    tenantId, userId, meetingId, title, assignedToUserId, dueDate: asText(req.body?.dueDate, 10) || null,
  });
  const [view] = await assignmentView(tenantId, [created]);
  res.status(201).json(view);
});

router.post("/operating/meetings/:id/draft-from-ai", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await requireVisible(tenantId, "meetings", res))) return;
  const meetingId = asId(req.params.id);
  if (!meetingId) { res.status(400).json({ error: "Invalid meeting" }); return; }
  const [meeting] = await db.select().from(operatingMeetingsTable)
    .where(and(eq(operatingMeetingsTable.id, meetingId), eq(operatingMeetingsTable.tenantId, tenantId)));
  if (!meeting) { res.status(404).json({ error: "Meeting not found" }); return; }
  const provider = await connectedProvider(tenantId);
  if (!provider) { res.status(409).json({ error: "Connect an AI provider in Settings before drafting from a meeting" }); return; }
  const transcript = asText(req.body?.transcript, 50000) || meeting.transcript || meeting.notes;
  if (!transcript) { res.status(400).json({ error: "Add a transcript or notes first" }); return; }
  const { users } = await userMap(tenantId);
  const called = await callAiProvider({
    provider: provider.provider,
    apiKey: provider.apiKey,
    baseUrl: provider.baseUrl,
    maxReplyChars: 12000,
    instruction: "Write meeting notes and draft assignments from this transcript. Reply with JSON only: {\"notes\":\"...\",\"assignments\":[{\"title\":\"...\",\"assigneeName\":\"...\"}]}. Do not assign anyone. Drafts stay drafts until a person confirms. Use plain language.",
    context: { transcript, people: users.map((user) => user.name) },
  });
  if (!called.ok) { res.status(502).json({ error: called.error }); return; }
  let notes = meeting.notes;
  const drafts: Array<{ title: string; assignedToUserId: number | null }> = [];
  try {
    const parsed = JSON.parse(called.reply.replace(/^```json\s*|\s*```$/g, "")) as { notes?: string; assignments?: Array<{ title?: string; assigneeName?: string }> };
    if (typeof parsed.notes === "string" && parsed.notes.trim()) notes = parsed.notes.trim().slice(0, 20000);
    for (const item of parsed.assignments ?? []) {
      const title = asText(item.title, 200);
      if (!title) continue;
      const match = users.find((user) => user.name.toLowerCase() === String(item.assigneeName ?? "").trim().toLowerCase());
      drafts.push({ title, assignedToUserId: match?.id ?? null });
    }
  } catch {
    notes = called.reply.slice(0, 20000);
  }
  await db.update(operatingMeetingsTable).set({ notes, transcript }).where(eq(operatingMeetingsTable.id, meetingId));
  const created = [];
  for (const draft of drafts) {
    const [row] = await db.insert(operatingAssignmentsTable).values({
      tenantId,
      meetingId,
      title: draft.title,
      assignedToUserId: draft.assignedToUserId,
      status: "draft",
      createdById: userId,
    }).returning();
    created.push(row);
  }
  res.json({ notes, drafts: await assignmentView(tenantId, created) });
});

router.post("/operating/assignments/:id/confirm", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await requireVisible(tenantId, "assignments", res))) return;
  const id = asId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid assignment" }); return; }
  const [row] = await db.select().from(operatingAssignmentsTable)
    .where(and(eq(operatingAssignmentsTable.id, id), eq(operatingAssignmentsTable.tenantId, tenantId)));
  if (!row) { res.status(404).json({ error: "Assignment not found" }); return; }
  if (row.status !== "draft") { res.status(409).json({ error: "This assignment is already confirmed" }); return; }
  const assignedToUserId = asId(req.body?.assignedToUserId) ?? row.assignedToUserId;
  const title = asText(req.body?.title, 200) || row.title;
  if (!assignedToUserId) { res.status(400).json({ error: "Choose a person before confirming" }); return; }
  const updated = await createLiveAssignment({
    tenantId, userId, meetingId: row.meetingId, title, assignedToUserId,
    dueDate: asText(req.body?.dueDate, 10) || row.dueDate, assignmentId: row.id,
  });
  const [view] = await assignmentView(tenantId, [updated]);
  res.json(view);
});

router.post("/operating/assignments/:id/dismiss", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = asId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid assignment" }); return; }
  const [row] = await db.select().from(operatingAssignmentsTable)
    .where(and(eq(operatingAssignmentsTable.id, id), eq(operatingAssignmentsTable.tenantId, tenantId)));
  if (!row || row.status !== "draft") { res.status(404).json({ error: "Draft not found" }); return; }
  await db.update(operatingAssignmentsTable).set({ status: "dismissed" }).where(eq(operatingAssignmentsTable.id, id));
  res.json({ ok: true });
});

router.get("/operating/assignments", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await requireVisible(tenantId, "assignments", res))) return;
  const rows = await db.select().from(operatingAssignmentsTable)
    .where(eq(operatingAssignmentsTable.tenantId, tenantId))
    .orderBy(desc(operatingAssignmentsTable.createdAt));
  res.json({ assignments: await assignmentView(tenantId, rows.filter((row) => row.status !== "dismissed")) });
});

router.patch("/operating/assignments/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  if (!(await requireVisible(tenantId, "assignments", res))) return;
  const id = asId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid assignment" }); return; }
  const [row] = await db.select().from(operatingAssignmentsTable)
    .where(and(eq(operatingAssignmentsTable.id, id), eq(operatingAssignmentsTable.tenantId, tenantId)));
  if (!row || !row.taskId) { res.status(404).json({ error: "Assignment not found" }); return; }
  const title = typeof req.body?.title === "string" && req.body.title.trim() ? req.body.title.trim().slice(0, 200) : row.title;
  const assignedToUserId = req.body?.assignedToUserId !== undefined ? asId(req.body.assignedToUserId) : row.assignedToUserId;
  const status = req.body?.status === "done" || req.body?.status === "open" ? req.body.status : null;
  await db.update(operatingAssignmentsTable).set({ title, assignedToUserId }).where(eq(operatingAssignmentsTable.id, id));
  const taskUpdates: Partial<typeof internalTasksTable.$inferInsert> = { title, assignedToUserId };
  if (status === "done") {
    taskUpdates.status = "done";
    taskUpdates.completedAt = new Date();
  } else if (status === "open") {
    taskUpdates.status = "open";
    taskUpdates.completedAt = null;
  }
  await db.update(internalTasksTable).set(taskUpdates).where(and(eq(internalTasksTable.id, row.taskId), eq(internalTasksTable.tenantId, tenantId)));
  if (assignedToUserId && assignedToUserId !== row.assignedToUserId) {
    await db.insert(taskNotificationsTable).values({
      tenantId, recipientUserId: assignedToUserId, taskId: row.taskId, type: "assigned",
      message: `You were assigned: "${title}"`, isRead: false,
    });
  }
  const [updated] = await db.select().from(operatingAssignmentsTable).where(eq(operatingAssignmentsTable.id, id));
  const [view] = await assignmentView(tenantId, [updated]);
  res.json(view);
});

router.get("/operating/quarter-view", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await requireVisible(tenantId, "quarterView", res))) return;
  const quarter = currentQuarter();
  const settings = await loadSettings(tenantId);
  const priorities = hidden(settings, "quarterPriorities") ? [] : await db.select().from(operatingPrioritiesTable)
    .where(and(eq(operatingPrioritiesTable.tenantId, tenantId), eq(operatingPrioritiesTable.quarter, quarter), isNull(operatingPrioritiesTable.archivedAt)));
  const meetings = hidden(settings, "meetings") ? [] : await db.select().from(operatingMeetingsTable)
    .where(eq(operatingMeetingsTable.tenantId, tenantId)).orderBy(desc(operatingMeetingsTable.meetingDate));
  const assignments = hidden(settings, "assignments") ? [] : await db.select().from(operatingAssignmentsTable)
    .where(eq(operatingAssignmentsTable.tenantId, tenantId));
  const issues = hidden(settings, "issues") ? [] : await db.select().from(operatingIssuesTable)
    .where(and(eq(operatingIssuesTable.tenantId, tenantId), eq(operatingIssuesTable.status, "open"), isNull(operatingIssuesTable.archivedAt)));
  res.json({
    quarter,
    priorities,
    meetings: meetings.slice(0, 8),
    assignments: await assignmentView(tenantId, assignments.filter((row) => row.status !== "draft" && row.status !== "dismissed")),
    openIssues: issues.length,
  });
});

router.get("/operating/checkup", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  if (!(await requireVisible(tenantId, "yearlyCheckup", res))) return;
  const year = Number(req.query.year) || new Date().getUTCFullYear();
  const [row] = await db.select().from(operatingCheckupsTable)
    .where(and(eq(operatingCheckupsTable.tenantId, tenantId), eq(operatingCheckupsTable.year, year)));
  res.json({ year, checkup: row ?? null });
});

router.put("/operating/checkup", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const userId = getUserId(req);
  const role = await getCallerRole(tenantId, userId);
  if (!(await requireVisible(tenantId, "yearlyCheckup", res))) return;
  if (!ADMIN_ROLES.has(role)) { res.status(403).json({ error: "Only office leadership can save the yearly checkup" }); return; }
  const year = Number(req.body?.year) || new Date().getUTCFullYear();
  const answers = req.body?.answers && typeof req.body.answers === "object" ? req.body.answers as Record<string, number> : {};
  const notes = asText(req.body?.notes);
  const [existing] = await db.select().from(operatingCheckupsTable)
    .where(and(eq(operatingCheckupsTable.tenantId, tenantId), eq(operatingCheckupsTable.year, year)));
  const row = existing
    ? (await db.update(operatingCheckupsTable).set({ answers, notes }).where(eq(operatingCheckupsTable.id, existing.id)).returning())[0]
    : (await db.insert(operatingCheckupsTable).values({ tenantId, year, answers, notes, createdById: userId }).returning())[0];
  res.json({ year, checkup: row });
});

export default router;
