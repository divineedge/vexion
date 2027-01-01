import React, { useEffect, useState } from 'react';
import { directionsUrl } from '@/lib/directions';
import {
  useListProperties, getListPropertiesQueryKey,
  useCreateProperty,
  useListCustomers, getListCustomersQueryKey,
  useListTags, getListTagsQueryKey,
} from '@workspace/api-client-react';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Separator } from '@/components/ui/separator';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Search, Plus, Navigation, GitMerge, Archive, ArchiveRestore } from 'lucide-react';
import PropertyTransferDialog from '@/components/property/PropertyTransferDialog';
import { customFetch } from '@workspace/api-client-react';
import PropertyThumbnail from '@/components/media/PropertyThumbnail';
import { useLocation } from 'wouter';
import { useDebounce } from '@/hooks/use-debounce';
import { Badge } from '@/components/ui/badge';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { ImportExportControls } from '@/components/data-io/ImportExportControls';
import { AddressAutocomplete } from '@/components/shared/AddressAutocomplete';
import { attachSettingsTags } from '@/lib/customerTags';

type NewPropertyForm = {
  customerId: string;
  nickname: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  type: string;
  notes: string;
  size: string;
  sizeUnit: string;
  lat: number | null;
  lng: number | null;
};

const EMPTY_FORM: NewPropertyForm = {
  customerId: '', nickname: '', address: '', city: '', state: '', zip: '', type: '', notes: '', size: '', sizeUnit: 'sqft', lat: null, lng: null,
};

type AddressMatch = { id: number; address: string; customerName: string | null; customerId: number; nickname?: string | null; isArchived?: boolean; archivedAt?: string | null; hasMeasurements?: boolean };

export default function PropertiesPage() {
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 300);
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const { canManageOffice } = useAuth();

  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState<NewPropertyForm>(EMPTY_FORM);
  const [typeFilter, setTypeFilter] = useState('all');
  const [geofenceFilter, setGeofenceFilter] = useState(false);
  const [sizeSortDir, setSizeSortDir] = useState<'none' | 'asc' | 'desc'>('none');
  const [archiveView, setArchiveView] = useState<'active' | 'archived'>('active');
  const [transferOpen, setTransferOpen] = useState(false);
  const [addressMatches, setAddressMatches] = useState<AddressMatch[]>([]);
  const [confirmMatch, setConfirmMatch] = useState<AddressMatch | null>(null);
  const [propertyToArchive, setPropertyToArchive] = useState<{ id: number; address: string; archived: boolean } | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);

  const listParams = { q: debouncedSearch || undefined, includeArchived: archiveView === 'archived' ? true : undefined };
  const { data, isLoading } = useListProperties(
    listParams,
    { query: { queryKey: getListPropertiesQueryKey(listParams) } }
  );

  const customerParams = { limit: 100, recordKind: 'all' as const };
  const { data: customers, isLoading: customersLoading, isError: customersError } = useListCustomers(customerParams, {
    query: { enabled: addOpen, queryKey: getListCustomersQueryKey(customerParams) },
  });

  const createProperty = useCreateProperty();
  const { data: bizTags = [] } = useListTags({ query: { queryKey: getListTagsQueryKey() } });

  useEffect(() => {
    if (!addOpen || form.address.trim().length < 4) {
      setAddressMatches([]);
      return;
    }
    let cancelled = false;
    const params = new URLSearchParams({
      match: 'exact',
      address: form.address.trim(),
      city: form.city,
      state: form.state,
      zip: form.zip,
    });
    customFetch<typeof addressMatches>(`/api/properties/check?${params.toString()}`)
      .then(rows => { if (!cancelled) setAddressMatches(rows); })
      .catch(() => { if (!cancelled) setAddressMatches([]); });
    return () => { cancelled = true; };
  }, [addOpen, form.address, form.city, form.state, form.zip]);

  const confirmExisting = (match: AddressMatch) => {
    if (Number(form.customerId) === match.customerId && !(match.isArchived || match.archivedAt)) {
      toast.error('That customer already owns this property');
      return;
    }
    setConfirmMatch(match);
  };

  const applyExisting = async () => {
    if (!confirmMatch || !form.customerId) return;
    try {
      if (Number(form.customerId) === confirmMatch.customerId) {
        await customFetch(`/api/properties/${confirmMatch.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ isArchived: false }),
        });
        toast.success('Archived property restored with its history');
      } else {
        await customFetch(`/api/properties/${confirmMatch.id}/transfer`, {
          method: 'POST',
          body: JSON.stringify({ newCustomerId: Number(form.customerId) }),
        });
        toast.success((confirmMatch.isArchived || confirmMatch.archivedAt) ? 'Archived property restored with its history' : 'Property transferred');
      }
      qc.invalidateQueries({ queryKey: getListPropertiesQueryKey() });
      setConfirmMatch(null);
      setAddOpen(false);
      setForm(EMPTY_FORM);
      setLocation(`/properties/${confirmMatch.id}`);
    } catch (error) {
      toast.error((error as { data?: { error?: string } }).data?.error || 'Could not use the existing property');
    }
  };

  const handleCreate = () => {
    if (!form.address || !form.customerId) {
      toast.error('Customer and address are required');
      return;
    }
    const ownActive = addressMatches.find(match => match.customerId === Number(form.customerId) && !(match.isArchived || match.archivedAt));
    if (ownActive) {
      toast.error('That customer already owns this property');
      return;
    }
    const existing = addressMatches[0];
    if (existing) {
      confirmExisting(existing);
      return;
    }
    createProperty.mutate({
      data: {
        customerId: parseInt(form.customerId, 10),
        nickname: form.nickname.trim() || undefined,
        address: form.address,
        city: form.city || undefined,
        state: form.state || undefined,
        zip: form.zip || undefined,
        type: form.type || undefined,
        notes: form.notes || undefined,
        size: form.size ? parseFloat(form.size) : undefined,
        sizeUnit: form.size ? (form.sizeUnit as 'sqft' | 'acres') : undefined,
        lat: form.lat ?? undefined,
        lng: form.lng ?? undefined,
      } as Parameters<typeof createProperty.mutate>[0]['data'],
    }, {
        onSuccess: (prop) => {
        const geocodeStatus = (prop as unknown as { geocodeStatus?: string }).geocodeStatus;
        const reused = (prop as unknown as { reused?: string }).reused;
        if (reused === 'restored') {
          toast.success('Archived property restored with its history');
        } else if (reused === 'existing') {
          toast.success('This customer already has that property');
        } else if (geocodeStatus === 'failed') {
          toast.warning('Property saved, but the address could not be found on the map. Open the Satellite Map tab to place the pin manually.');
        } else {
          toast.success('Property added');
        }
        qc.invalidateQueries({ queryKey: getListPropertiesQueryKey() });
        setAddOpen(false);
        setForm(EMPTY_FORM);
        setLocation(`/properties/${prop.id}`);
      },
      onError: (error) => {
        const conflict = error as { status?: number; data?: { code?: string; property?: AddressMatch } };
        if (conflict.status === 409 && conflict.data?.code === 'property_exists' && conflict.data.property) {
          setConfirmMatch(conflict.data.property);
          return;
        }
        toast.error('Failed to add property');
      },
    });
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Properties</h1>
          <p className="text-muted-foreground mt-1">Manage job sites and geofences.</p>
        </div>
        <div className="flex items-center gap-2">
          <ImportExportControls
            entity="properties"
            entityLabel="Properties"
            exportQuery={{ q: debouncedSearch || undefined }}
            onImportComplete={() => qc.invalidateQueries({ queryKey: getListPropertiesQueryKey() })}
          />
          {canManageOffice && (
            <>
              <Button variant="outline" onClick={() => setTransferOpen(true)} className="gap-2" title="Move an existing or archived property to another customer">
                <GitMerge className="w-4 h-4" /> Transfer Property
              </Button>
              <Button onClick={() => setAddOpen(true)} className="gap-2" title="Add a new service property">
                <Plus className="w-4 h-4" /> Add Property
              </Button>
            </>
          )}
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="p-4 border-b flex items-center gap-4 flex-wrap">
            <div className="relative flex-1 max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Search by address, customer, or call and dispatch notes..."
                title="Search by property address, customer name, or call and dispatch notes"
                className="pl-9"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Select value={typeFilter} onValueChange={setTypeFilter}>
              <SelectTrigger className="w-40 h-9" title="Filter by property type">
                <SelectValue placeholder="All types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="residential">Residential</SelectItem>
                <SelectItem value="commercial">Commercial</SelectItem>
              </SelectContent>
            </Select>
            <Select value={archiveView} onValueChange={value => setArchiveView(value as 'active' | 'archived')}>
              <SelectTrigger className="w-44 h-9" title="Show active properties or properties archived after a sale or move">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Active properties</SelectItem>
                <SelectItem value="archived">Archived properties</SelectItem>
              </SelectContent>
            </Select>
            <button
              onClick={() => setGeofenceFilter(v => !v)}
              title={geofenceFilter ? 'Showing only properties with a geofence — click to clear' : 'Filter to properties that have a geofence set'}
              className={`flex items-center gap-1.5 text-sm h-9 px-3 rounded-md border transition-colors ${geofenceFilter ? 'bg-emerald-50 border-emerald-300 text-emerald-700' : 'border-input text-muted-foreground hover:text-foreground'}`}
            >
              <Navigation className="w-3.5 h-3.5" />
              {geofenceFilter ? 'Geofence: On' : 'Has Geofence'}
            </button>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Address</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Tags</TableHead>
                <TableHead className="cursor-pointer select-none hover:text-foreground" onClick={() => { if (sizeSortDir === 'none') setSizeSortDir('desc'); else setSizeSortDir(d => d === 'asc' ? 'desc' : 'asc'); }}>
                  Size {sizeSortDir !== 'none' ? (sizeSortDir === 'asc' ? '↑' : '↓') : ''}
                </TableHead>
                <TableHead>Geofence</TableHead>
                {canManageOffice && <TableHead className="w-28"> </TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={canManageOffice ? 7 : 6} className="text-center py-8 text-muted-foreground">Loading properties...</TableCell>
                </TableRow>
              ) : (data ?? []).filter(p => archiveView === 'archived' ? !!((p as any).isArchived || (p as any).archivedAt) : !((p as any).isArchived || (p as any).archivedAt)).filter(p => typeFilter === 'all' || p.type === typeFilter).filter(p => !geofenceFilter || !!(p as any).geofenceLat).length === 0 ? (
                <TableRow>
                  <TableCell colSpan={canManageOffice ? 7 : 6} className="text-center py-8 text-muted-foreground">No properties found.</TableCell>
                </TableRow>
              ) : (
                (data ?? []).filter(p => archiveView === 'archived' ? !!((p as any).isArchived || (p as any).archivedAt) : !((p as any).isArchived || (p as any).archivedAt)).filter(p => typeFilter === 'all' || p.type === typeFilter).filter(p => !geofenceFilter || !!(p as any).geofenceLat).sort((a, b) => {
                  if (sizeSortDir === 'none') return 0;
                  const aS = (a as any).size ?? (a as any).serviceableAreaSqft ?? 0;
                  const bS = (b as any).size ?? (b as any).serviceableAreaSqft ?? 0;
                  return sizeSortDir === 'asc' ? aS - bS : bS - aS;
                }).map((property) => (
                  <TableRow
                    key={property.id}
                    className="cursor-pointer hover:bg-muted/50"
                    onClick={() => setLocation(`/properties/${property.id}`)}
                  >
                    <TableCell>
                      <div className="flex items-start gap-2">
                        <PropertyThumbnail profilePhotoUrl={(property as any).profilePhotoUrl} />
                        <div>
                          {property.nickname ? <div className="text-xs font-medium text-muted-foreground">{property.nickname}</div> : null}
                          <a
                            href={directionsUrl({ lat: (property as any).lat, lng: (property as any).lng, address: property.address, city: property.city, state: property.state }) ?? undefined}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Open in Google Maps"
                            className="font-medium hover:underline text-primary"
                            onClick={e => e.stopPropagation()}
                          >{property.address}</a>
                          <div className="text-xs text-muted-foreground" title={`${property.city}, ${property.state} ${property.zip}`}>{property.city}, {property.state} {property.zip}</div>
                          {((property as any).isArchived || (property as any).archivedAt) && <Badge variant="outline" className="mt-1">Archived</Badge>}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <span className="text-primary hover:underline" title={`View ${property.customerName}`} onClick={(e) => { e.stopPropagation(); setLocation(`/customers/${property.customerId}`); }}>
                        {property.customerName}
                      </span>
                    </TableCell>
                    <TableCell>
                      {property.type ? <Badge variant="secondary" className="capitalize" title={`Property type: ${property.type}`}>{property.type}</Badge> : '-'}
                    </TableCell>
                    <TableCell>
                      {(() => {
                        const rowTags = attachSettingsTags((property as { tags?: string[] }).tags ?? [], (bizTags as Array<{ name: string }>).map(tag => tag.name));
                        if (rowTags.length === 0) return <span className="text-muted-foreground">-</span>;
                        return (
                          <div className="flex flex-wrap gap-1" data-testid={`text-property-tags-${property.id}`}>
                            {rowTags.map(tag => (
                              <Badge key={tag} variant="outline" className="text-[10px] px-1.5 py-0 bg-violet-50 text-violet-700 border-violet-200" title={`Tag: ${tag}`}>{tag}</Badge>
                            ))}
                          </div>
                        );
                      })()}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {(property as any).size
                        ? <span title={`Property size: ${Number((property as any).size).toLocaleString()} ${(property as any).sizeUnit ?? 'sqft'}`}>{Number((property as any).size).toLocaleString()} {(property as any).sizeUnit ?? 'sqft'}</span>
                        : (property as any).serviceableAreaSqft
                        ? <span title={`Estimated serviceable area: ~${Number((property as any).serviceableAreaSqft).toLocaleString()} sqft`}>~{Number((property as any).serviceableAreaSqft).toLocaleString()} sqft</span>
                        : '—'}
                    </TableCell>
                    <TableCell>
                      {property.geofenceLat ? (
                        <div className="flex items-center gap-1 text-sm text-emerald-600 font-medium" title={`Geofence active — radius: ${property.geofenceRadius}m`}>
                          <Navigation className="w-3 h-3" /> Set ({property.geofenceRadius}m)
                        </div>
                      ) : (
                        <span className="text-sm text-muted-foreground" title="No geofence configured for this property">Not set</span>
                      )}
                    </TableCell>
                    {canManageOffice && (
                      <TableCell onClick={e => e.stopPropagation()}>
                        <Button
                          variant="outline"
                          size="sm"
                          className="gap-1"
                          data-testid={`button-archive-property-${property.id}`}
                          title={((property as any).isArchived || (property as any).archivedAt) ? 'Restore this property' : 'Archive this property and keep its measurements and history'}
                          onClick={() => setPropertyToArchive({
                            id: property.id,
                            address: property.address,
                            archived: !!((property as any).isArchived || (property as any).archivedAt),
                          })}
                        >
                          {((property as any).isArchived || (property as any).archivedAt) ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                          {((property as any).isArchived || (property as any).archivedAt) ? 'Restore' : 'Archive'}
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Add Property Sheet */}
      <Sheet open={addOpen} onOpenChange={open => { if (!open) { setAddOpen(false); setForm(EMPTY_FORM); } }}>
        <SheetContent className="w-full sm:max-w-md overflow-y-auto">
          <SheetHeader className="pb-4">
            <SheetTitle>Add Property</SheetTitle>
            <SheetDescription>Create a new property / job site for an existing customer.</SheetDescription>
          </SheetHeader>
          <div className="space-y-4 pb-6">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Customer <span className="text-destructive">*</span></label>
              <Select value={form.customerId} onValueChange={v => setForm(f => ({ ...f, customerId: v }))}>
                <SelectTrigger title="Customer who owns or is billed for this property"><SelectValue placeholder="Select customer..." /></SelectTrigger>
                <SelectContent>
                  {customersLoading ? <SelectItem value="__loading" disabled>Loading customers…</SelectItem> : customersError ? <SelectItem value="__error" disabled>Could not load customers</SelectItem> : (customers?.items ?? []).length === 0 ? <SelectItem value="__empty" disabled>No customers found</SelectItem> : (customers?.items ?? []).map(c => (
                    <SelectItem key={c.id} value={String(c.id)}>{(c as { recordKind?: string }).recordKind === 'lead' ? `${c.name} (Lead)` : c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Nickname</label>
              <Input data-testid="input-property-nickname" title="Optional short name" placeholder="Optional name, such as North pasture" maxLength={80} value={form.nickname} onChange={e => setForm(f => ({ ...f, nickname: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Street Address <span className="text-destructive">*</span></label>
              <AddressAutocomplete title="Property street address" placeholder="123 Main St" value={form.address} onChange={address => setForm(f => ({ ...f, address, lat: null, lng: null }))} onSelect={item => setForm(f => ({ ...f, address: item.address, city: item.city ?? '', state: item.state ?? '', zip: item.zip ?? '', lat: item.lat, lng: item.lng }))} />
              {form.lat !== null && form.lng !== null && <p className="text-xs text-muted-foreground mt-1">Location selected: {form.lat.toFixed(5)}, {form.lng.toFixed(5)}</p>}
              {addressMatches.length > 0 && (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm" data-testid="alert-duplicate-property">
                  <p className="font-medium">This address already exists</p>
                  <p className="mt-1 text-muted-foreground">An archived address can be brought back with its measurements and service history. An active property can be transferred after you confirm. Nothing moves until you confirm.</p>
                  {addressMatches.slice(0, 3).map(match => (
                    <p key={match.id} className="mt-1">{match.nickname ? `${match.nickname} · ` : ''}{match.address}{match.customerName ? ` · ${match.customerName}` : ''}{(match.isArchived || match.archivedAt) ? ' · archived' : ''}</p>
                  ))}
                  {canManageOffice && form.customerId && (
                    <Button
                      type="button"
                      size="sm"
                      className="mt-2"
                      data-testid="button-confirm-property-transfer"
                      onClick={() => confirmExisting(addressMatches.find(row => row.isArchived || row.archivedAt) ?? addressMatches[0])}
                    >
                      Review existing property
                    </Button>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1.5 col-span-1">
                <label className="text-sm font-medium">City</label>
                <Input title="City" placeholder="Miami" value={form.city} onChange={e => setForm(f => ({ ...f, city: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">State</label>
                <Input title="2-letter state code" placeholder="FL" value={form.state} onChange={e => setForm(f => ({ ...f, state: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">ZIP</label>
                <Input title="ZIP/postal code" placeholder="33101" value={form.zip} onChange={e => setForm(f => ({ ...f, zip: e.target.value }))} />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Property Type</label>
              <Select value={form.type} onValueChange={v => setForm(f => ({ ...f, type: v }))}>
                <SelectTrigger title="Property type (residential, commercial, etc.)"><SelectValue placeholder="Select type..." /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="residential">Residential</SelectItem>
                  <SelectItem value="commercial">Commercial</SelectItem>
                  <SelectItem value="hoa">HOA</SelectItem>
                  <SelectItem value="industrial">Industrial</SelectItem>
                  <SelectItem value="municipal">Municipal</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Property Size</label>
              <div className="flex gap-2">
                <Input
                  type="number"
                  placeholder="e.g. 5000"
                  value={form.size}
                  onChange={e => setForm(f => ({ ...f, size: e.target.value }))}
                  className="flex-1"
                  title="Property size (e.g. total lot area)"
                />
                <Select value={form.sizeUnit} onValueChange={v => setForm(f => ({ ...f, sizeUnit: v }))}>
                  <SelectTrigger className="w-24" title="Unit of measurement for the property size"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="sqft">sqft</SelectItem>
                    <SelectItem value="acres">acres</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Notes</label>
              <Input title="Internal notes about this property (e.g. access codes, gate info)" placeholder="Access codes, gate info..." value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} />
            </div>

            <Separator />
            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => { setAddOpen(false); setForm(EMPTY_FORM); }}>Cancel</Button>
              <Button onClick={handleCreate} disabled={createProperty.isPending}>
                {createProperty.isPending ? 'Saving...' : addressMatches.length > 0 ? 'Use existing property' : 'Add Property'}
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
      <Dialog open={!!confirmMatch} onOpenChange={open => { if (!open) setConfirmMatch(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{(confirmMatch?.isArchived || confirmMatch?.archivedAt) ? 'Bring this property back' : 'Transfer this property'}</DialogTitle>
            <DialogDescription>
              {(confirmMatch?.isArchived || confirmMatch?.archivedAt)
                ? 'The archived record comes back with its satellite measurements, notes, and service history. A new blank property is not created.'
                : 'The existing property moves to this customer, including its satellite measurements. Invoices stay with the previous customer. Nothing moves until you confirm.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmMatch(null)}>Cancel</Button>
            <Button data-testid="button-confirm-property-transfer" onClick={() => void applyExisting()}>
              {(confirmMatch?.isArchived || confirmMatch?.archivedAt) ? 'Restore property' : 'Confirm transfer'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!propertyToArchive} onOpenChange={open => { if (!open) setPropertyToArchive(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{propertyToArchive?.archived ? 'Restore property?' : 'Archive property?'}</DialogTitle>
            <DialogDescription>
              {propertyToArchive?.archived
                ? `Restore ${propertyToArchive.address}? It returns to active property lists with its measurements and history.`
                : `Archive ${propertyToArchive?.address}? Measurements, notes, and service history stay on the record. It leaves active property lists until someone restores it.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={archiveBusy} onClick={() => setPropertyToArchive(null)}>Cancel</Button>
            <Button
              data-testid="button-confirm-archive-property"
              disabled={archiveBusy}
              onClick={() => void (async () => {
                if (!propertyToArchive) return;
                setArchiveBusy(true);
                try {
                  await customFetch(`/api/properties/${propertyToArchive.id}`, {
                    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ isArchived: !propertyToArchive.archived }),
                  });
                  toast.success(propertyToArchive.archived ? 'Property restored' : 'Property archived');
                  setPropertyToArchive(null);
                  qc.invalidateQueries({ queryKey: getListPropertiesQueryKey() });
                } catch (error) {
                  toast.error(error instanceof Error ? error.message : 'Unable to update property archive status');
                } finally {
                  setArchiveBusy(false);
                }
              })()}
            >
              {archiveBusy ? 'Saving…' : propertyToArchive?.archived ? 'Restore property' : 'Archive property'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <PropertyTransferDialog
        open={transferOpen}
        onOpenChange={setTransferOpen}
        onTransferred={() => qc.invalidateQueries({ queryKey: getListPropertiesQueryKey() })}
      />
    </div>
  );
}
