import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useRoute } from 'wouter';
import { customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InvoiceFileView } from '@/components/vendors/InvoiceFileView';
import { InvoiceInventoryPicker } from '@/components/inventory/InvoiceInventoryPicker';
import { InvoiceInventoryCreateDialog } from '@/components/inventory/InvoiceInventoryCreateDialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { toast } from 'sonner';

type HistoryRow = {
  id: string;
  uploadedAt: string;
  vendorName: string | null;
  invoiceNumber: string | null;
  totalAmount?: number;
  paymentStatus: string;
  terms?: string | null;
  dueDate?: string | null;
  overdue?: boolean;
  importedIntoInventory: boolean;
  duplicate: boolean;
  duplicateOf: string[];
  vendorConfirmed: boolean;
  classificationComplete?: boolean;
  lines?: { sku?: string; inventoryItemId?: number | null; inventoryItemName?: string | null; inventoryItemSku?: string | null }[];
};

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
  inventoryItemId: number | null;
  inventoryItemName: string | null;
  inventoryItemSku: string | null;
  classified?: boolean;
};

const destinations = [
  ['overhead', 'Overhead'],
  ['inventory', 'Inventory'],
  ['bulk_fuel', 'Bulk fuel'],
  ['equipment', 'Equipment'],
  ['job_direct_expense', 'Job material'],
] as const;

type Receipt = {
  id: string;
  status: 'pending' | 'received';
  stockApplied: boolean;
  lines: { id: string; item: string; sku: string; quantity: number; inventoryItemId: number; unitCost?: number }[];
};

type InvoiceDetail = Omit<HistoryRow, 'lines'> & {
  vendorId: number | null;
  invoiceDate: string | null;
  taxAmount: number;
  shippingAmount: number;
  fileUrl: string;
  fileName: string;
  fileType: string;
  inventoryWarning: string | null;
  lines: Line[];
  vendors: { id: number; name: string; isDraft?: boolean }[];
  items?: { id: number; name: string; sku?: string | null }[];
  receipt?: Receipt | null;
};

function money(value: number | undefined): string {
  return `$${Number(value ?? 0).toFixed(2)}`;
}

function when(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export default function VendorInvoiceHistoryPage() {
  const [, params] = useRoute('/vendors/documents/:invoiceId');
  const invoiceId = params?.invoiceId && params.invoiceId !== 'process' ? params.invoiceId : null;
  if (invoiceId) return <InvoiceDetail invoiceId={invoiceId} />;
  return <InvoiceList />;
}

function InvoiceList() {
  const [, setLocation] = useLocation();
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [dueFrom, setDueFrom] = useState('');
  const [dueTo, setDueTo] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);

  const load = () => {
    const query = new URLSearchParams();
    if (dueFrom) query.set('dueFrom', dueFrom);
    if (dueTo) query.set('dueTo', dueTo);
    if (overdueOnly) query.set('overdue', 'true');
    query.set('queue', 'history');
    const suffix = `?${query}`;
    return customFetch<{ records: HistoryRow[] }>(`/api/vendor-documents${suffix}`)
      .then(data => setRows(data.records ?? []))
      .catch(cause => setError(cause instanceof Error ? cause.message : 'Could not load uploaded invoices.'));
  };

  useEffect(() => { void load(); }, [dueFrom, dueTo, overdueOnly]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(row =>
      (row.vendorName ?? '').toLowerCase().includes(q)
      || (row.invoiceNumber ?? '').toLowerCase().includes(q)
      || row.paymentStatus.toLowerCase().includes(q)
      || (row.lines ?? []).some(line =>
        line.inventoryItemId != null && (
          (line.inventoryItemName ?? '').toLowerCase().includes(q)
          || (line.inventoryItemSku ?? '').toLowerCase().includes(q)
          || String(line.inventoryItemId) === search.trim()
        ),
      ),
    );
  }, [rows, search]);

  return (
    <div className="space-y-4" data-testid="invoice-history">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Invoice history</h1>
          <p className="text-muted-foreground mt-1">Vendor invoices whose lines are classified. Open one to see the file and line items, or clean up a flagged duplicate. New uploads stay in invoice intake until every line is classified.</p>
        </div>
        <Link href="/vendors/documents/process"><Button variant="outline">Upload an invoice</Button></Link>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Input data-testid="invoice-history-search" placeholder="Search vendor, invoice number, or inventory item" value={search} onChange={event => setSearch(event.target.value)} className="max-w-sm" />
        <label className="text-sm">Due from<Input data-testid="invoice-due-from" type="date" value={dueFrom} onChange={event => setDueFrom(event.target.value)} /></label>
        <label className="text-sm">Due to<Input data-testid="invoice-due-to" type="date" value={dueTo} onChange={event => setDueTo(event.target.value)} /></label>
        <label className="flex items-center gap-2 text-sm"><input data-testid="invoice-overdue-only" type="checkbox" checked={overdueOnly} onChange={event => setOverdueOnly(event.target.checked)} /> Overdue only</label>
      </div>
      {error && <div className="rounded-md border border-red-500 bg-red-50 p-3 text-sm text-red-900">{error}</div>}
      {rows.some(row => row.duplicate) && (
        <div className="rounded-md border border-amber-500 bg-amber-50 p-3 text-sm text-amber-950" data-testid="invoice-duplicate-banner">
          Some uploads match another invoice on vendor, invoice number, and amount. They are flagged here so staff can delete the extra copy. Nothing is deleted automatically.
        </div>
      )}
      <div className="overflow-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left">
              <th className="p-2">Date uploaded</th>
              <th className="p-2">Vendor</th>
              <th className="p-2">Invoice number</th>
              <th className="p-2">Amount</th>
              <th className="p-2">Payment status</th>
              <th className="p-2">Terms</th>
              <th className="p-2">Due date</th>
              <th className="p-2">Imported into inventory</th>
              <th className="p-2">Duplicate</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(row => (
              <tr key={row.id} className="border-b hover:bg-muted/40 cursor-pointer" data-testid={`invoice-row-${row.id}`} onClick={() => setLocation(`/vendors/documents/${row.id}`)}>
                <td className="p-2">{when(row.uploadedAt)}</td>
                <td className="p-2">{row.vendorName || '—'}</td>
                <td className="p-2">{row.invoiceNumber || '—'}</td>
                <td className="p-2">{money(row.totalAmount)}</td>
                <td className="p-2">{row.paymentStatus.replace('_', ' ')}</td>
                <td className="p-2">{row.terms || '—'}</td>
                <td className="p-2" data-testid={`invoice-due-${row.id}`}>{row.dueDate || '—'}{row.overdue ? ' · Overdue' : ''}</td>
                <td className="p-2">{row.importedIntoInventory ? 'Yes' : 'No'}</td>
                <td className="p-2">{row.duplicate ? 'Flagged duplicate' : '—'}</td>
              </tr>
            ))}
            {!visible.length && <tr><td className="p-4 text-muted-foreground" colSpan={9}>No uploaded invoices yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function InvoiceDetail({ invoiceId }: { invoiceId: string }) {
  const [, setLocation] = useLocation();
  const [invoice, setInvoice] = useState<InvoiceDetail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmInventory, setConfirmInventory] = useState(false);
  const [addingLine, setAddingLine] = useState<Line | null>(null);

  const load = () => customFetch<InvoiceDetail>(`/api/vendor-documents/${invoiceId}`)
    .then(data => {
      if (data.classificationComplete === false) {
        setLocation(`/vendors/documents/process?invoiceId=${invoiceId}`);
        return;
      }
      setInvoice({
        ...data,
        taxAmount: Number(data.taxAmount ?? 0),
        shippingAmount: Number(data.shippingAmount ?? 0),
        totalAmount: Number(data.totalAmount ?? 0),
        lines: (data.lines ?? []).map(line => ({
          ...line,
          quantity: Number(line.quantity ?? 0),
          unitPrice: Number(line.unitPrice ?? 0),
          totalPrice: Number(line.totalPrice ?? 0),
          sku: line.sku ?? '',
          unit: line.unit ?? '',
          inventoryItemId: line.inventoryItemId == null ? null : Number(line.inventoryItemId),
          inventoryItemName: line.inventoryItemName ?? null,
          inventoryItemSku: line.inventoryItemSku ?? null,
          classified: line.classified !== false,
        })),
      });
    })
    .catch(cause => setError(cause instanceof Error ? cause.message : 'Could not open that invoice.'));

  useEffect(() => { void load(); }, [invoiceId]);

  const save = async () => {
    if (!invoice) return;
    setBusy(true);
    setError('');
    try {
      const saved = await customFetch<InvoiceDetail>(`/api/vendor-documents/${invoice.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vendorId: invoice.vendorId,
          invoiceNumber: invoice.invoiceNumber,
          invoiceDate: invoice.invoiceDate,
          totalAmount: Number(invoice.totalAmount),
          taxAmount: Number(invoice.taxAmount),
          shippingAmount: Number(invoice.shippingAmount),
          paymentStatus: invoice.paymentStatus,
          terms: invoice.terms,
          dueDate: invoice.dueDate,
          lines: invoice.lines,
        }),
      });
      setInvoice(current => current ? { ...current, ...saved } : saved);
      toast.success('Invoice saved');
    } catch (cause) {
      const message = cause && typeof cause === 'object' && 'data' in cause && typeof (cause as { data?: { error?: string } }).data?.error === 'string'
        ? (cause as { data: { error: string } }).data.error
        : cause instanceof Error ? cause.message : 'Could not save the invoice';
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const addPart = (line: Line) => setAddingLine(line);

  const linkPart = async (line: Line, inventoryItemId: number) => {
    if (!invoice) return;
    setBusy(true);
    try {
      await customFetch(`/api/vendor-documents/${invoice.id}/lines/${line.id}/inventory-link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inventoryItemId }),
      });
      await load();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not link that inventory part';
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const createReceipt = async () => {
    if (!invoice) return;
    setBusy(true);
    try {
      await customFetch(`/api/vendor-documents/${invoice.id}/receipt`, { method: 'POST' });
      toast.success('Draft inventory receipt created. Stock stays the same until it is marked received.');
      await load();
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

  const markReceived = async () => {
    if (!invoice) return;
    setBusy(true);
    try {
      await customFetch(`/api/vendor-documents/${invoice.id}/receipt/receive`, { method: 'POST' });
      toast.success('Inventory receipt marked received');
      await load();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not mark the receipt received';
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!invoice) return;
    setBusy(true);
    try {
      await customFetch(`/api/vendor-documents/${invoice.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true, confirmInventory: invoice.importedIntoInventory ? confirmInventory : false }),
      });
      toast.success('Invoice deleted');
      setLocation('/vendors/documents');
    } catch (cause) {
      const message = cause && typeof cause === 'object' && 'data' in cause && typeof (cause as { data?: { error?: string } }).data?.error === 'string'
        ? (cause as { data: { error: string } }).data.error
        : cause instanceof Error ? cause.message : 'Could not delete the invoice';
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
      setConfirmDelete(false);
    }
  };

  if (!invoice) return <div className="text-sm text-muted-foreground">{error || 'Loading invoice…'}</div>;

  return (
    <div className="space-y-4" data-testid="invoice-history-detail">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <Link href="/vendors/documents" className="text-sm text-primary underline">Back to invoice history</Link>
          <h1 className="text-3xl font-bold tracking-tight mt-1">{invoice.invoiceNumber || 'Uploaded invoice'}</h1>
        </div>
        <div className="flex gap-2">
          <Button disabled={busy} onClick={() => void save()}>Save changes</Button>
          <Button variant="destructive" disabled={busy} data-testid="invoice-delete" onClick={() => { setConfirmInventory(false); setConfirmDelete(true); }}>Delete</Button>
        </div>
      </div>
      {invoice.duplicate && <div className="rounded-md border border-amber-500 bg-amber-50 p-3 text-sm text-amber-950">This upload matches another invoice on vendor, invoice number, and amount. Delete the extra copy if it was uploaded twice.</div>}
      {invoice.inventoryWarning && <div className="rounded-md border border-amber-500 bg-amber-50 p-3 text-sm text-amber-950">{invoice.inventoryWarning}</div>}
      {error && <div className="rounded-md border border-red-500 bg-red-50 p-3 text-sm text-red-900">{error}</div>}
      <div className="grid gap-4 lg:grid-cols-2 min-h-[70vh]">
        <InvoiceFileView file={null} fileUrl={invoice.fileUrl} fileType={invoice.fileType} fileName={invoice.fileName} />
        <div className="space-y-3 overflow-auto rounded-lg border p-4">
          <label className="block text-sm">Vendor
            <select className="mt-1 w-full rounded border p-2" data-testid="history-vendor" value={invoice.vendorId ?? ''} onChange={event => setInvoice({ ...invoice, vendorId: event.target.value ? Number(event.target.value) : null })}>
              <option value="">Choose a vendor</option>
              {(invoice.vendors ?? []).map(vendor => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-sm">Invoice number<Input data-testid="history-invoice-number" value={invoice.invoiceNumber ?? ''} onChange={event => setInvoice({ ...invoice, invoiceNumber: event.target.value })} /></label>
            <label className="text-sm">Invoice date<Input type="date" value={String(invoice.invoiceDate ?? '').slice(0, 10)} onChange={event => setInvoice({ ...invoice, invoiceDate: event.target.value })} /></label>
            <label className="text-sm">Total<Input data-testid="history-amount" type="number" value={invoice.totalAmount ?? 0} onChange={event => setInvoice({ ...invoice, totalAmount: Number(event.target.value) })} /></label>
            <label className="text-sm">Tax<Input type="number" value={invoice.taxAmount ?? 0} onChange={event => setInvoice({ ...invoice, taxAmount: Number(event.target.value) })} /></label>
            <label className="text-sm">Shipping<Input type="number" value={invoice.shippingAmount ?? 0} onChange={event => setInvoice({ ...invoice, shippingAmount: Number(event.target.value) })} /></label>
            <label className="text-sm">Payment status
              <select className="mt-1 w-full rounded border p-2" value={invoice.paymentStatus} onChange={event => setInvoice({ ...invoice, paymentStatus: event.target.value })}>
                <option value="unpaid">Unpaid</option>
                <option value="partially_paid">Partially paid</option>
                <option value="paid">Paid</option>
              </select>
            </label>
            <label className="text-sm">Terms<Input data-testid="history-terms" value={invoice.terms ?? ''} onChange={event => setInvoice({ ...invoice, terms: event.target.value })} placeholder="Net 30" /></label>
            <label className="text-sm">Due date<Input data-testid="history-due-date" type="date" value={String(invoice.dueDate ?? '').slice(0, 10)} onChange={event => setInvoice({ ...invoice, dueDate: event.target.value })} /></label>
          </div>
          {invoice.overdue && <div className="rounded-md border border-red-500 bg-red-50 p-3 text-sm text-red-900" data-testid="invoice-overdue-flag">This bill is overdue.</div>}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-sm font-semibold">Line items</h2>
            <div className="flex gap-2">
              {!invoice.receipt && <Button type="button" variant="outline" size="sm" data-testid="invoice-create-receipt" disabled={busy} onClick={() => void createReceipt()}>Create inventory receipt</Button>}
              {invoice.receipt?.status === 'pending' && <Button type="button" size="sm" data-testid="invoice-receive-receipt" disabled={busy} onClick={() => void markReceived()}>Mark receipt received</Button>}
            </div>
          </div>
          {invoice.receipt && (
            <div className="rounded-md border p-3 text-sm" data-testid="invoice-receipt-status">
              Inventory receipt is {invoice.receipt.status}.
              {invoice.receipt.status === 'pending' ? ' Stock and unit cost stay the same until this receipt is marked received.' : invoice.receipt.stockApplied ? ' Stock was added from this receipt.' : ' Stock was already pulled from this invoice, so receiving did not add it again.'}
            </div>
          )}
          <div className="space-y-3">
            {invoice.lines.map(line => (
              <div key={line.id} className="space-y-2 rounded-md border p-3" data-testid={`history-line-${line.id}`}>
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-sm">Item<Input value={line.description} onChange={event => setInvoice({ ...invoice, lines: invoice.lines.map(row => row.id === line.id ? { ...row, description: event.target.value } : row) })} /></label>
                  <label className="text-sm">SKU<Input data-testid={`history-sku-${line.id}`} value={line.sku} onChange={event => setInvoice({ ...invoice, lines: invoice.lines.map(row => row.id === line.id ? { ...row, sku: event.target.value } : row) })} /></label>
                  <label className="text-sm">Qty<Input type="number" min={0} step="any" value={line.quantity} onChange={event => setInvoice({ ...invoice, lines: invoice.lines.map(row => row.id === line.id ? { ...row, quantity: Number(event.target.value) } : row) })} /></label>
                  <label className="text-sm">Unit cost<Input type="number" value={line.unitPrice} onChange={event => setInvoice({ ...invoice, lines: invoice.lines.map(row => row.id === line.id ? { ...row, unitPrice: Number(event.target.value) } : row) })} /></label>
                  <label className="text-sm">Total<Input type="number" value={line.totalPrice} onChange={event => setInvoice({ ...invoice, lines: invoice.lines.map(row => row.id === line.id ? { ...row, totalPrice: Number(event.target.value) } : row) })} /></label>
                  <label className="text-sm">Send to
                    <select className="mt-1 w-full rounded border p-2" data-testid={`history-destination-${line.id}`} value={line.destinationType} onChange={event => setInvoice({ ...invoice, lines: invoice.lines.map(row => row.id === line.id ? { ...row, destinationType: event.target.value, destinationId: event.target.value === 'inventory' ? row.destinationId : null, inventoryItemId: event.target.value === 'inventory' ? row.inventoryItemId : null, inventoryItemName: event.target.value === 'inventory' ? row.inventoryItemName : null, inventoryItemSku: event.target.value === 'inventory' ? row.inventoryItemSku : null } : row) })}>
                      {destinations.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                </div>
                {line.destinationType === 'inventory' ? (
                  <>
                    <label className="block text-sm">Inventory part
                      <div className="mt-1">
                        <InvoiceInventoryPicker
                          value={line.inventoryItemId}
                          selectedName={line.inventoryItemName}
                          selectedSku={line.inventoryItemSku}
                          suggestName={line.description}
                          suggestSku={line.sku}
                          disabled={busy}
                          testId={`history-inventory-${line.id}`}
                          placeholder="Search inventory by name or SKU"
                          onSelect={item => void linkPart(line, item.id)}
                          onCreateNew={() => addPart(line)}
                        />
                      </div>
                    </label>
                    {!line.inventoryItemId && <Button type="button" variant="outline" size="sm" data-testid={`history-add-part-${line.id}`} disabled={busy} onClick={() => addPart(line)}>Add as new inventory part</Button>}
                    {line.inventoryItemName && <p className="text-xs text-muted-foreground">Linked to {line.inventoryItemName}</p>}
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground" data-testid={`history-non-inventory-${line.id}`}>This line stays on the invoice for the total and tax. It does not add stock.</p>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this uploaded invoice?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the file and its line items.
              {invoice.importedIntoInventory ? ' Costs from this invoice were already pulled into inventory. Deleting it will reverse that stock if you confirm the inventory warning.' : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {invoice.importedIntoInventory && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" data-testid="invoice-delete-inventory" checked={confirmInventory} onChange={event => setConfirmInventory(event.target.checked)} />
              I understand inventory costs from this invoice will be reversed.
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction data-testid="invoice-delete-confirm" disabled={invoice.importedIntoInventory && !confirmInventory} onClick={() => void remove()}>Delete invoice</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {invoice && (
        <InvoiceInventoryCreateDialog
          open={addingLine != null}
          invoiceId={invoice.id}
          line={addingLine}
          onClose={() => setAddingLine(null)}
          onSaved={created => {
            toast.success(created.reused ? `Linked ${created.name}` : `Added ${created.name} as a new inventory part`);
            void load();
          }}
        />
      )}
    </div>
  );
}
