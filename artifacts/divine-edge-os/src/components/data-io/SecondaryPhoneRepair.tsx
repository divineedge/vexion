import { useState } from 'react';
import { customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';

type RepairPreview = {
  count: number;
  records: Array<{ id: number; name: string; phone: string; secondaryPhone: string }>;
};

export function SecondaryPhoneRepair({ onRepaired }: { onRepaired?: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<RepairPreview | null>(null);

  const loadPreview = async () => {
    setBusy(true);
    try {
      const data = await customFetch<RepairPreview>('/api/customers/secondary-phone-repair');
      setPreview(data);
      setOpen(true);
    } catch {
      toast.error('Could not preview secondary phone corrections');
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    setBusy(true);
    try {
      const data = await customFetch<{ cleared: number }>('/api/customers/secondary-phone-repair', { method: 'POST' });
      toast.success(data.cleared === 1 ? 'Cleared 1 copied secondary phone' : `Cleared ${data.cleared} copied secondary phones`);
      setOpen(false);
      onRepaired?.();
    } catch {
      toast.error('Could not correct secondary phone numbers');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button type="button" variant="outline" onClick={() => { void loadPreview(); }} disabled={busy} data-testid="button-secondary-phone-repair">
        Fix copied secondary phones
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent data-testid="secondary-phone-repair-dialog">
          <DialogHeader>
            <DialogTitle>Copied secondary phones</DialogTitle>
            <DialogDescription>
              Older customer imports copied the Phone column into Secondary Phone. This clears Secondary Phone only when it is the same number as Phone. A different secondary number stays.
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm" data-testid="secondary-phone-repair-count">
            {preview?.count ?? 0} customer{(preview?.count ?? 0) === 1 ? '' : 's'} match.
          </p>
          <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
            {(preview?.records ?? []).map((row) => (
              <li key={row.id}>{row.name}: {row.phone}</li>
            ))}
          </ul>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" onClick={() => { void apply(); }} disabled={busy || !preview?.count} data-testid="button-apply-secondary-phone-repair">
              Clear copied numbers
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
