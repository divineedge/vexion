import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useRoute } from 'wouter';
import { customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InvoiceFileView } from '@/components/vendors/InvoiceFileView';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { toast } from 'sonner';

type HistoryRow = {
  id: string;
  uploadedAt: string;
  vendorName: string | null;
  invoiceNumber: string | null;
  totalAmount?: number;
  paymentStatus: string;
  importedIntoInventory: boolean;
  duplicate: boolean;
  duplicateOf: string[];
  vendorConfirmed: boolean;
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
};

type InvoiceDetail = HistoryRow & {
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

  const load = () => customFetch<{ records: HistoryRow[] }>('/api/vendor-documents')
    .then(data => setRows(data.records ?? []))
    .catch(cause => setError(cause instanceof Error ? cause.message : 'Could not load uploaded invoices.'));

  useEffect(() => { void load(); }, []);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(row =>
      (row.vendorName ?? '').toLowerCase().includes(q)
      || (row.invoiceNumber ?? '').toLowerCase().includes(q)
      || row.paymentStatus.toLowerCase().includes(q),
    );
  }, [rows, search]);

  return (
    <div className="space-y-4" data-testid="invoice-history">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Invoice history</h1>
          <p className="text-muted-foreground mt-1">Every uploaded vendor invoice. Open one to see the file and line items, or clean up a flagged duplicate.</p>
        </div>
        <Link href="/vendors/documents/process"><Button variant="outline">Upload an invoice</Button></Link>
      </div>
      <Input data-testid="invoice-history-search" placeholder="Search vendor or invoice number" value={search} onChange={event => setSearch(event.target.value)} className="max-w-sm" />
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
                <td className="p-2">{row.importedIntoInventory ? 'Yes' : 'No'}</td>
                <td className="p-2">{row.duplicate ? 'Flagged duplicate' : '—'}</td>
              </tr>
            ))}
            {!visible.length && <tr><td className="p-4 text-muted-foreground" colSpan={7}>No uploaded invoices yet.</td></tr>}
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

  const load = () => customFetch<InvoiceDetail>(`/api/vendor-documents/${invoiceId}`)
    .then(data => setInvoice({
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
      })),
    }))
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
          </div>
          <h2 className="text-sm font-semibold">Line items</h2>
          <table className="w-full text-sm">
            <thead><tr className="text-left"><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead>
            <tbody>
              {invoice.lines.map(line => (
                <tr key={line.id}>
                  <td className="py-1 pr-2"><Input value={line.description} onChange={event => setInvoice({ ...invoice, lines: invoice.lines.map(row => row.id === line.id ? { ...row, description: event.target.value } : row) })} /></td>
                  <td><Input type="number" value={line.quantity} onChange={event => setInvoice({ ...invoice, lines: invoice.lines.map(row => row.id === line.id ? { ...row, quantity: Number(event.target.value) } : row) })} /></td>
                  <td><Input type="number" value={line.unitPrice} onChange={event => setInvoice({ ...invoice, lines: invoice.lines.map(row => row.id === line.id ? { ...row, unitPrice: Number(event.target.value) } : row) })} /></td>
                  <td><Input type="number" value={line.totalPrice} onChange={event => setInvoice({ ...invoice, lines: invoice.lines.map(row => row.id === line.id ? { ...row, totalPrice: Number(event.target.value) } : row) })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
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
    </div>
  );
}
