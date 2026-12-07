import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from 'sonner';
import { Archive, ExternalLink, Plus, Upload } from 'lucide-react';
import { format } from 'date-fns';
import { useAuth } from '@/contexts/AuthContext';
import { adsKey, adChoiceLabel, useAds, type TrackedAd, type TrackedAdDetail } from '@/lib/ads';

const money = (n: number) => `$${(n ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function openUpload(adId: number, uploadId: number, contentType: string) {
  const blob = await customFetch<Blob>(`/api/marketing/ads/${adId}/uploads/${uploadId}`, { responseType: 'blob' });
  const url = URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: contentType }));
  window.open(url, '_blank', 'noopener');
}

function AdForm({ onCreated }: { onCreated: (id: number) => void }) {
  const qc = useQueryClient();
  const [platform, setPlatform] = useState('google');
  const [name, setName] = useState('');
  const [externalId, setExternalId] = useState('');
  const [spend, setSpend] = useState('');
  const [notes, setNotes] = useState('');
  const [versionNote, setVersionNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const save = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Upload a PDF or JPG of the ad');
      const body = new FormData();
      body.set('platform', platform);
      body.set('name', name.trim());
      body.set('externalId', externalId.trim());
      body.set('spend', spend || '0');
      body.set('notes', notes);
      body.set('versionNote', versionNote);
      body.set('file', file);
      return customFetch<{ id: number }>('/api/marketing/ads', { method: 'POST', body });
    },
    onSuccess: (created) => {
      toast.success('Ad saved');
      qc.invalidateQueries({ queryKey: adsKey });
      setName(''); setExternalId(''); setSpend(''); setNotes(''); setVersionNote(''); setFile(null);
      onCreated(created.id);
    },
    onError: (error: Error) => toast.error(error.message || 'The ad was not saved'),
  });
  return (
    <Card data-testid="card-new-ad">
      <CardHeader>
        <CardTitle>New ad</CardTitle>
        <CardDescription>Google and Facebook ads are tracked here. They are not email or text campaigns.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Platform</label>
          <Select value={platform} onValueChange={setPlatform}>
            <SelectTrigger data-testid="select-ad-platform"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="google">Google</SelectItem>
              <SelectItem value="facebook">Facebook</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Name</label>
          <Input value={name} onChange={e => setName(e.target.value)} placeholder="Spring lawn" data-testid="input-ad-name" />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Platform ad id</label>
          <Input value={externalId} onChange={e => setExternalId(e.target.value)} placeholder="Optional id from Google or Facebook" data-testid="input-ad-external-id" />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Spend</label>
          <Input type="number" min={0} step="0.01" value={spend} onChange={e => setSpend(e.target.value)} placeholder="0.00" data-testid="input-ad-spend" />
        </div>
        <div className="space-y-1.5 md:col-span-2">
          <label className="text-sm font-medium">Ad file</label>
          <Input type="file" accept="application/pdf,image/jpeg,.pdf,.jpg,.jpeg" onChange={e => setFile(e.target.files?.[0] ?? null)} data-testid="input-ad-file" />
          <p className="text-xs text-muted-foreground">PDF or JPG, up to 10 MB. Later uploads stay in the history so you can compare versions.</p>
        </div>
        <div className="space-y-1.5 md:col-span-2">
          <label className="text-sm font-medium">What is this version?</label>
          <Input value={versionNote} onChange={e => setVersionNote(e.target.value)} placeholder="First creative" data-testid="input-ad-version-note" />
        </div>
        <div className="space-y-1.5 md:col-span-2">
          <label className="text-sm font-medium">Notes</label>
          <Textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2} />
        </div>
        <div>
          <Button className="gap-2" disabled={save.isPending || !name.trim() || !file} onClick={() => save.mutate()} data-testid="button-save-ad">
            <Plus className="w-4 h-4" /> Save ad
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function AdDetail({ adId, onClose }: { adId: number; onClose: () => void }) {
  const { canManageOffice } = useAuth();
  const qc = useQueryClient();
  const [versionNote, setVersionNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const detail = useQuery({
    queryKey: ['marketing-ad', adId],
    queryFn: () => customFetch<TrackedAdDetail>(`/api/marketing/ads/${adId}`),
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: adsKey });
    qc.invalidateQueries({ queryKey: ['marketing-ad', adId] });
  };
  const archive = useMutation({
    mutationFn: () => customFetch(`/api/marketing/ads/${adId}/archive`, { method: 'POST' }),
    onSuccess: () => { toast.success('Ad archived'); refresh(); },
    onError: () => toast.error('The ad was not archived'),
  });
  const restore = useMutation({
    mutationFn: () => customFetch(`/api/marketing/ads/${adId}/restore`, { method: 'POST' }),
    onSuccess: () => { toast.success('Ad restored to the customer source list'); refresh(); },
    onError: () => toast.error('The ad was not restored'),
  });
  const addVersion = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error('Choose a PDF or JPG');
      const body = new FormData();
      body.set('file', file);
      body.set('versionNote', versionNote);
      return customFetch(`/api/marketing/ads/${adId}/uploads`, { method: 'POST', body });
    },
    onSuccess: () => { toast.success('Version saved'); setFile(null); setVersionNote(''); refresh(); },
    onError: (error: Error) => toast.error(error.message || 'The file was not saved'),
  });
  const ad = detail.data;
  return (
    <Sheet open onOpenChange={open => { if (!open) onClose(); }}>
      <SheetContent className="w-full sm:max-w-xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{ad ? adChoiceLabel(ad) : 'Ad'}</SheetTitle>
          <SheetDescription>
            {ad?.externalId ? `Platform id ${ad.externalId}. ` : ''}
            Customers who choose this ad as their source are counted here.
          </SheetDescription>
        </SheetHeader>
        {ad && (
          <div className="space-y-4 py-4" data-testid="ad-detail">
            <div className="grid grid-cols-3 gap-2 text-sm">
              <div className="rounded-lg border p-3"><p className="text-muted-foreground">Customers</p><p className="text-xl font-semibold">{ad.customerCount}</p></div>
              <div className="rounded-lg border p-3"><p className="text-muted-foreground">Paid revenue</p><p className="text-xl font-semibold">{money(ad.totalRevenue)}</p></div>
              <div className="rounded-lg border p-3"><p className="text-muted-foreground">Spend</p><p className="text-xl font-semibold">{money(ad.spend)}</p></div>
            </div>
            {ad.notes && <p className="text-sm text-muted-foreground">{ad.notes}</p>}
            <div>
              <h3 className="font-medium mb-2">Versions</h3>
              <Table>
                <TableHeader><TableRow><TableHead>Uploaded</TableHead><TableHead>File</TableHead><TableHead></TableHead></TableRow></TableHeader>
                <TableBody>
                  {ad.uploads.map(fileRow => (
                    <TableRow key={fileRow.id} data-testid={`ad-upload-${fileRow.id}`}>
                      <TableCell className="whitespace-nowrap">{format(new Date(fileRow.createdAt), 'MMM d, yyyy h:mm a')}</TableCell>
                      <TableCell>
                        <p>{fileRow.fileName}</p>
                        {fileRow.note && <p className="text-xs text-muted-foreground">{fileRow.note}</p>}
                      </TableCell>
                      <TableCell>
                        <Button size="sm" variant="outline" className="gap-1.5" data-testid={`button-open-upload-${fileRow.id}`}
                          onClick={() => openUpload(ad.id, fileRow.id, fileRow.contentType).catch(() => toast.error('The file could not be opened'))}>
                          <ExternalLink className="w-3.5 h-3.5" /> Open
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                  {ad.uploads.length === 0 && <TableRow><TableCell colSpan={3} className="text-muted-foreground">No files yet.</TableCell></TableRow>}
                </TableBody>
              </Table>
            </div>
            {canManageOffice && ad.status === 'active' && (
              <div className="space-y-2 rounded-lg border p-3">
                <p className="text-sm font-medium">Add a version</p>
                <Input type="file" accept="application/pdf,image/jpeg,.pdf,.jpg,.jpeg" onChange={e => setFile(e.target.files?.[0] ?? null)} data-testid="input-ad-new-version" />
                <Input value={versionNote} onChange={e => setVersionNote(e.target.value)} placeholder="What changed in this version?" data-testid="input-ad-new-version-note" />
                <Button size="sm" className="gap-1.5" disabled={!file || addVersion.isPending} onClick={() => addVersion.mutate()} data-testid="button-upload-ad-version">
                  <Upload className="w-3.5 h-3.5" /> Save version
                </Button>
              </div>
            )}
            {canManageOffice && (
              ad.status === 'active'
                ? <Button variant="outline" className="gap-1.5" disabled={archive.isPending} onClick={() => archive.mutate()} data-testid="button-archive-ad"><Archive className="w-4 h-4" /> Archive</Button>
                : <Button variant="outline" disabled={restore.isPending} onClick={() => restore.mutate()} data-testid="button-restore-ad">Restore to source choices</Button>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function AdRow({ ad, onOpen }: { ad: TrackedAd; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="w-full text-left rounded-lg border p-3 hover:bg-muted/40" data-testid={`button-open-ad-${ad.id}`}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="font-medium">{adChoiceLabel(ad)}</p>
          <p className="text-xs text-muted-foreground">{ad.externalId ? `Id ${ad.externalId} · ` : ''}{ad.uploadCount} file{ad.uploadCount === 1 ? '' : 's'}</p>
        </div>
        <div className="text-right text-sm">
          <p>{ad.customerCount} customers</p>
          <p className="text-muted-foreground">{money(ad.totalRevenue)} revenue</p>
        </div>
      </div>
    </button>
  );
}

export default function AdsPanel() {
  const { canManageOffice } = useAuth();
  const { data: ads = [], isLoading } = useAds();
  const [openId, setOpenId] = useState<number | null>(null);
  const active = ads.filter(ad => ad.status === 'active');
  const archived = ads.filter(ad => ad.status !== 'active');
  return (
    <div className="space-y-6" data-testid="ads-section">
      <div>
        <h2 className="text-xl font-semibold">Ads</h2>
        <p className="text-sm text-muted-foreground">Each Google or Facebook ad is its own record. Email and text campaigns stay on the other tabs. Active ads appear on the customer source field.</p>
      </div>
      {canManageOffice && <AdForm onCreated={setOpenId} />}
      <div className="space-y-2" data-testid="list-active-ads">
        <div className="flex items-center gap-2"><h3 className="font-medium">Active</h3><Badge variant="secondary">{active.length}</Badge></div>
        {isLoading && <p className="text-sm text-muted-foreground">Loading ads…</p>}
        {!isLoading && active.length === 0 && <p className="text-sm text-muted-foreground">No active ads yet.</p>}
        {active.map(ad => <AdRow key={ad.id} ad={ad} onOpen={() => setOpenId(ad.id)} />)}
      </div>
      <div className="space-y-2" data-testid="list-ad-history">
        <div className="flex items-center gap-2"><h3 className="font-medium">Ad history</h3><Badge variant="outline">{archived.length}</Badge></div>
        <p className="text-xs text-muted-foreground">Archived ads stay here with their uploads. They are not offered when adding a customer.</p>
        {archived.length === 0 && <p className="text-sm text-muted-foreground">No archived ads.</p>}
        {archived.map(ad => <AdRow key={ad.id} ad={ad} onOpen={() => setOpenId(ad.id)} />)}
      </div>
      {openId != null && <AdDetail adId={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}
