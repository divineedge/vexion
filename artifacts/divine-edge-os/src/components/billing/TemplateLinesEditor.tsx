import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch, useListProperties, getListPropertiesQueryKey } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchableCombobox } from "@/components/shared/SearchableCombobox";
import { LineCatalogSearch } from "@/components/billing/LineCatalogSearch";
import { PassThroughFields } from "@/components/billing/PassThroughFields";
import { MatrixPriceNote } from "@/components/billing/MatrixPriceNote";
import { bundledAddOnTotal, linePatchFromHit, type BundledCharge, type BundledPart, type LineComponent } from "@/lib/lineEntry";
import { catalogPriceForProperty, type MeasuredProperty } from "@/lib/pricingMatrix";
import type { BundledService, CatalogServiceLite } from "@/components/estimates/ServiceBundlePicker";
import { ChevronDown, ChevronUp, Plus, Trash2 } from "lucide-react";

export interface TemplateLine {
  id: string;
  description: string;
  qty: number;
  unitPrice: number;
  markup: number;
  discount: number;
  isOptional: boolean;
  optionalPitchLine: string;
  groupId: string;
  kind?: "service" | "part" | "custom" | "plan" | "kit";
  serviceId?: number | null;
  serviceName?: string | null;
  priceOverridden?: boolean;
  inventoryItemId?: number | null;
  sku?: string | null;
  unit?: string | null;
  internalCost?: number | null;
  catalogId?: number | null;
  planTemplateId?: number | null;
  planTemplateName?: string | null;
  planBillingCycle?: string | null;
  category?: "labor" | "parts" | "other";
  bundledServices?: BundledService[];
  components?: LineComponent[] | null;
  bundledParts?: BundledPart[] | null;
  bundledCharges?: BundledCharge[] | null;
}

const EMPTY_SERVICES: CatalogServiceLite[] = [];

export function emptyTemplateLine(): TemplateLine {
  return {
    id: crypto.randomUUID(),
    description: "",
    qty: 1,
    unitPrice: 0,
    markup: 0,
    discount: 0,
    isOptional: false,
    optionalPitchLine: "",
    groupId: "",
  };
}

export function templateLineFromStored(raw: unknown): TemplateLine | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  if (row.type === "text_block") return null;
  const qty = Number(row.qty ?? row.quantity ?? 1);
  const kind = row.kind === "service" || row.kind === "part" || row.kind === "custom" || row.kind === "plan" || row.kind === "kit"
    ? row.kind
    : undefined;
  return {
    id: typeof row.id === "string" ? row.id : crypto.randomUUID(),
    description: typeof row.description === "string" ? row.description : "",
    qty: Number.isFinite(qty) && qty > 0 ? qty : 1,
    unitPrice: Number(row.unitPrice) || 0,
    markup: Number(row.markup) || 0,
    discount: Number(row.discount) || 0,
    isOptional: row.isOptional === true,
    optionalPitchLine: typeof row.optionalPitchLine === "string" ? row.optionalPitchLine : "",
    groupId: typeof row.groupId === "string" ? row.groupId : "",
    kind,
    serviceId: typeof row.serviceId === "number" ? row.serviceId : null,
    serviceName: typeof row.serviceName === "string" ? row.serviceName : null,
    priceOverridden: row.priceOverridden === true,
    inventoryItemId: typeof row.inventoryItemId === "number" ? row.inventoryItemId : null,
    sku: typeof row.sku === "string" ? row.sku : null,
    unit: typeof row.unit === "string" ? row.unit : null,
    internalCost: row.internalCost == null || row.internalCost === "" ? null : Number(row.internalCost),
    catalogId: typeof row.catalogId === "number" ? row.catalogId : null,
    planTemplateId: typeof row.planTemplateId === "number" ? row.planTemplateId : null,
    planTemplateName: typeof row.planTemplateName === "string" ? row.planTemplateName : null,
    planBillingCycle: typeof row.planBillingCycle === "string" ? row.planBillingCycle : null,
    category: row.category === "labor" || row.category === "parts" || row.category === "other" ? row.category : undefined,
    bundledServices: Array.isArray(row.bundledServices) ? row.bundledServices as BundledService[] : [],
    components: Array.isArray(row.components) ? row.components as LineComponent[] : null,
    bundledParts: Array.isArray(row.bundledParts) ? row.bundledParts as BundledPart[] : null,
    bundledCharges: Array.isArray(row.bundledCharges) ? row.bundledCharges as BundledCharge[] : null,
  };
}

export function repriceTemplateLines(lines: TemplateLine[], services: CatalogServiceLite[], property: MeasuredProperty | null): TemplateLine[] {
  let changed = false;
  const next = lines.map(item => {
    if (!item.serviceId || item.priceOverridden || (item.kind && item.kind !== "service")) return item;
    const service = services.find(row => row.id === item.serviceId);
    if (!service) return item;
    const extras = (item.bundledServices ?? []).reduce((sum, extra) => sum + (Number(extra.unitPrice) || 0), 0);
    const addOns = bundledAddOnTotal(item.bundledParts, item.bundledCharges);
    const unitPrice = Math.round((catalogPriceForProperty(service, property) + extras + addOns) * 100) / 100;
    if (unitPrice === item.unitPrice) return item;
    changed = true;
    return { ...item, unitPrice };
  });
  return changed ? next : lines;
}

type PropertyRow = MeasuredProperty & { id: number; address?: string | null; city?: string | null };

function propertyRows(data: unknown): PropertyRow[] {
  const source = (data as { items?: unknown } | null)?.items ?? data;
  if (!Array.isArray(source)) return [];
  return source.filter((row): row is PropertyRow => !!row && typeof row === "object" && typeof (row as PropertyRow).id === "number");
}

export function TemplateLinesEditor({
  lines,
  onChange,
  mode,
  testIdPrefix,
}: {
  lines: TemplateLine[];
  onChange: (update: TemplateLine[] | ((current: TemplateLine[]) => TemplateLine[])) => void;
  mode: "estimate" | "invoice";
  testIdPrefix: string;
}) {
  const [propertyId, setPropertyId] = useState<number | null>(null);
  const services = useQuery({
    queryKey: ["line-catalog-services"],
    queryFn: () => customFetch<CatalogServiceLite[]>("/api/services?activeOnly=true"),
    staleTime: 60_000,
  });
  const propertiesQuery = useListProperties({}, { query: { queryKey: getListPropertiesQueryKey({}) } });
  const properties = useMemo(() => propertyRows(propertiesQuery.data), [propertiesQuery.data]);
  const property = properties.find(row => row.id === propertyId) ?? null;
  const catalog = services.data ?? EMPTY_SERVICES;

  useEffect(() => {
    onChange(current => repriceTemplateLines(current, catalog, property));
  }, [catalog, property, onChange]);

  const updateLine = (index: number, patch: Partial<TemplateLine>) => {
    onChange(current => current.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label className="text-sm font-medium">Price services from a property</label>
        <SearchableCombobox
          testId={`${testIdPrefix}-pricing-property`}
          options={properties.map(row => ({
            value: String(row.id),
            label: [row.address, row.city].filter(Boolean).join(", ") || `Property #${row.id}`,
          }))}
          value={propertyId == null ? null : String(propertyId)}
          leadingOption={{ value: "none", label: "No property — catalog base price", keywords: ["base", "none"] }}
          displayLabel={<span className="text-muted-foreground">{property ? [property.address, property.city].filter(Boolean).join(", ") : "Choose a property to see matrix pricing"}</span>}
          onChange={value => setPropertyId(value === "none" ? null : Number(value))}
          placeholder="Choose a property to see matrix pricing"
          searchPlaceholder="Search properties"
          emptyText="No properties yet. Matrix prices appear once a property has a measurement."
          ariaLabel="Property used to price template services"
          title="Service lines use this property's measurements, the same way an estimate or invoice does"
        />
        <p className="text-xs text-muted-foreground">
          A service line stays linked to the catalog. Matrix pricing follows the property measurement here and again on a new estimate or invoice. A typed price stays as typed.
        </p>
      </div>

      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-sm">Line Items</h3>
        <Button variant="outline" size="sm" data-testid={`${testIdPrefix}-add-line`} onClick={() => onChange(current => [...current, emptyTemplateLine()])}>
          <Plus className="w-3.5 h-3.5 mr-1.5" /> Add Item
        </Button>
      </div>

      {lines.map((item, idx) => {
        const service = item.serviceId ? catalog.find(row => row.id === item.serviceId) : null;
        const testId = `${testIdPrefix}-line-${idx}`;
        return (
          <div key={item.id} className={`rounded-lg border p-4 space-y-3 ${item.isOptional ? "border-dashed border-amber-300 bg-amber-50/50" : ""}`}>
            <div className="flex items-start gap-2">
              <div className="flex flex-col gap-0.5 shrink-0 pt-0.5">
                <Button variant="ghost" size="sm" className="h-5 w-6 p-0 text-muted-foreground/60" onClick={() => onChange(current => {
                  if (idx === 0) return current;
                  const next = [...current];
                  [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                  return next;
                })} disabled={idx === 0} title="Move up">
                  <ChevronUp className="w-3 h-3" />
                </Button>
                <Button variant="ghost" size="sm" className="h-5 w-6 p-0 text-muted-foreground/60" onClick={() => onChange(current => {
                  if (idx >= current.length - 1) return current;
                  const next = [...current];
                  [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                  return next;
                })} disabled={idx === lines.length - 1} title="Move down">
                  <ChevronDown className="w-3 h-3" />
                </Button>
              </div>
              <LineCatalogSearch
                testId={testId}
                onSelect={(hit, extras) => {
                  const patch = linePatchFromHit(hit) as Partial<TemplateLine>;
                  if (hit.kind === "service" && extras?.service) patch.unitPrice = catalogPriceForProperty(extras.service, property);
                  updateLine(idx, { ...patch, components: null });
                }}
              />
              <Button variant="ghost" size="sm" className="text-muted-foreground h-9 w-9 p-0 shrink-0" title="Remove this line" onClick={() => onChange(current => current.filter((_, j) => j !== idx))} disabled={lines.length === 1}>
                <Trash2 className="w-3.5 h-3.5" />
              </Button>
            </div>

            {item.kind === "kit" && <p className="text-[10px] text-muted-foreground" data-testid={`${testId}-kit-note`}>Kit line. Stock moves when this kit is used on a job, not when this template is saved.</p>}
            {item.kind === "custom" && <p className="text-[10px] text-muted-foreground" data-testid={`${testId}-pass-note`}>Pass-through charge. No service catalog entry and no inventory deduction.</p>}
            {item.kind === "part" && <p className="text-[10px] text-muted-foreground">Inventory part. Stock is used on the job, not when this template is saved.</p>}
            <MatrixPriceNote service={item.kind === "service" || (!item.kind && item.serviceId) ? service : null} property={property} testId={`${testId}-matrix`} />

            <Input
              data-testid={`${testId}-description`}
              title="Line description shown to the customer"
              placeholder={item.kind === "custom" ? "Dump Truck Load, Equipment Rental" : "Description"}
              value={item.description}
              onChange={event => updateLine(idx, { description: event.target.value })}
            />

            {item.kind === "custom" ? (
              <div className="space-y-2">
                <div className="space-y-1 max-w-[8rem]">
                  <label className="text-xs text-muted-foreground">Qty</label>
                  <Input data-testid={`${testId}-qty`} type="number" min={1} step={1} value={item.qty} onChange={event => updateLine(idx, { qty: parseFloat(event.target.value) || 1 })} />
                </div>
                <PassThroughFields
                  testId={testId}
                  unit={item.unit}
                  internalCost={item.internalCost}
                  markup={item.markup}
                  unitPrice={item.unitPrice}
                  onChange={patch => updateLine(idx, patch)}
                />
              </div>
            ) : (
              <div className={`grid gap-2 ${mode === "estimate" ? "grid-cols-4" : "grid-cols-2"}`}>
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">Qty</label>
                  <Input data-testid={`${testId}-qty`} type="number" min={1} step={1} value={item.qty} onChange={event => updateLine(idx, { qty: parseFloat(event.target.value) || 1 })} />
                </div>
                <div className="space-y-1">
                  <label className="text-xs text-muted-foreground">Unit Price</label>
                  <Input data-testid={`${testId}-price`} type="number" min={0} step={0.01} title="Price per unit. Editing this keeps your amount when the property measurement changes." value={item.unitPrice} onChange={event => updateLine(idx, { unitPrice: parseFloat(event.target.value) || 0, priceOverridden: true })} />
                </div>
                {mode === "estimate" && (
                  <>
                    <div className="space-y-1">
                      <label className="text-xs text-muted-foreground">Markup %</label>
                      <Input type="number" min={0} step={1} value={item.markup} onChange={event => updateLine(idx, { markup: parseFloat(event.target.value) || 0 })} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs text-muted-foreground">Discount %</label>
                      <Input type="number" min={0} step={1} value={item.discount} onChange={event => updateLine(idx, { discount: parseFloat(event.target.value) || 0 })} />
                    </div>
                  </>
                )}
              </div>
            )}

            {mode === "estimate" && (
              <div className="flex items-center gap-3 flex-wrap">
                <label className="flex items-center gap-2 cursor-pointer text-sm">
                  <input type="checkbox" checked={item.isOptional} onChange={event => updateLine(idx, { isOptional: event.target.checked })} className="rounded" />
                  Mark as Optional (Add-On)
                </label>
                <span className="ml-auto text-sm font-medium">${(item.qty * item.unitPrice * (item.kind === "custom" ? 1 : (1 + item.markup / 100) * (1 - item.discount / 100))).toFixed(2)}</span>
              </div>
            )}
            {mode === "estimate" && item.isOptional && (
              <>
                <Input placeholder="Pitch line shown to the customer" value={item.optionalPitchLine} onChange={event => updateLine(idx, { optionalPitchLine: event.target.value })} className="text-sm" />
                <Input placeholder="Choice group — items with the same group name are pick-one" value={item.groupId} onChange={event => updateLine(idx, { groupId: event.target.value })} className="text-sm" />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
