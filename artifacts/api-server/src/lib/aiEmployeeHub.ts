import { and, desc, eq, ilike, or } from "drizzle-orm";
import {
  aiEmployeeNotificationsTable,
  aiEmployeeSopsTable,
  db,
  usersTable,
} from "@workspace/db";

export const QUESTION_KINDS = ["missing_rule", "lost", "alert"] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
export const SOP_SOURCES = ["internal", "external"] as const;
export type SopSource = (typeof SOP_SOURCES)[number];

export type SopRecord = {
  id: number;
  employeeId: number | null;
  title: string;
  body: string;
  category: string;
  source: SopSource;
  createdAt: string;
  updatedAt: string;
};

export type QuestionRecord = {
  id: number;
  employeeId: number | null;
  kind: QuestionKind;
  question: string;
  answer: string | null;
  status: string;
  sopId: number | null;
  createdAt: string;
  answeredAt: string | null;
};

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

export function isQuestionKind(value: string): value is QuestionKind {
  return (QUESTION_KINDS as readonly string[]).includes(value);
}

export function isSopSource(value: string): value is SopSource {
  return (SOP_SOURCES as readonly string[]).includes(value);
}

export function looksLost(reply: string): QuestionKind | null {
  const value = reply.toLowerCase();
  if (/\b(i('m| am) lost|i do not know|i don't know|not sure what to do)\b/.test(value)) return "lost";
  if (/\b(missing rule|no rule|need a rule|which rule)\b/.test(value)) return "missing_rule";
  return null;
}

function presentSop(row: typeof aiEmployeeSopsTable.$inferSelect): SopRecord {
  return {
    id: row.id,
    employeeId: row.employeeId,
    title: row.title,
    body: row.body,
    category: row.category,
    source: isSopSource(row.source) ? row.source : "internal",
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function presentQuestion(row: typeof aiEmployeeNotificationsTable.$inferSelect): QuestionRecord {
  return {
    id: row.id,
    employeeId: row.employeeId,
    kind: isQuestionKind(row.kind) ? row.kind : "alert",
    question: row.question,
    answer: row.answer,
    status: row.status,
    sopId: row.sopId,
    createdAt: row.createdAt.toISOString(),
    answeredAt: row.answeredAt ? row.answeredAt.toISOString() : null,
  };
}

export async function listSops(tenantId: number, filter: {
  q?: string;
  employeeId?: number;
  source?: string;
  category?: string;
} = {}): Promise<SopRecord[]> {
  const clauses = [eq(aiEmployeeSopsTable.tenantId, tenantId)];
  if (filter.employeeId) clauses.push(eq(aiEmployeeSopsTable.employeeId, filter.employeeId));
  if (filter.source && isSopSource(filter.source)) clauses.push(eq(aiEmployeeSopsTable.source, filter.source));
  if (filter.category) clauses.push(eq(aiEmployeeSopsTable.category, filter.category));
  if (filter.q) {
    const like = `%${filter.q}%`;
    clauses.push(or(ilike(aiEmployeeSopsTable.title, like), ilike(aiEmployeeSopsTable.body, like))!);
  }
  const rows = await db.select().from(aiEmployeeSopsTable).where(and(...clauses)).orderBy(desc(aiEmployeeSopsTable.updatedAt));
  return rows.map(presentSop);
}

export async function createSop(input: {
  tenantId: number;
  userId: number;
  title: unknown;
  body: unknown;
  category?: unknown;
  source?: unknown;
  employeeId?: unknown;
}): Promise<SopRecord> {
  const title = text(input.title, 160);
  const body = text(input.body, 8000);
  if (!title || !body) throw Object.assign(new Error("Title and playbook text are required"), { status: 400 });
  const source = typeof input.source === "string" && isSopSource(input.source) ? input.source : "internal";
  const category = text(input.category, 80) ?? "general";
  const employeeId = typeof input.employeeId === "number" && Number.isInteger(input.employeeId) && input.employeeId > 0
    ? input.employeeId
    : null;
  if (employeeId) {
    const [employee] = await db.select({ id: usersTable.id }).from(usersTable).where(and(
      eq(usersTable.id, employeeId), eq(usersTable.tenantId, input.tenantId),
    )).limit(1);
    if (!employee) throw Object.assign(new Error("AI employee not found"), { status: 404 });
  }
  const [created] = await db.insert(aiEmployeeSopsTable).values({
    tenantId: input.tenantId,
    employeeId,
    title,
    body,
    category,
    source,
    createdByUserId: input.userId,
  }).returning();
  return presentSop(created);
}

export async function updateSop(tenantId: number, id: number, change: Record<string, unknown>): Promise<SopRecord> {
  const [row] = await db.select().from(aiEmployeeSopsTable).where(and(
    eq(aiEmployeeSopsTable.id, id), eq(aiEmployeeSopsTable.tenantId, tenantId),
  )).limit(1);
  if (!row) throw Object.assign(new Error("Playbook not found"), { status: 404 });
  const title = "title" in change ? text(change.title, 160) : row.title;
  const body = "body" in change ? text(change.body, 8000) : row.body;
  if (!title || !body) throw Object.assign(new Error("Title and playbook text are required"), { status: 400 });
  const source = typeof change.source === "string" && isSopSource(change.source) ? change.source : row.source;
  const category = "category" in change ? (text(change.category, 80) ?? row.category) : row.category;
  let employeeId = row.employeeId;
  if ("employeeId" in change) {
    employeeId = typeof change.employeeId === "number" && Number.isInteger(change.employeeId) && change.employeeId > 0
      ? change.employeeId
      : null;
  }
  const [updated] = await db.update(aiEmployeeSopsTable).set({
    title, body, source, category, employeeId,
  }).where(and(eq(aiEmployeeSopsTable.id, id), eq(aiEmployeeSopsTable.tenantId, tenantId))).returning();
  return presentSop(updated);
}

export async function deleteSop(tenantId: number, id: number): Promise<void> {
  const deleted = await db.delete(aiEmployeeSopsTable).where(and(
    eq(aiEmployeeSopsTable.id, id), eq(aiEmployeeSopsTable.tenantId, tenantId),
  )).returning({ id: aiEmployeeSopsTable.id });
  if (deleted.length === 0) throw Object.assign(new Error("Playbook not found"), { status: 404 });
}

export function sopsAsMarkdown(sops: SopRecord[]): string {
  if (sops.length === 0) return "# Playbooks\n\nNo playbooks yet.\n";
  const sections = sops.map((sop) => {
    const who = sop.employeeId ? `AI employee ${sop.employeeId}` : "Company";
    return `## ${sop.title}\n\n- Source: ${sop.source}\n- Category: ${sop.category}\n- Applies to: ${who}\n\n${sop.body}`;
  });
  return `# Playbooks\n\n${sections.join("\n\n")}\n`;
}

export async function listQuestions(tenantId: number, status?: string): Promise<QuestionRecord[]> {
  const clauses = [eq(aiEmployeeNotificationsTable.tenantId, tenantId)];
  if (status === "open" || status === "answered") clauses.push(eq(aiEmployeeNotificationsTable.status, status));
  const rows = await db.select().from(aiEmployeeNotificationsTable).where(and(...clauses))
    .orderBy(desc(aiEmployeeNotificationsTable.createdAt));
  return rows.map(presentQuestion);
}

export async function createQuestion(input: {
  tenantId: number;
  employeeId?: number | null;
  kind: unknown;
  question: unknown;
}): Promise<QuestionRecord> {
  const kind = typeof input.kind === "string" && isQuestionKind(input.kind) ? input.kind : null;
  const question = text(input.question, 2000);
  if (!kind || !question) throw Object.assign(new Error("Choose missing rule, I'm lost, or alert, and enter the question"), { status: 400 });
  const [created] = await db.insert(aiEmployeeNotificationsTable).values({
    tenantId: input.tenantId,
    employeeId: input.employeeId ?? null,
    kind,
    question,
    status: "open",
  }).returning();
  return presentQuestion(created);
}

export async function saveAnswer(tenantId: number, id: number, userId: number, answerValue: unknown): Promise<QuestionRecord> {
  const answer = text(answerValue, 4000);
  if (!answer) throw Object.assign(new Error("Answer is required"), { status: 400 });
  const [row] = await db.select().from(aiEmployeeNotificationsTable).where(and(
    eq(aiEmployeeNotificationsTable.id, id), eq(aiEmployeeNotificationsTable.tenantId, tenantId),
  )).limit(1);
  if (!row) throw Object.assign(new Error("Question not found"), { status: 404 });
  const [updated] = await db.update(aiEmployeeNotificationsTable).set({
    answer,
    status: "answered",
    answeredAt: new Date(),
    answeredByUserId: userId,
  }).where(and(eq(aiEmployeeNotificationsTable.id, id), eq(aiEmployeeNotificationsTable.tenantId, tenantId))).returning();
  return presentQuestion(updated);
}

export async function addAnswerToSop(tenantId: number, id: number, userId: number): Promise<{ question: QuestionRecord; sop: SopRecord }> {
  const [row] = await db.select().from(aiEmployeeNotificationsTable).where(and(
    eq(aiEmployeeNotificationsTable.id, id), eq(aiEmployeeNotificationsTable.tenantId, tenantId),
  )).limit(1);
  if (!row) throw Object.assign(new Error("Question not found"), { status: 404 });
  if (!row.answer) throw Object.assign(new Error("Save an answer before adding it to a playbook"), { status: 400 });
  const sop = await createSop({
    tenantId,
    userId,
    title: row.question.slice(0, 160),
    body: `${row.question}\n\n${row.answer}`,
    category: row.kind === "lost" ? "lost" : "rules",
    source: "internal",
    employeeId: row.employeeId,
  });
  const [updated] = await db.update(aiEmployeeNotificationsTable).set({ sopId: sop.id }).where(and(
    eq(aiEmployeeNotificationsTable.id, id), eq(aiEmployeeNotificationsTable.tenantId, tenantId),
  )).returning();
  return { question: presentQuestion(updated), sop };
}
