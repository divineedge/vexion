import { useMemo, useState } from 'react';
import { Link } from 'wouter';
import { Copy, ExternalLink, Lock, Unlock } from 'lucide-react';
import { toast } from 'sonner';
import { customFetch } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { getGetTenantSettingsQueryKey } from '@workspace/api-client-react';
import { useAuth } from '@/contexts/AuthContext';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { absolutePortalLink } from '@/lib/portalLink';

function parseFullPortalAddress(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname || !trimmed.includes('://')) return null;
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path === '/') url.pathname = '/portal';
    else if (path !== '/portal' && !path.startsWith('/portal/')) return null;
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function CustomerPortalAddressCard({
  portalUrl,
  portalAddressIncluded,
}: {
  portalUrl: string;
  portalAddressIncluded: boolean;
}) {
  const { isOwner } = useAuth();
  const qc = useQueryClient();
  const displayed = absolutePortalLink(portalUrl);
  const [unlocked, setUnlocked] = useState(false);
  const [draft, setDraft] = useState(displayed);
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const canEdit = isOwner && portalAddressIncluded;
  const pendingUrl = useMemo(() => parseFullPortalAddress(draft), [draft]);

  const copy = () => {
    navigator.clipboard.writeText(displayed);
    toast.success('Portal link copied to clipboard');
  };

  const save = async () => {
    if (!pendingUrl) {
      toast.error('Enter a full portal URL, including https:// and the host.');
      return;
    }
    setSaving(true);
    try {
      await customFetch('/api/settings/portal-address', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ portalUrl: pendingUrl, unlocked: true, confirmed: true }),
      });
      await qc.invalidateQueries({ queryKey: getGetTenantSettingsQueryKey() });
      setUnlocked(false);
      setSaveOpen(false);
      toast.success('Portal address saved');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save the portal address');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card data-testid="card-customer-portal-address">
      <CardHeader>
        <CardTitle>Customer Portal</CardTitle>
        <CardDescription>
          Share this link with your customers so they can view invoices, jobs, and account details. It uses your business name, not an internal ID.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!portalAddressIncluded && (
          <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-testid="portal-address-upgrade">
            Changing the customer portal address is not included in this business's software plan. Upgrade the software plan to use this feature.
            {isOwner ? (
              <> <Link href="/software-billing" className="underline">Review software plans</Link></>
            ) : (
              <> Ask your business owner about changing the software plan.</>
            )}
          </div>
        )}
        {portalAddressIncluded && !isOwner && (
          <p className="mb-3 text-sm text-muted-foreground" data-testid="portal-address-owner-only">
            Only the business owner can change the portal address.
          </p>
        )}
        <div className="flex items-center gap-2">
          <div className="flex-1 relative">
            <Input
              readOnly={!unlocked}
              value={unlocked ? draft : displayed}
              onChange={event => setDraft(event.target.value)}
              placeholder="Portal link will appear once your business link is set up"
              className="pr-10 font-mono text-sm bg-muted"
              data-testid="input-portal-address"
            />
          </div>
          <Button variant="outline" size="sm" className="shrink-0" disabled={!displayed} onClick={copy}>
            <Copy className="w-4 h-4 mr-1.5" />
            Copy
          </Button>
          <Button variant="outline" size="sm" className="shrink-0" disabled={!displayed} onClick={() => window.open(displayed, '_blank')}>
            <ExternalLink className="w-4 h-4 mr-1.5" />
            Open
          </Button>
        </div>
        {canEdit && !unlocked && (
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            data-testid="button-unlock-portal-address"
            onClick={() => setUnlockOpen(true)}
          >
            <Lock className="w-4 h-4 mr-1.5" />
            Unlock to change
          </Button>
        )}
        {canEdit && unlocked && (
          <div className="mt-3 flex gap-2">
            <Button
              size="sm"
              data-testid="button-save-portal-address"
              disabled={!pendingUrl || saving}
              onClick={() => setSaveOpen(true)}
            >
              <Unlock className="w-4 h-4 mr-1.5" />
              Save address
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => { setUnlocked(false); setDraft(displayed); }}
            >
              Cancel
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground mt-2">
          Customers log in with the email and phone number you have on file for them.
        </p>

        <Dialog open={unlockOpen} onOpenChange={setUnlockOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Unlock the portal address?</DialogTitle>
              <DialogDescription>
                The field stays locked so it is not changed by accident. Unlock it only if you intend to edit the customer portal address.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setUnlockOpen(false)}>Keep locked</Button>
              <Button
                data-testid="button-confirm-unlock-portal-address"
                onClick={() => { setDraft(displayed); setUnlocked(true); setUnlockOpen(false); }}
              >
                Unlock
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Save this portal address?</DialogTitle>
              <DialogDescription>
                Customers will use {pendingUrl ?? 'this address'}. Confirm only if this full URL is correct.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setSaveOpen(false)}>Go back</Button>
              <Button data-testid="button-confirm-save-portal-address" disabled={saving} onClick={() => void save()}>
                Confirm save
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
