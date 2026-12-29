/**
 * Business Tags — tenant-wide tag library.
 * Tags are created here in settings, then stored as text[] on customers/jobs/properties.
 * Slug-based dedup prevents near-duplicates from different spellings.
 */
import { Router, type IRouter } from "express";
import { db, businessTagsTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import { getTenantId } from "../lib/tenantHelper";
import { slugify } from "../lib/customerTags";
import { findSettingsTagConflict, isUniqueTagViolation, rewriteCustomerTagLabels, rewritePropertyTagLabels, settingsTagById } from "../lib/customerTagAttach";
import { logger } from "../lib/logger";

const router: IRouter = Router();

export { slugify };

async function attachCustomerLabels(tenantId: number, fromName: string, toName: string): Promise<void> {
  try {
    await rewriteCustomerTagLabels(tenantId, fromName, toName);
  } catch (error) {
    logger.error({ err: error, tenantId }, "Customer tag labels were not rewritten. Existing labels were left in place.");
  }
  try {
    await rewritePropertyTagLabels(tenantId, fromName, toName);
  } catch (error) {
    logger.error({ err: error, tenantId }, "Property tag labels were not rewritten. Existing labels were left in place.");
  }
}

// GET /tags — list all tags for the tenant
router.get("/tags", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const rows = await db
    .select()
    .from(businessTagsTable)
    .where(eq(businessTagsTable.tenantId, tenantId))
    .orderBy(businessTagsTable.name);
  res.json(rows);
});

// POST /tags — create a new tag (rejects near-duplicates by slug)
router.post("/tags", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const { name, color } = req.body as { name?: string; color?: string };

  if (!name || !name.trim()) {
    res.status(400).json({ error: "name is required" });
    return;
  }

  const trimmed = name.trim();
  const slug = slugify(trimmed);
  if (!slug) {
    res.status(400).json({ error: "Tag name must contain at least one letter or number" });
    return;
  }

  const existing = await findSettingsTagConflict(tenantId, trimmed, slug);
  if (existing) {
    res.status(409).json({
      error: `A tag with this name already exists: "${existing.name}". It looks the same — use it instead of creating a new one.`,
      conflictId: existing.id,
    });
    return;
  }

  try {
    const [tag] = await db
      .insert(businessTagsTable)
      .values({ tenantId, name: trimmed, slug, color: color ?? "#6b7280" })
      .returning();
    await attachCustomerLabels(tenantId, trimmed, tag.name);
    res.status(201).json(tag);
  } catch (error) {
    if (!isUniqueTagViolation(error)) throw error;
    res.status(409).json({
      error: "A tag with this name already exists. It looks the same — use it instead of creating a new one.",
    });
  }
});

// PATCH /tags/:id — rename or recolor a tag
router.patch("/tags/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(req.params.id, 10);
  const { name, color } = req.body as { name?: string; color?: string };
  const current = await settingsTagById(tenantId, id);
  if (!current) { res.status(404).json({ error: "Not found" }); return; }

  const updates: Partial<typeof businessTagsTable.$inferInsert> = {};

  if (name !== undefined) {
    const trimmed = name.trim();
    if (!trimmed) { res.status(400).json({ error: "name cannot be empty" }); return; }
    const newSlug = slugify(trimmed);
    if (!newSlug) { res.status(400).json({ error: "Tag name must contain at least one letter or number" }); return; }

    const conflict = await findSettingsTagConflict(tenantId, trimmed, newSlug, id);
    if (conflict) {
      res.status(409).json({ error: "Another tag normalises to the same name. Use that one instead." });
      return;
    }

    updates.name = trimmed;
    updates.slug = newSlug;
  }

  if (color !== undefined) updates.color = color;

  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "No fields to update" });
    return;
  }

  try {
    const [updated] = await db
      .update(businessTagsTable)
      .set(updates)
      .where(and(eq(businessTagsTable.id, id), eq(businessTagsTable.tenantId, tenantId)))
      .returning();

    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    if (updates.name && updates.name !== current.name) await attachCustomerLabels(tenantId, current.name, updated.name);
    res.json(updated);
  } catch (error) {
    if (!isUniqueTagViolation(error)) throw error;
    res.status(409).json({ error: "Another tag normalises to the same name. Use that one instead." });
  }
});

// DELETE /tags/:id — remove a tag from the library
router.delete("/tags/:id", async (req, res): Promise<void> => {
  const tenantId = getTenantId(req);
  const id = parseInt(req.params.id, 10);

  await db
    .delete(businessTagsTable)
    .where(and(eq(businessTagsTable.id, id), eq(businessTagsTable.tenantId, tenantId)));

  res.status(204).send();
});

export default router;
