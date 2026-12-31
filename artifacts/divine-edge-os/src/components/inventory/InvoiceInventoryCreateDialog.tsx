import { useEffect, useMemo, useState } from 'react';
import { customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { InvoiceInventoryPicker, type InvoiceInventoryHit } from '@/components/inventory/InvoiceInventoryPicker';
import { InventoryPhotoField } from '@/components/inventory/InventoryPhotoField';

type Named = { id: number; name: string };
type LinePrefill = {
  id: string;
  description: string;
  sku: string;
  unit: string;
  unitPrice: number;
};

type FormState = {
  name: string;
  sku: string;
  description: string;
  category: string;
  typeId: string;
  typeName: string;
  sizeId: string;
  sizeName: string;
  material: string;
  scheduleRating: string;
  vendorId: string;
  unitCost: string;
  markupPct: string;
  unit: string;
  reorderPoint: string;
  purchaseSize: string;
  purchaseUnit: string;
  usageUnit: string;
  coverageAmount: string;
  applicationRate: string;
  applicationRateUnit: string;
  commissionPct: string;
  lengthReceived: string;
  pricePerFoot: string;
  stockAlerts: boolean;
  availableForBlueprint: boolean;
  photoUrl: string | null;
  photoPreview: string | null;
};

function skuHint(value: string): string {
  for (const token of value.split(/[^A-Za-z0-9-]+/)) {
    if (token.length >= 3 && /[0-9]/.test(token) && /[A-Za-z]/.test(token)) return token;
  }
  return '';
}

const STOCK_UNITS = new Set(['gal', 'fl oz', 'lb', 'wt oz', 'oz']);

function lineStockUnit(unit: string): string {
  const value = unit.trim().toLowerCase();
  if (value === 'weight oz' || value === 'wt ounce' || value === 'wt ounces') return 'wt oz';
  if (value === 'fluid oz' || value === 'fl ounce') return 'fl oz';
  return STOCK_UNITS.has(value) ? value : '';
}

function emptyForm(line: LinePrefill): FormState {
  const stockUnit = lineStockUnit(line.unit);
  return {
    name: line.description,
    sku: line.sku.trim() || skuHint(line.description),
    description: '',
    category: '',
    typeId: '',
    typeName: '',
    sizeId: '',
    sizeName: '',
    material: '',
    scheduleRating: '',
    vendorId: '',
    unitCost: String(line.unitPrice ?? 0),
    markupPct: '',
    unit: line.unit.trim() || 'each',
    reorderPoint: '5',
    purchaseSize: '',
    purchaseUnit: stockUnit || 'gal',
    usageUnit: stockUnit,
    coverageAmount: '',
    applicationRate: '',
    applicationRateUnit: stockUnit || 'oz',
    commissionPct: '',
    lengthReceived: '',
    pricePerFoot: '',
    stockAlerts: true,
    availableForBlueprint: false,
    photoUrl: null,
    photoPreview: null,
  };
}

export function InvoiceInventoryCreateDialog({
  open, invoiceId, line, onClose, onSaved,
}: {
  open: boolean;
  invoiceId: string;
  line: LinePrefill | null;
  onClose: () => void;
  onSaved: (result: { inventoryItemId: number; name: string; sku: string; quantity: number; reused: boolean }) => void;
}) {
  const [form, setForm] = useState<FormState | null>(null);
  const [types, setTypes] = useState<Named[]>([]);
  const [sizes, setSizes] = useState<Named[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [vendors, setVendors] = useState<Named[]>([]);
  const [matches, setMatches] = useState<InvoiceInventoryHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !line) return;
    setForm(emptyForm(line));
    setError('');
    void Promise.all([
      customFetch<Named[]>('/api/inventory/types').catch(() => []),
      customFetch<Named[]>('/api/inventory/sizes').catch(() => []),
      customFetch<{ names?: string[] }>('/api/inventory/categories').catch(() => ({ names: [] })),
      customFetch<Named[]>('/api/vendors').catch(() => []),
    ]).then(([typeRows, sizeRows, categoryRows, vendorRows]) => {
      setTypes(Array.isArray(typeRows) ? typeRows : []);
      setSizes(Array.isArray(sizeRows) ? sizeRows : []);
      setCategories(categoryRows.names ?? []);
      setVendors(Array.isArray(vendorRows) ? vendorRows : []);
    });
  }, [open, line]);

  useEffect(() => {
    if (!open || !form) return;
    const params = new URLSearchParams();
    if (form.sku.trim()) params.set('suggestSku', form.sku.trim());
    if (form.name.trim()) params.set('suggestName', form.name.trim());
    params.set('q', form.sku.trim() || form.name.trim());
    params.set('limit', '8');
    const handle = window.setTimeout(() => {
      customFetch<{ records: InvoiceInventoryHit[]; suggestions?: InvoiceInventoryHit[] }>(`/api/vendor-documents/inventory-search?${params}`)
        .then(data => setMatches([...(data.suggestions ?? []), ...(data.records ?? [])].filter((row, index, all) => all.findIndex(item => item.id === row.id) === index)))
        .catch(() => setMatches([]));
    }, 200);
    return () => window.clearTimeout(handle);
  }, [open, form?.name, form?.sku]);

  const set = (patch: Partial<FormState>) => setForm(current => current ? { ...current, ...patch } : current);

  const save = async (inventoryItemId?: number) => {
    if (!line || !form) return;
    setBusy(true);
    setError('');
    try {
      if (inventoryItemId) {
        await customFetch(`/api/vendor-documents/${invoiceId}/lines/${line.id}/inventory-link`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ inventoryItemId }),
        });
        const match = matches.find(item => item.id === inventoryItemId);
        onSaved({ inventoryItemId, name: match?.name ?? form.name, sku: match?.sku ?? form.sku, quantity: match?.quantity ?? 0, reused: true });
        onClose();
        return;
      }
      const created = await customFetch<{ inventoryItemId: number; name: string; sku: string; quantity: number; reused: boolean }>(
        `/api/vendor-documents/${invoiceId}/lines/${line.id}/inventory-part`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: form.name,
            sku: form.sku,
            description: form.description,
            category: form.category,
            typeId: form.typeId ? Number(form.typeId) : undefined,
            type: form.typeId ? undefined : form.typeName,
            sizeId: form.sizeId ? Number(form.sizeId) : undefined,
            size: form.sizeId ? undefined : form.sizeName,
            material: form.material.trim() || undefined,
            scheduleRating: form.scheduleRating.trim() || undefined,
            vendorId: form.vendorId ? Number(form.vendorId) : undefined,
            unit: form.unit,
            unitCost: Number(form.unitCost) || 0,
            markupPct: form.markupPct === '' ? undefined : Number(form.markupPct),
            reorderPoint: Number(form.reorderPoint),
            purchaseSize: form.purchaseSize === '' ? undefined : Number(form.purchaseSize),
            purchaseUnit: form.purchaseUnit,
            usageUnit: form.usageUnit || undefined,
            coverageAmount: form.coverageAmount === '' ? undefined : Number(form.coverageAmount),
            coverageUnit: form.coverageAmount === '' ? undefined : 'sqft',
            applicationRate: form.applicationRate === '' ? undefined : Number(form.applicationRate),
            applicationRateUnit: form.applicationRate === '' ? undefined : form.applicationRateUnit,
            applicationRateArea: form.applicationRate === '' ? undefined : 1000,
            applicationRateAreaUnit: form.applicationRate === '' ? undefined : 'sqft',
            commissionPct: form.commissionPct === '' ? undefined : Number(form.commissionPct),
            lengthReceived: form.lengthReceived === '' ? undefined : Number(form.lengthReceived),
            pricePerFoot: form.pricePerFoot === '' ? undefined : Number(form.pricePerFoot),
            stockAlerts: form.stockAlerts,
            availableForBlueprint: form.availableForBlueprint,
            photoUrl: form.photoUrl,
          }),
        },
      );
      onSaved(created);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save that inventory part');
    } finally {
      setBusy(false);
    }
  };

  const categoryOptions = useMemo(() => {
    const names = new Set(categories);
    if (form?.category.trim()) names.add(form.category.trim());
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [categories, form?.category]);

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl" data-testid="invoice-inventory-create">
        <DialogHeader>
          <DialogTitle>Add inventory part from invoice</DialogTitle>
          <DialogDescription>Match an existing part, or fill in the same fields as the inventory item form. Quantity stays 0 until the invoice is posted or the receipt is marked received.</DialogDescription>
        </DialogHeader>
        {form && line && (
          <div className="space-y-3">
            <div>
              <p className="text-sm font-medium">Existing inventory</p>
              <InvoiceInventoryPicker
                suggestName={form.name}
                suggestSku={form.sku}
                placeholder="Browse or search existing parts"
                testId="invoice-create-match"
                onSelect={item => void save(item.id)}
              />
            </div>
            {matches.length > 0 && (
              <div className="rounded-md border p-2 space-y-1" data-testid="invoice-create-matches">
                <p className="text-xs text-muted-foreground">Likely matches already in inventory</p>
                {matches.map(item => (
                  <button key={item.id} type="button" className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-sm hover:bg-muted" onClick={() => void save(item.id)}>
                    <span>{item.name}{item.sku ? ` (${item.sku})` : ''}</span>
                    <span className="text-xs text-muted-foreground">Link</span>
                  </button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <label className="text-sm col-span-2">Name<Input data-testid="invoice-create-name" value={form.name} onChange={event => set({ name: event.target.value })} /></label>
              <label className="text-sm col-span-2">SKU<Input data-testid="invoice-create-sku" value={form.sku} onChange={event => set({ sku: event.target.value })} /></label>
              <div className="col-span-2">
                <InventoryPhotoField
                  photoUrl={form.photoUrl}
                  previewUrl={form.photoPreview}
                  testId="invoice-create-photo"
                  onChange={({ photoUrl, previewUrl }) => set({ photoUrl, photoPreview: previewUrl })}
                />
              </div>
              <label className="text-sm">Type
                <select className="mt-1 w-full rounded border p-2" data-testid="invoice-create-type" value={form.typeId} onChange={event => set({ typeId: event.target.value, typeName: '' })}>
                  <option value="">No type</option>
                  {types.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}
                </select>
                <Input className="mt-1" placeholder="Or type a new type" value={form.typeName} onChange={event => set({ typeName: event.target.value, typeId: '' })} />
              </label>
              <label className="text-sm">Size
                <select className="mt-1 w-full rounded border p-2" data-testid="invoice-create-size" value={form.sizeId} onChange={event => set({ sizeId: event.target.value, sizeName: '' })}>
                  <option value="">No size</option>
                  {sizes.map(size => <option key={size.id} value={size.id}>{size.name}</option>)}
                </select>
                <Input className="mt-1" placeholder="Or type a new size" value={form.sizeName} onChange={event => set({ sizeName: event.target.value, sizeId: '' })} />
              </label>
              <label className="text-sm">Material
                <Input className="mt-1" data-testid="invoice-create-material" placeholder="PVC, Poly, Brass..." value={form.material} onChange={event => set({ material: event.target.value })} />
              </label>
              <label className="text-sm">Schedule/Rating
                <Input className="mt-1" data-testid="invoice-create-schedule" placeholder="Sch 40, Class 200..." value={form.scheduleRating} onChange={event => set({ scheduleRating: event.target.value })} />
              </label>
              <label className="text-sm col-span-2">Category
                <select className="mt-1 w-full rounded border p-2" data-testid="invoice-create-category" value={form.category} onChange={event => set({ category: event.target.value })}>
                  <option value="">No category</option>
                  {categoryOptions.map(name => <option key={name} value={name}>{name}</option>)}
                </select>
                <Input className="mt-1" placeholder="Or type a new category" value={form.category} onChange={event => set({ category: event.target.value })} />
              </label>
              <label className="text-sm">Tax-inclusive unit cost<Input data-testid="invoice-create-cost" type="number" value={form.unitCost} onChange={event => set({ unitCost: event.target.value })} /></label>
              <label className="text-sm">Markup (%)<Input type="number" value={form.markupPct} onChange={event => set({ markupPct: event.target.value })} placeholder="Company standard" /></label>
              <label className="text-sm">Purchase size<Input data-testid="invoice-create-purchase-size" type="number" min={0} step="any" value={form.purchaseSize} onChange={event => set({ purchaseSize: event.target.value })} /></label>
              <label className="text-sm">Purchase unit
                <select className="mt-1 w-full rounded border p-2" data-testid="invoice-create-purchase-unit" value={form.purchaseUnit} onChange={event => set({ purchaseUnit: event.target.value })}>
                  <option value="gal">gal</option>
                  <option value="fl oz">fl oz</option>
                  <option value="lb">lb</option>
                  <option value="wt oz">wt oz</option>
                  <option value="oz">oz (fluid)</option>
                </select>
              </label>
              <label className="text-sm">Usage unit
                <select className="mt-1 w-full rounded border p-2" data-testid="invoice-create-usage-unit" value={form.usageUnit} onChange={event => set({ usageUnit: event.target.value })}>
                  <option value="">Same as unit</option>
                  <option value="fl oz">fl oz</option>
                  <option value="wt oz">wt oz</option>
                  <option value="oz">oz (fluid)</option>
                  <option value="lb">lb</option>
                  <option value="gal">gal</option>
                </select>
                <span className="mt-1 block text-xs text-muted-foreground">1 gal = 128 fl oz. 16 wt oz = 1 lb. Stored oz stays a fluid ounce. Reorder and purchase size can be a fraction, such as 0.25 lb.</span>
              </label>
              <label className="text-sm">Coverage (sq ft per purchase)<Input data-testid="invoice-create-coverage" type="number" min={0} step="any" value={form.coverageAmount} onChange={event => set({ coverageAmount: event.target.value })} /></label>
              <label className="text-sm">Application rate<Input type="number" min={0} step="any" value={form.applicationRate} onChange={event => set({ applicationRate: event.target.value })} /></label>
              <label className="text-sm">Rate unit
                <select className="mt-1 w-full rounded border p-2" data-testid="invoice-create-rate-unit" value={form.applicationRateUnit} onChange={event => set({ applicationRateUnit: event.target.value })}>
                  <option value="fl oz">fl oz</option>
                  <option value="wt oz">wt oz</option>
                  <option value="oz">oz (fluid)</option>
                  <option value="lb">lb</option>
                </select>
              </label>
              <label className="text-sm">Quantity<Input value="0" disabled /></label>
              <label className="text-sm">Reorder at<Input data-testid="invoice-create-reorder" type="number" min={0} step="any" value={form.reorderPoint} onChange={event => set({ reorderPoint: event.target.value })} /></label>
              <label className="text-sm">Unit<Input value={form.unit} onChange={event => set({ unit: event.target.value })} /></label>
              <label className="text-sm">Length received (ft)<Input type="number" value={form.lengthReceived} onChange={event => set({ lengthReceived: event.target.value })} /></label>
              <label className="text-sm">Price per foot<Input type="number" value={form.pricePerFoot} onChange={event => set({ pricePerFoot: event.target.value })} /></label>
              <label className="text-sm col-span-2">Description<Input value={form.description} onChange={event => set({ description: event.target.value })} /></label>
              <label className="text-sm">Commission (%)<Input type="number" value={form.commissionPct} onChange={event => set({ commissionPct: event.target.value })} /></label>
              <label className="text-sm">Vendor
                <select className="mt-1 w-full rounded border p-2" data-testid="invoice-create-vendor" value={form.vendorId} onChange={event => set({ vendorId: event.target.value })}>
                  <option value="">No vendor</option>
                  {vendors.map(vendor => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
                </select>
              </label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.stockAlerts} onChange={event => set({ stockAlerts: event.target.checked })} /> Stock alerts</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.availableForBlueprint} onChange={event => set({ availableForBlueprint: event.target.checked })} /> Available for blueprint</label>
            </div>
            {error && <p className="text-sm text-red-700">{error}</p>}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" data-testid="invoice-create-save" disabled={busy || !form?.name.trim()} onClick={() => void save()}>
            {matches.length ? 'Create new part' : 'Add inventory part'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
