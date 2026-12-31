import { useEffect, useMemo, useRef, useState } from 'react';
import { createVendor, customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InvoiceInventoryPicker } from '@/components/inventory/InvoiceInventoryPicker';
import { InvoiceInventoryCreateDialog } from '@/components/inventory/InvoiceInventoryCreateDialog';
import { InvoiceFileView } from '@/components/vendors/InvoiceFileView';
import { groupPdfTextItems, MAX_VENDOR_INVOICE_BYTES } from '@/lib/vendorInvoiceFile';
import { toast } from 'sonner';
import { Link, useLocation } from 'wouter';

type Line = {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  sku: string;
  unit: string;
  destinationType: string;
  destinationId: string | null;
  fillDate: string | null;
  classified?: boolean;
  inventoryItemId?: number | null;
  bbox?: { x?: number; y?: number; width?: number; height?: number; sku?: string; unit?: string };
};
type Choice = { id: number; name: string; sku?: string | null; quantity?: number; unit?: string | null; unitPrice?: number; isDraft?: boolean; title?: string; status?: string; currentGallons?: number; maxCapacity?: number };
type Invoice = {
  id: string;
  vendorId: number | null;
  draftVendorName: string | null;
  invoiceNumber: string;
  invoiceDate: string;
  totalAmount: number;
  taxAmount: number;
  shippingAmount: number;
  paymentStatus: string;
  vendorConfirmed: boolean;
  classificationComplete?: boolean;
  receipt?: { id: string; status: string } | null;
  fileUrl: string;
  fileName: string;
  fileType: string;
  vendorWarning: string | null;
  enteredVendorName?: string | null;
  lines: Line[];
  vendors: Choice[];
  tanks: Choice[];
  jobs: Choice[];
  items: Choice[];
};
type Reservation = { id: string; jobId: number; jobTitle: string; name: string; quantity: number; unitCost: number };
type IntakeRow = { id: string; vendorName: string | null; invoiceNumber: string | null; uploadedAt: string; totalAmount?: number };

const destinations = [
  ['overhead', 'Overhead'],
  ['inventory', 'Inventory'],
  ['bulk_fuel', 'Bulk fuel'],
  ['equipment', 'Equipment'],
  ['job_direct_expense', 'Job material'],
] as const;

export default function VendorDocumentsPage() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [, setLocation] = useLocation();
  const [ocrText, setOcrText] = useState('');
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [queue, setQueue] = useState<IntakeRow[]>([]);
  const [vendorId, setVendorId] = useState<number | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [vendorName, setVendorName] = useState('');
  const [addingLine, setAddingLine] = useState<Line | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [consumed, setConsumed] = useState<Record<string, string>>({});

  const loadReservations = () => customFetch<{ reservations: Reservation[] }>('/api/inventory-reservations').then(data => setReservations(data.reservations ?? [])).catch(() => setReservations([]));
  const loadQueue = () => customFetch<{ records: IntakeRow[] }>('/api/vendor-documents?queue=intake').then(data => setQueue(data.records ?? [])).catch(() => setQueue([]));
  const openInvoice = async (invoiceId: string) => {
    const opened = await customFetch<Invoice>(`/api/vendor-documents/${invoiceId}`);
    setInvoice({ ...opened, fileUrl: opened.fileUrl, lines: (opened.lines ?? []).map(normalizeLine) });
    setVendorId(opened.vendorId);
    setVendorName(opened.enteredVendorName?.trim() || opened.draftVendorName?.trim() || '');
    setConfirmed(opened.vendorConfirmed);
    setSourceFile(null);
  };
  useEffect(() => {
    void loadReservations();
    void loadQueue();
    const invoiceId = new URLSearchParams(window.location.search).get('invoiceId');
    if (invoiceId) void openInvoice(invoiceId).catch(cause => setError(cause instanceof Error ? cause.message : 'Could not open that invoice.'));
  }, []);

  const upload = async (file: File) => {
    setBusy(true);
    setError('');
    try {
      if (!file.size) throw new Error('That file is empty.');
      if (file.size > MAX_VENDOR_INVOICE_BYTES) throw new Error('That file is too large to review here. Use a PDF or image under 12 MB.');
      const typedVendor = vendorName.trim();
      const body = new FormData();
      body.append('file', file);
      if (typedVendor) body.append('vendorName', typedVendor);
      const pasted = ocrText.trim();
      const extracted = pasted || (isPdf(file) ? await readPdfText(file).catch(() => '') : '');
      if (extracted) body.append('ocrText', extracted.slice(0, 200_000));
      const created = await customFetch<Invoice>('/api/vendor-documents', { method: 'POST', body });
      const preview = URL.createObjectURL(file);
      setInvoice(current => {
        if (current?.fileUrl.startsWith('blob:')) URL.revokeObjectURL(current.fileUrl);
        return { ...created, fileUrl: preview, lines: (created.lines ?? []).map(normalizeLine) };
      });
      setSourceFile(file);
      setVendorId(created.vendorId);
      setVendorName(typedVendor || created.enteredVendorName?.trim() || created.draftVendorName?.trim() || '');
      setConfirmed(false);
      await loadReservations();
      await loadQueue();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Upload failed';
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const updateLine = (id: string, patch: Partial<Line>) => {
    setInvoice(current => current ? { ...current, lines: current.lines.map(line => line.id === id ? { ...line, ...patch } : line) } : current);
  };

  const linePayload = () => invoice ? invoice.lines.map(line => ({
    id: line.id,
    description: line.description,
    quantity: Number(line.quantity),
    unitPrice: Number(line.unitPrice),
    totalPrice: Number(line.totalPrice),
    sku: line.sku,
    unit: line.unit,
    destinationType: line.destinationType,
    destinationId: line.destinationId,
    fillDate: line.fillDate || String(invoice.invoiceDate).slice(0, 10),
  })) : [];

  const saveClassification = async () => {
    if (!invoice) return;
    setBusy(true);
    setError('');
    try {
      const saved = await customFetch<Invoice>(`/api/vendor-documents/${invoice.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vendorId,
          invoiceNumber: invoice.invoiceNumber,
          invoiceDate: String(invoice.invoiceDate).slice(0, 10),
          totalAmount: Number(invoice.totalAmount),
          taxAmount: Number(invoice.taxAmount),
          shippingAmount: Number(invoice.shippingAmount),
          paymentStatus: invoice.paymentStatus,
          vendorName,
          lines: linePayload(),
        }),
      });
      setInvoice(current => ({ ...saved, fileUrl: current?.fileUrl.startsWith('blob:') ? current.fileUrl : saved.fileUrl, lines: (saved.lines ?? []).map(normalizeLine) }));
      toast.success('Classification saved');
      await loadQueue();
    } catch (cause) {
      const message = cause && typeof cause === 'object' && 'data' in cause && typeof (cause as { data?: { error?: string } }).data?.error === 'string'
        ? (cause as { data: { error: string } }).data.error
        : cause instanceof Error ? cause.message : 'Could not save the classification';
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const createReceipt = async () => {
    if (!invoice) return;
    setBusy(true);
    setError('');
    try {
      await customFetch(`/api/vendor-documents/${invoice.id}/receipt`, { method: 'POST' });
      toast.success('Draft inventory receipt created. Stock stays the same until it is marked received.');
      await openInvoice(invoice.id);
    } catch (cause) {
      const message = cause && typeof cause === 'object' && 'data' in cause && typeof (cause as { data?: { error?: string } }).data?.error === 'string'
        ? (cause as { data: { error: string } }).data.error
        : cause instanceof Error ? cause.message : 'Could not create the inventory receipt';
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const post = async () => {
    if (!invoice || vendorId == null) return;
    setBusy(true);
    setError('');
    try {
      const saved = await customFetch<Invoice>(`/api/vendor-documents/${invoice.id}/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vendorConfirmed: confirmed,
          vendorId,
          invoiceNumber: invoice.invoiceNumber,
          invoiceDate: String(invoice.invoiceDate).slice(0, 10),
          totalAmount: Number(invoice.totalAmount),
          taxAmount: Number(invoice.taxAmount),
          shippingAmount: Number(invoice.shippingAmount),
          paymentStatus: invoice.paymentStatus,
          vendorName,
          lines: linePayload(),
        }),
      });
      setInvoice(current => ({ ...saved, fileUrl: current?.fileUrl.startsWith('blob:') ? current.fileUrl : saved.fileUrl }));
      toast.success('Invoice posted');
      await loadReservations();
      await loadQueue();
    } catch (cause) {
      const message = cause && typeof cause === 'object' && 'data' in cause && typeof (cause as { data?: { error?: string } }).data?.error === 'string'
        ? (cause as { data: { error: string } }).data.error
        : cause instanceof Error ? cause.message : 'Could not post the invoice';
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const addVendor = async () => {
    const name = vendorName.trim();
    if (!name) {
      toast.error('Enter a vendor name.');
      return;
    }
    setBusy(true);
    try {
      const created = await createVendor({ name });
      setInvoice(current => current ? {
        ...current,
        vendors: [...current.vendors.filter(vendor => vendor.id !== created.id), { id: created.id, name: created.name, isDraft: false }],
      } : current);
      setVendorId(created.id);
      setVendorName(created.name);
      toast.success(`Added vendor ${created.name}`);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not add that vendor';
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const applyCreatedPart = (line: Line, created: { inventoryItemId: number; name: string; sku: string; quantity: number; reused: boolean }) => {
    setInvoice(current => {
      if (!current) return current;
      const choice: Choice = { id: created.inventoryItemId, name: created.name, sku: created.sku, quantity: created.quantity, unit: line.unit.trim() || 'each', unitPrice: Number(line.unitPrice) || 0 };
      return {
        ...current,
        items: [...current.items.filter(item => item.id !== created.inventoryItemId), choice],
        lines: current.lines.map(row => row.id === line.id ? { ...row, destinationType: 'inventory', destinationId: String(created.inventoryItemId) } : row),
      };
    });
    toast.success(created.reused ? `Linked existing part ${created.name}` : `Added ${created.name} as a new inventory part`);
  };

  const reconcile = async (jobId: number) => {
    const lines = reservations.filter(row => row.jobId === jobId).map(row => ({ reservationId: row.id, consumedQuantity: Number(consumed[row.id] ?? row.quantity) }));
    await customFetch(`/api/jobs/${jobId}/inventory-reconciliation`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lines }) });
    toast.success('Leftover stock returned to general inventory');
    await loadReservations();
  };

  const groups = useMemo(() => {
    const map = new Map<number, Reservation[]>();
    reservations.forEach(row => map.set(row.jobId, [...(map.get(row.jobId) ?? []), row]));
    return [...map.entries()];
  }, [reservations]);

  return (
    <div className="space-y-4">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Invoice intake</h1>
          <p className="text-muted-foreground mt-1">Review an invoice beside the file, classify every line, and send fuel or job materials to the right place. An upload stays here until every line is classified. <Link href="/vendors/documents" className="text-primary underline">Open invoice history</Link></p>
        </div>
        <div className="flex gap-2 items-end">
          <label className="block text-sm">Vendor name<Input data-testid="upload-vendor-name" value={vendorName} onChange={event => setVendorName(event.target.value)} placeholder="Vendor you are uploading" /></label>
          <textarea className="min-h-16 w-64 rounded-md border bg-background p-2 text-sm" placeholder="Paste invoice text when the file is a photo" value={ocrText} onChange={event => setOcrText(event.target.value)} />
          <Button disabled={busy} onClick={() => fileRef.current?.click()}>Upload PDF or image</Button>
          <input ref={fileRef} hidden type="file" accept="application/pdf,image/*" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file); }} />
        </div>
      </div>
      {error && !invoice && <div className="rounded-md border border-red-500 bg-red-50 p-3 text-sm text-red-900">{error}</div>}
      {queue.length > 0 && (
        <div className="space-y-2 rounded-lg border p-4" data-testid="invoice-intake-queue">
          <h2 className="text-sm font-semibold">Waiting for classification</h2>
          <p className="text-xs text-muted-foreground">These uploads stay in intake until every line has a destination.</p>
          {queue.map(row => (
            <button key={row.id} type="button" className="flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm hover:bg-muted/40" data-testid={`intake-row-${row.id}`} onClick={() => { setLocation(`/vendors/documents/process?invoiceId=${row.id}`); void openInvoice(row.id); }}>
              <span>{row.vendorName || 'Vendor pending'} · {row.invoiceNumber || 'No invoice number'}</span>
              <span className="text-muted-foreground">{row.totalAmount == null ? '' : `$${Number(row.totalAmount).toFixed(2)}`}</span>
            </button>
          ))}
        </div>
      )}
      {invoice && (
        <div className="grid gap-4 lg:grid-cols-2 min-h-[70vh]">
          <InvoiceFileView file={sourceFile} fileUrl={invoice.fileUrl} fileType={invoice.fileType} fileName={invoice.fileName} />
          <div className="space-y-3 overflow-auto rounded-lg border p-4">
            {invoice.vendorWarning && <div className="rounded-md border border-amber-500 bg-amber-50 p-3 text-sm text-amber-950">New vendor detected: '{invoice.draftVendorName}'. Create a new profile or pick an existing vendor below.</div>}
            <label className="block text-sm">Vendor<select className="mt-1 w-full rounded border p-2" data-testid="vendor-select" value={vendorId ?? ''} onChange={event => setVendorId(event.target.value ? Number(event.target.value) : null)}><option value="">Choose a vendor</option>{invoice.vendors.map(vendor => <option key={vendor.id} value={vendor.id}>{vendor.name}{vendor.isDraft ? ' (new)' : ''}</option>)}</select></label>
            <div className="flex items-end gap-2">
              <label className="block flex-1 text-sm">Vendor name<Input data-testid="vendor-name" value={vendorName} onChange={event => setVendorName(event.target.value)} placeholder="Name you entered for this vendor" /></label>
              <Button type="button" variant="outline" data-testid="add-vendor" disabled={busy} onClick={() => void addVendor()}>Add vendor</Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-sm">Invoice number<Input value={invoice.invoiceNumber ?? ''} onChange={event => setInvoice({ ...invoice, invoiceNumber: event.target.value })} /></label>
              <label className="text-sm">Invoice date<Input type="date" value={String(invoice.invoiceDate ?? '').slice(0, 10)} onChange={event => setInvoice({ ...invoice, invoiceDate: event.target.value })} /></label>
              <label className="text-sm">Total<Input type="number" value={invoice.totalAmount ?? 0} onChange={event => setInvoice({ ...invoice, totalAmount: Number(event.target.value) })} /></label>
              <label className="text-sm">Tax<Input type="number" value={invoice.taxAmount ?? 0} onChange={event => setInvoice({ ...invoice, taxAmount: Number(event.target.value) })} /></label>
              <label className="text-sm">Shipping<Input type="number" value={invoice.shippingAmount ?? 0} onChange={event => setInvoice({ ...invoice, shippingAmount: Number(event.target.value) })} /></label>
            </div>
            <div>
              <h2 className="text-sm font-semibold">Parts and supplies</h2>
              <p className="text-xs text-muted-foreground">{(invoice.lines ?? []).length ? 'These lines were read from the file. Match a line to an inventory part, or add it as a new part.' : 'No parts or supplies were read from this file. For a photo, paste the invoice text and upload it again.'}</p>
            </div>
            <table className="w-full text-sm">
              <thead><tr className="text-left"><th>Item</th><th>Qty</th><th>Price</th><th>Send to</th><th>Fill date</th></tr></thead>
              <tbody>
                {(invoice.lines ?? []).map(line => (
                  <tr key={line.id}>
                    <td className="py-1 pr-2 space-y-1">
                      <Input aria-label="Part name" data-testid={`line-description-${line.id}`} value={line.description} onChange={event => updateLine(line.id, { description: event.target.value })} />
                      <Input aria-label="SKU" data-testid={`line-sku-${line.id}`} value={line.sku} onChange={event => updateLine(line.id, { sku: event.target.value })} placeholder="SKU" />
                    </td>
                    <td className="space-y-1">
                      <Input aria-label="Quantity" data-testid={`line-quantity-${line.id}`} type="number" min={0} step="any" value={line.quantity} onChange={event => updateLine(line.id, { quantity: Number(event.target.value) })} />
                      <Input aria-label="Unit" data-testid={`line-unit-${line.id}`} value={line.unit} onChange={event => updateLine(line.id, { unit: event.target.value })} placeholder="Unit" />
                    </td>
                    <td className="space-y-1">
                      <Input aria-label="Unit price" data-testid={`line-unit-price-${line.id}`} type="number" value={line.unitPrice} onChange={event => updateLine(line.id, { unitPrice: Number(event.target.value) })} />
                      <Input aria-label="Line total" data-testid={`line-total-${line.id}`} type="number" value={line.totalPrice} onChange={event => updateLine(line.id, { totalPrice: Number(event.target.value) })} />
                    </td>
                    <td>
                      <select className="rounded border p-1" value={line.destinationType} onChange={event => updateLine(line.id, { destinationType: event.target.value, destinationId: null })}>{destinations.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
                      {line.destinationType === 'bulk_fuel' && <select className="mt-1 block rounded border p-1" value={line.destinationId ?? ''} onChange={event => updateLine(line.id, { destinationId: event.target.value })}><option value="">Tank</option>{invoice.tanks.map(tank => <option key={tank.id} value={tank.id}>{tank.name}</option>)}</select>}
                      {line.destinationType === 'job_direct_expense' && <select className="mt-1 block rounded border p-1" value={line.destinationId ?? ''} onChange={event => updateLine(line.id, { destinationId: event.target.value })}><option value="">Job</option>{invoice.jobs.map(job => <option key={job.id} value={job.id}>{job.title ?? job.name}</option>)}</select>}
                      {line.destinationType === 'inventory' && (
                        <div className="mt-1 space-y-1">
                          <InvoiceInventoryPicker
                            value={line.destinationId == null || line.destinationId === '' ? null : Number(line.destinationId)}
                            selectedName={(invoice.items ?? []).find(item => String(item.id) === String(line.destinationId))?.name ?? null}
                            selectedSku={(invoice.items ?? []).find(item => String(item.id) === String(line.destinationId))?.sku ?? null}
                            suggestName={line.description}
                            suggestSku={line.sku}
                            onSelect={item => {
                              setInvoice(current => current ? {
                                ...current,
                                items: [...current.items.filter(row => row.id !== item.id), { id: item.id, name: item.name, sku: item.sku, quantity: item.quantity, unit: item.unit, unitPrice: item.unitPrice }],
                                lines: current.lines.map(row => row.id === line.id ? { ...row, destinationId: String(item.id), destinationType: 'inventory' } : row),
                              } : current);
                            }}
                            onCreateNew={() => setAddingLine(line)}
                            placeholder="Search inventory by name or SKU"
                            testId={`invoice-inventory-${line.id}`}
                          />
                          <Button type="button" variant="outline" size="sm" data-testid={`add-inventory-part-${line.id}`} onClick={() => setAddingLine(line)}>Add as new inventory part</Button>
                          <p className="text-xs text-muted-foreground">{line.destinationId ? 'Matched to an existing inventory part. Posting adds this quantity to that part.' : 'This line will be added as a new inventory part when you post.'}</p>
                        </div>
                      )}
                    </td>
                    <td>{line.destinationType === 'bulk_fuel' && <Input type="date" value={line.fillDate || String(invoice.invoiceDate ?? '').slice(0, 10)} onChange={event => updateLine(line.id, { fillDate: event.target.value })} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {error && <div className="rounded-md border border-red-500 bg-red-50 p-3 text-sm text-red-900">{error}</div>}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />I confirm this vendor assignment</label>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={busy || invoice.vendorConfirmed} data-testid="invoice-save-classification" onClick={() => void saveClassification()}>Save classification</Button>
              {!invoice.receipt && <Button type="button" variant="outline" disabled={busy} data-testid="invoice-create-receipt" onClick={() => void createReceipt()}>Create inventory receipt</Button>}
              <Button disabled={busy || invoice.vendorConfirmed || !confirmed} onClick={() => void post()}>{invoice.vendorConfirmed ? 'Posted' : 'Post invoice'}</Button>
            </div>
          </div>
        </div>
      )}
      {invoice && (
        <InvoiceInventoryCreateDialog
          open={addingLine != null}
          invoiceId={invoice.id}
          line={addingLine}
          onClose={() => setAddingLine(null)}
          onSaved={created => { if (addingLine) applyCreatedPart(addingLine, created); }}
        />
      )}
      {groups.length > 0 && (
        <div className="space-y-3 rounded-lg border p-4">
          <h2 className="text-lg font-semibold">Completed job material check</h2>
          {groups.map(([jobId, rows]) => (
            <div key={jobId} className="space-y-2">
              <p className="font-medium">{rows[0].jobTitle}</p>
              {rows.map(row => (
                <label key={row.id} className="flex items-center gap-2 text-sm">{row.name} reserved {row.quantity}. Used <Input className="w-24" type="number" value={consumed[row.id] ?? String(row.quantity)} onChange={event => setConsumed(current => ({ ...current, [row.id]: event.target.value }))} /></label>
              ))}
              <Button variant="outline" onClick={() => void reconcile(jobId)}>Save used quantity and return leftover</Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function normalizeLine(line: Line): Line {
  const bbox = line.bbox ?? {};
  return {
    ...line,
    description: line.description ?? '',
    quantity: Number(line.quantity ?? 0),
    unitPrice: Number(line.unitPrice ?? 0),
    totalPrice: Number(line.totalPrice ?? 0),
    sku: line.sku || bbox.sku || '',
    unit: line.unit || bbox.unit || '',
    classified: line.classified !== false,
  };
}

function isPdf(file: File): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

async function readPdfText(file: File): Promise<string> {
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = Math.min(doc.numPages, 8);
  const chunks: string[] = [];
  for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
    const page = await doc.getPage(pageNumber);
    const content = await page.getTextContent();
    chunks.push(groupPdfTextItems(content.items as { str?: string; transform?: number[] }[]));
  }
  return chunks.filter(Boolean).join('\n');
}
