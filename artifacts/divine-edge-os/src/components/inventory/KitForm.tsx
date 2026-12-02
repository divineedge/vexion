import { useState } from "react";
import { toast } from "sonner";
import {
  useCreateInventoryItem,
  useUpdateInventoryItem,
  type InventoryItem,
  type InventoryItemInput,
  type InventoryItemUpdate,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LinkedPartsEditor, type LinkRow } from "@/components/inventory/LinkedPartsEditor";
import { isInventoryKit, parseLinkedPartsDraft, priceWithMarkup, readUsesDefaultMarkup } from "@/lib/inventoryPartForm";
import { serverErrorMessage } from "@/lib/serverError";

function rowKey(): string {
  return `link-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function blankRows(): LinkRow[] {
  return [
    { key: rowKey(), inventoryItemId: null, quantity: "" },
    { key: rowKey(), inventoryItemId: null, quantity: "" },
  ];
}

export function KitForm({
  items,
  kit,
  defaultMarkupPct,
  onCancel,
  onSaved,
}: {
  items: InventoryItem[];
  kit: InventoryItem | null;
  defaultMarkupPct: number;
  onCancel?: () => void;
  onSaved: (item: InventoryItem) => void;
}) {
  const createKit = useCreateInventoryItem();
  const updateKit = useUpdateInventoryItem();
  const explicitMarkup = kit != null && readUsesDefaultMarkup(kit) === false;
  const [name, setName] = useState(kit?.name ?? "");
  const [sku, setSku] = useState(kit?.sku ?? "");
  const [description, setDescription] = useState(kit?.description ?? "");
  const [cost, setCost] = useState(kit?.costPrice != null ? String(kit.costPrice) : "");
  const [markup, setMarkup] = useState(explicitMarkup && kit?.markupPct != null ? String(kit.markupPct) : "");
  const [quantity, setQuantity] = useState(kit ? String(kit.quantity) : "0");
  const [unit, setUnit] = useState(kit?.unit || "each");
  const [linkQuantity, setLinkQuantity] = useState(kit?.linkedParts ? String(kit.linkedParts.quantity) : "1");
  const [links, setLinks] = useState<LinkRow[]>(kit?.linkedParts?.components.map(component => ({
    key: `link-${component.inventoryItemId}`,
    inventoryItemId: component.inventoryItemId,
    quantity: String(component.quantity),
  })) ?? blankRows());
  const [costOverride, setCostOverride] = useState(kit?.linkedParts?.costOverride != null ? String(kit.linkedParts.costOverride) : "");

  const costNumber = Number(cost);
  const markupNumber = markup.trim() === "" ? defaultMarkupPct : Number(markup);
  const sell = Number.isFinite(costNumber) && Number.isFinite(markupNumber)
    ? priceWithMarkup(costNumber, markupNumber)
    : null;
  const partChoices = items.filter(item => !isInventoryKit(item) || links.some(link => link.inventoryItemId === item.id));
  const saving = createKit.isPending || updateKit.isPending;

  function save() {
    if (!name.trim() || !sku.trim()) {
      toast.error("Name and SKU are required");
      return;
    }
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty < 0) {
      toast.error("Quantity must be a non-negative number");
      return;
    }
    const costPrice = cost.trim() === "" ? 0 : Number(cost);
    if (!Number.isFinite(costPrice) || costPrice < 0) {
      toast.error("Cost must be a non-negative number");
      return;
    }
    const linked = parseLinkedPartsDraft(linkQuantity, links, costOverride);
    if (!linked.ok) {
      toast.error(linked.error);
      return;
    }
    if (!linked.value) {
      toast.error("Add the parts this kit uses.");
      return;
    }
    const data = {
      name: name.trim(),
      sku: sku.trim(),
      description: description.trim() || undefined,
      costPrice,
      markupPct: markup.trim() === "" ? null : Number(markup),
      quantity: qty,
      reorderPoint: kit?.reorderPoint ?? 0,
      unit: unit.trim() || "each",
      stockAlerts: kit?.stockAlerts ?? false,
      catalogKind: "kit" as const,
      linkedParts: linked.value,
    };
    const done = (item: InventoryItem) => {
      toast.success(kit ? "Kit updated" : "Kit added");
      onSaved(item);
    };
    const fail = (error: unknown) => toast.error(serverErrorMessage(error, "Could not save kit"));
    // A blank markup is null so the company standard applies. The generated client types that field as a number.
    if (kit) updateKit.mutate({ id: kit.id, data: data as InventoryItemUpdate }, { onSuccess: done, onError: fail });
    else createKit.mutate({ data: data as InventoryItemInput }, { onSuccess: done, onError: fail });
  }

  return (
    <div className="space-y-4" data-testid="kit-form">
      <p className="text-sm text-muted-foreground">
        A kit has its own name and price. The parts below stay separate inventory items. Using this kit on a job, or reducing its quantity in Inventory, deducts those parts. Saving an estimate or invoice does not.
      </p>
      <div className="space-y-1.5">
        <label className="text-sm font-medium" htmlFor="kit-name">Name</label>
        <Input id="kit-name" data-testid="input-kit-name" value={name} onChange={event => setName(event.target.value)} placeholder="Zone repair kit" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="kit-sku">SKU</label>
          <Input id="kit-sku" data-testid="input-kit-sku" value={sku} onChange={event => setSku(event.target.value)} placeholder="KIT-ZONE" />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="kit-unit">Unit</label>
          <Input id="kit-unit" data-testid="input-kit-unit" value={unit} onChange={event => setUnit(event.target.value)} placeholder="each" />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="kit-cost">Cost</label>
          <Input id="kit-cost" data-testid="input-kit-cost" type="number" min={0} step="0.01" value={cost} onChange={event => setCost(event.target.value)} placeholder="0.00" />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="kit-markup">Markup %</label>
          <Input id="kit-markup" data-testid="input-kit-markup" type="number" min={0} step="1" value={markup} onChange={event => setMarkup(event.target.value)} placeholder={String(defaultMarkupPct)} />
        </div>
      </div>
      {sell != null && (
        <p className="text-sm" data-testid="text-kit-sell-price">
          Customer price ${sell.toFixed(2)} {unit.trim() || "each"}.
          {markup.trim() === "" ? ` Blank markup uses the company standard (${defaultMarkupPct}%).` : ""}
        </p>
      )}
      <div className="space-y-1.5">
        <label className="text-sm font-medium" htmlFor="kit-quantity">Kit quantity on hand</label>
        <Input id="kit-quantity" data-testid="input-kit-quantity" type="number" min={0} step="1" value={quantity} onChange={event => setQuantity(event.target.value)} />
        <p className="text-xs text-muted-foreground">This count is the kit itself. Reducing it deducts the parts. The parts keep their own counts until then.</p>
      </div>
      <div className="space-y-1.5">
        <label className="text-sm font-medium" htmlFor="kit-description">Description</label>
        <Input id="kit-description" data-testid="input-kit-description" value={description} onChange={event => setDescription(event.target.value)} placeholder="Optional" />
      </div>
      <LinkedPartsEditor
        kit
        items={partChoices}
        selfId={kit?.id ?? null}
        unit={unit || "each"}
        linkQuantity={linkQuantity}
        links={links}
        costOverride={costOverride}
        onLinkQuantity={setLinkQuantity}
        onLinks={setLinks}
        onCostOverride={setCostOverride}
      />
      <div className="flex gap-2 justify-end">
        {onCancel && <Button type="button" variant="outline" data-testid="button-cancel-kit" onClick={onCancel}>Cancel</Button>}
        <Button type="button" data-testid="button-save-kit" onClick={save} disabled={saving}>{saving ? "Saving..." : kit ? "Save kit" : "Add kit"}</Button>
      </div>
    </div>
  );
}
