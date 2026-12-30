import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';

type Receipt = {
  id: string;
  invoiceId: string;
  invoiceNumber: string | null;
  vendorName: string | null;
  status: 'pending' | 'received';
  stockApplied: boolean;
  lines: { id: string; item: string; sku: string; quantity: number; inventoryItemId: number; unitCost?: number }[];
};

export function InventoryReceiptsPanel() {
  const [rows, setRows] = useState<Receipt[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => customFetch<{ records: Receipt[] }>('/api/inventory-receipts')
    .then(data => setRows(data.records ?? []))
    .catch(cause => setError(cause instanceof Error ? cause.message : 'Could not load inventory receipts.'));

  useEffect(() => { void load(); }, []);

  const receive = async (invoiceId: string) => {
    setBusy(invoiceId);
    try {
      await customFetch(`/api/vendor-documents/${invoiceId}/receipt/receive`, { method: 'POST' });
      toast.success('Inventory receipt marked received');
      await load();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not mark the receipt received';
      setError(message);
      toast.error(message);
    } finally {
      setBusy(null);
    }
  };

  if (!rows.length && !error) return null;

  return (
    <div className="space-y-3 rounded-lg border p-4" data-testid="inventory-receipts-panel">
      <div>
        <h2 className="text-lg font-semibold">Inventory receipts from vendor invoices</h2>
        <p className="text-sm text-muted-foreground">Pending receipts do not change stock. Mark a receipt received after the parts arrive.</p>
      </div>
      {error && <div className="rounded-md border border-red-500 bg-red-50 p-3 text-sm text-red-900">{error}</div>}
      {rows.map(receipt => (
        <div key={receipt.id} className="space-y-2 rounded-md border p-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <p className="font-medium">{receipt.vendorName || 'Vendor invoice'} {receipt.invoiceNumber || ''}</p>
              <p className="text-sm text-muted-foreground">Status: {receipt.status}</p>
            </div>
            <div className="flex gap-2">
              <Link href={`/vendors/documents/${receipt.invoiceId}`} className="text-sm text-primary underline">Open invoice</Link>
              {receipt.status === 'pending' && (
                <Button size="sm" data-testid={`inventory-receive-${receipt.invoiceId}`} disabled={busy === receipt.invoiceId} onClick={() => void receive(receipt.invoiceId)}>
                  Mark received
                </Button>
              )}
            </div>
          </div>
          <ul className="text-sm">
            {receipt.lines.map(line => (
              <li key={line.id}>{line.item}{line.sku ? ` · ${line.sku}` : ''} · qty {line.quantity} · part #{line.inventoryItemId}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
