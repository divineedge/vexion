import React, { useState, lazy, Suspense } from 'react';
import { useDebounce } from '@/hooks/use-debounce';
import { directionsUrl } from '@/lib/directions';
import {
  useGetProperty, getGetPropertyQueryKey,
  useUpdateProperty, getListPropertiesQueryKey,
  useUpdateGeofencePin,
  useListJobs, getListJobsQueryKey,
  useListCustomers, getListCustomersQueryKey,
  useTransferProperty,
  useUpdatePropertyMeasurements,
  useListPropertyQuotes, getListPropertyQuotesQueryKey,
  useGetTenantSettings,
  useListPropertyMedia, getListPropertyMediaQueryKey,
  useListBlueprints, getListBlueprintsQueryKey,
  useListRepairLogs, getListRepairLogsQueryKey,
  useCreateRepairLog,
  useGetRepairLogSummary, getGetRepairLogSummaryQueryKey,
  useDeleteRepairLog,
  useListUsers, getListUsersQueryKey,
  useUpdateBlueprint,
  useListCustomerPlans, getListCustomerPlansQueryKey,
  customFetch,
  useListTags, getListTagsQueryKey,
} from '@workspace/api-client-react';
import type { MeasurementZone, Quote } from '@workspace/api-client-react';
import { useParams, useLocation, Link } from 'wouter';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CallDispatchNotesPanel } from '@/components/CallDispatchNotesPanel';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Separator } from '@/components/ui/separator';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  ArrowLeft, Edit, MapPin, Navigation, Calendar, Save, GitMerge,
  AlertTriangle, Clock, ChevronDown, Check, ArrowRight, Satellite,
  Calculator, ExternalLink, Copy, Ruler, Images, DraftingCompass, Archive, ArchiveRestore,
  Wrench, Plus, Trash2, DollarSign, TrendingUp, BarChart3, Tag, X, Pencil,
} from 'lucide-react';
import MediaGallery from '@/components/media/MediaGallery';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';
import { geofenceRadiusForDisplay, geofenceRadiusToMeters } from '@/lib/geofenceUnits';
import { attachSettingsTags, libraryTagSelected, tagMatchKey, toggleLibraryTag } from '@/lib/customerTags';

const PropertySatelliteMap = lazy(() => import('@/components/map/PropertySatelliteMap'));
const QuickQuotePanel = lazy(() => import('@/components/property/QuickQuotePanel'));

const STATUS_COLORS: Record<string, string> = {
  completed: 'bg-emerald-500/10 text-emerald-700 border-transparent',
  in_progress: 'bg-blue-500/10 text-blue-700 border-transparent',
  scheduled: 'bg-amber-500/10 text-amber-700 border-transparent',
  on_hold: 'bg-gray-200 text-gray-600 border-transparent',
  cancelled: 'bg-red-500/10 text-red-600 border-transparent',
};

const QUOTE_STATUS_COLORS: Record<string, string> = {
  pending: 'bg-amber-500/10 text-amber-700 border-transparent',
  approved: 'bg-emerald-500/10 text-emerald-700 border-transparent',
  declined: 'bg-red-500/10 text-red-600 border-transparent',
};

interface OwnershipRecord {
  id: number;
  previousCustomerId: number | null;
  previousCustomerName: string | null;
  newCustomerId: number | null;
  newCustomerName: string | null;
  notes: string | null;
  transferredAt: string;
}

export default function PropertyDetailPage() {
  const params = useParams();
  const id = Number(params.id);
  const [, setLocation] = useLocation();
  const qc = useQueryClient();
  const { canManageOffice, canManageJobs } = useAuth();

  const [editing, setEditing] = useState(false);
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [recordActionBusy, setRecordActionBusy] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [ownershipHistory, setOwnershipHistory] = useState<OwnershipRecord[]>([]);
  const [ownershipLoading, setOwnershipLoading] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const [geoInput, setGeoInput] = useState({ lat: '', lng: '', radius: '' }); // radius filled from settings once loaded
  const [transferForm, setTransferForm] = useState({ newCustomerId: '', notes: '', customerSearch: '' });
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [savingMeasurements, setSavingMeasurements] = useState(false);
  const [geocodeFailed, setGeocodeFailed] = useState(false);
  const [activeTab, setActiveTab] = useState('satellite');

  // ── Repair log state ──────────────────────────────────────────────────────
  const [repairDialogOpen, setRepairDialogOpen] = useState(false);
  const [isEditingPropertyNotes, setIsEditingPropertyNotes] = useState(false);
  const [propertyNotesVal, setPropertyNotesVal] = useState('');
  const [repairFilterElementId, setRepairFilterElementId] = useState<string | null>(null);
  const EMPTY_REPAIR = {
    componentType: 'sprinkler', replacedWhat: '', replacedWithName: '',
    nozzleBrand: '', nozzleType: '', nozzleGpm: '', nozzleRadiusFt: '', nozzleArcDegrees: '',
    partsCost: '', laborCost: '', notes: '', performedAt: '',
  };
  const [repairForm, setRepairForm] = useState(EMPTY_REPAIR);
  const [serviceLogs, setServiceLogs] = useState<Array<{ id: number; serviceName: string; performedAt: string }>>([]);

  const { data: property, isLoading } = useGetProperty(id, {
    query: { enabled: !!id, queryKey: getGetPropertyQueryKey(id) },
  });
  const coverageEstimates = useQuery({
    queryKey: ['inventory-coverage-estimates', id],
    queryFn: () => customFetch<{ lawnSqft: number; lawnSource: string; products: Array<{ id: number; name: string; kind: string; neededUsage?: number | null; usageUnit?: string | null; neededPurchase?: number | null; purchaseSize?: number | null; purchaseUnit?: string | null; remainingSqft?: number | null; treatedSqft?: number | null; reorder?: boolean; reorderReason?: string | null; error?: string }> }>(`/api/inventory/coverage-estimates?propertyId=${id}`),
    enabled: !!id,
  });
  const { data: jobs } = useListJobs(
    { propertyId: id } as Parameters<typeof useListJobs>[0],
    { query: { enabled: !!id, queryKey: getListJobsQueryKey({ propertyId: id } as Parameters<typeof useListJobs>[0]) } },
  );
  const ownerListParams = { limit: 200, recordKind: 'all' as const };
  const { data: allCustomers } = useListCustomers(
    ownerListParams,
    { query: { queryKey: getListCustomersQueryKey(ownerListParams) } },
  );
  const transferQuery = useDebounce(transferForm.customerSearch, 250);
  const transferParams = { q: transferQuery || undefined, limit: 50, recordKind: 'all' as const };
  const { data: transferPeople } = useListCustomers(transferParams, {
    query: { enabled: customerPickerOpen, queryKey: getListCustomersQueryKey(transferParams) },
  });
  const { data: quotes } = useListPropertyQuotes(id, {
    query: { enabled: !!id, queryKey: getListPropertyQuotesQueryKey(id) },
  });
  const { data: propertyMedia, refetch: refetchPropertyMedia } = useListPropertyMedia(id, {
    query: { enabled: !!id, queryKey: getListPropertyMediaQueryKey(id) },
  });
  // includeArchived: true — this property page is the one place archived blueprints (from a completed
  // job or a declined estimate) stay visible and reusable, even though they're hidden from the main list.
  const { data: propertyBlueprints } = useListBlueprints(
    { propertyId: id, includeArchived: true } as Parameters<typeof useListBlueprints>[0],
    { query: { enabled: !!id, queryKey: getListBlueprintsQueryKey({ propertyId: id, includeArchived: true } as Parameters<typeof useListBlueprints>[0]) } },
  );
  const { data: tenantSettings } = useGetTenantSettings();

  // ── Service plans for this property ────────────────────────────────────
  const { data: allPropertyPlans } = useListCustomerPlans(
    { customerId: property?.customerId } as Parameters<typeof useListCustomerPlans>[0],
    { query: { enabled: !!property?.customerId, queryKey: getListCustomerPlansQueryKey({ customerId: property?.customerId } as Parameters<typeof useListCustomerPlans>[0]) } },
  );
  const propertyPlans = (allPropertyPlans ?? []).filter(p => p.propertyId === id);

  // ── Repair log data ────────────────────────────────────────────────────
  const repairLogsQuery = { propertyId: id } as Parameters<typeof useListRepairLogs>[0];
  const { data: repairLogs, refetch: refetchRepairLogs } = useListRepairLogs(repairLogsQuery, {
    query: { enabled: !!id, queryKey: getListRepairLogsQueryKey(repairLogsQuery) },
  });
  const { data: repairSummary } = useGetRepairLogSummary(
    { propertyId: id } as Parameters<typeof useGetRepairLogSummary>[0],
    { query: { enabled: !!id, queryKey: getGetRepairLogSummaryQueryKey({ propertyId: id } as Parameters<typeof useGetRepairLogSummary>[0]) } },
  );
  const { data: allUsers } = useListUsers({
    query: { queryKey: getListUsersQueryKey() },
  });
  const createRepairLog = useCreateRepairLog();
  const deleteRepairLog = useDeleteRepairLog();

  const preferredAreaUnit = (tenantSettings?.preferredAreaUnit as 'sqft' | 'acres') ?? 'sqft';
  const ZONE_COLORS = ['#3B82F6','#10B981','#F59E0B','#EF4444','#8B5CF6','#06B6D4','#84CC16','#F97316','#EC4899','#6366F1'];
  const rawZoneTypes = (tenantSettings as any)?.measurementZoneTypes as Array<{ id: string; name: string; color: string; mode?: 'area' | 'linear' | 'both' }> | undefined;
  const satelliteMeasurementMode = ((tenantSettings as any)?.satelliteMeasurementMode === 'area' || (tenantSettings as any)?.satelliteMeasurementMode === 'linear')
    ? (tenantSettings as any).satelliteMeasurementMode as 'area' | 'linear'
    : 'both';
  const zoneTypes = rawZoneTypes && rawZoneTypes.length > 0
    ? rawZoneTypes.map(zt => ({ ...zt, mode: zt.mode ?? 'area' as const }))
    // Legacy labels carry no mode info, so derived zone types always default to 'area'.
    : ((tenantSettings?.measurementZoneLabels as string[] | undefined) ?? ['Front Lawn', 'Back Yard', 'Bed Areas', 'Side Yard', 'Common Area'])
        .map((name, i) => ({ id: String(i + 1), name, color: ZONE_COLORS[i % ZONE_COLORS.length], mode: 'area' as const }));
  const defaultGeofenceRadius = tenantSettings?.defaultGeofenceRadius ?? 100;
  const defaultGeofenceUnit = ((tenantSettings as any)?.defaultGeofenceUnit as 'm' | 'ft') ?? 'm';
  // Convert tenant default to meters (Leaflet always uses meters for L.circle radius)
  const defaultGeofenceRadiusM = defaultGeofenceUnit === 'ft'
    ? Math.round(defaultGeofenceRadius * 0.3048)
    : defaultGeofenceRadius;

  const { data: bizTags = [] } = useListTags({ query: { queryKey: getListTagsQueryKey() } });
  const [editingTags, setEditingTags] = useState(false);
  const [tagDraft, setTagDraft] = useState<string[]>([]);

  const updateProperty = useUpdateProperty();
  const updateGeofence = useUpdateGeofencePin();
  const transferProperty = useTransferProperty();
  const updateMeasurements = useUpdatePropertyMeasurements();
  const updateBlueprint = useUpdateBlueprint();

  const handleUnarchiveBlueprint = (e: React.MouseEvent, bpId: number) => {
    e.stopPropagation();
    updateBlueprint.mutate(
      { id: bpId, data: { isArchived: false } },
      {
        onSuccess: () => {
          toast.success('Blueprint restored');
          qc.invalidateQueries({ queryKey: getListBlueprintsQueryKey({ propertyId: id, includeArchived: true } as Parameters<typeof useListBlueprints>[0]) });
        },
        onError: () => toast.error('Failed to restore blueprint'),
      },
    );
  };

  const [formTags, setFormTags] = React.useState<string[]>([]);

  React.useEffect(() => {
    if (property) {
      setForm({
        nickname: (property as { nickname?: string | null }).nickname ?? '',
        address: property.address ?? '',
        city: property.city ?? '',
        state: property.state ?? '',
        zip: property.zip ?? '',
        type: property.type ?? '',
        notes: property.notes ?? '',
        size: property.size != null ? String(property.size) : '',
        sizeUnit: property.sizeUnit ?? 'sqft',
      });
      setFormTags(attachSettingsTags((property as any).tags ?? [], bizTags.map(tag => tag.name)));
      if (property.geofenceLat != null && property.geofenceLng != null) {
        setGeoInput({
          lat: property.geofenceLat.toString(),
          lng: property.geofenceLng.toString(),
          radius: geofenceRadiusForDisplay(property.geofenceRadius ?? defaultGeofenceRadiusM, defaultGeofenceUnit).toString(),
        });
      } else if (property.lat != null && property.lng != null) {
        setGeoInput({
          lat: property.lat.toString(),
          lng: property.lng.toString(),
          // Defaults are configured in the tenant's display unit, but derive this
          // from the meter value so initialization follows the same display contract
          // as an existing persisted geofence.
          radius: geofenceRadiusForDisplay(defaultGeofenceRadiusM, defaultGeofenceUnit).toString(),
        });
      }
    }
  }, [property, defaultGeofenceRadius, defaultGeofenceRadiusM, defaultGeofenceUnit, bizTags]);

  // Fill in default geofence radius from settings once they load (only when no existing geofence)
  React.useEffect(() => {
    if (defaultGeofenceRadius && !geoInput.lat) {
      setGeoInput(g => ({
        ...g,
        radius: String(geofenceRadiusForDisplay(defaultGeofenceRadiusM, defaultGeofenceUnit)),
      }));
    }
  }, [defaultGeofenceRadius, defaultGeofenceRadiusM, defaultGeofenceUnit, geoInput.lat]);

  // Auto-geocode: when the property loads without stored coordinates, silently fetch them
  React.useEffect(() => {
    if (!property || property.lat || property.lng || !property.address) return;
    (async () => {
      try {
        const result = await customFetch<{ lat: number; lng: number }>(
          `/api/properties/${property.id}/geocode`
        );
        if (result.lat && result.lng) {
          // Silently update coordinates — no toast, user can adjust pin manually
          await customFetch(`/api/properties/${property.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lat: result.lat, lng: result.lng }),
          });
          qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(property.id) });
        }
      } catch {
        // silently fail — the manual "Auto-Detect Location" button is still available
      }
    })();
  }, [property?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    if (!id) return;
    customFetch<Array<{ id: number; serviceName: string; performedAt: string }>>(`/api/properties/${id}/service-logs`)
      .then(setServiceLogs)
      .catch(() => setServiceLogs([]));
  }, [id]);

  const loadOwnershipHistory = async () => {
    if (ownershipHistory.length > 0) return;
    setOwnershipLoading(true);
    try {
      const data = await customFetch<OwnershipRecord[]>(`/api/properties/${id}/ownership-history`);
      setOwnershipHistory(data);
    } catch {
      // silently fail
    } finally {
      setOwnershipLoading(false);
    }
  };

  const handleSaveEdit = () => {
    const sizeVal = form.size !== '' ? parseFloat(form.size) : undefined;
    const payload = {
      ...form,
      size: sizeVal != null && !isNaN(sizeVal) ? sizeVal : undefined,
      tags: formTags,
    } as Parameters<typeof updateProperty.mutate>[0]['data'];
    updateProperty.mutate(
      { id, data: payload },
      {
        onSuccess: (result) => {
          const status = (result as unknown as { geocodeStatus?: string }).geocodeStatus;
          if (status === 'failed') {
            setGeocodeFailed(true);
          } else {
            setGeocodeFailed(false);
            toast.success('Property updated');
          }
          qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(id) });
          setEditing(false);
        },
        onError: () => toast.error('Failed to update property'),
      },
    );
  };

  const savePropertyTags = () => {
    updateProperty.mutate(
      { id, data: { tags: tagDraft } as Parameters<typeof updateProperty.mutate>[0]['data'] },
      {
        onSuccess: () => {
          toast.success('Tags updated');
          setFormTags(tagDraft);
          qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(id) });
          qc.invalidateQueries({ queryKey: getListPropertiesQueryKey() });
          setEditingTags(false);
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'Failed to update tags'),
      },
    );
  };

  const backendError = (error: unknown, fallback: string) =>
    error instanceof Error && error.message ? error.message : fallback;
  const handleArchiveProperty = async () => {
    setRecordActionBusy(true);
    try {
      const archived = !((property as any).isArchived || (property as any).archivedAt);
      await customFetch(`/api/properties/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isArchived: archived }),
      });
      qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(id) });
      qc.invalidateQueries({ queryKey: ['properties'] });
      toast.success(archived ? 'Property archived' : 'Property restored');
      setArchiveDialogOpen(false);
      setLocation('/properties');
    } catch (error) {
      toast.error(backendError(error, 'Unable to update property archive status'));
    } finally {
      setRecordActionBusy(false);
    }
  };
  const handleDeleteProperty = async () => {
    setRecordActionBusy(true);
    try {
      await customFetch(`/api/properties/${id}`, { method: 'DELETE' });
      qc.invalidateQueries({ queryKey: ['properties'] });
      qc.invalidateQueries({ queryKey: getListJobsQueryKey({ propertyId: id } as Parameters<typeof useListJobs>[0]) });
      toast.success('Property permanently deleted');
      setDeleteDialogOpen(false);
      setLocation('/properties');
    } catch (error) {
      toast.error(backendError(error, 'Unable to permanently delete property'));
    } finally {
      setRecordActionBusy(false);
    }
  };

  const handleSaveGeofence = () => {
    const lat = parseFloat(geoInput.lat);
    const lng = parseFloat(geoInput.lng);
    const radius = geofenceRadiusToMeters(parseFloat(geoInput.radius), defaultGeofenceUnit);
    if (isNaN(lat) || isNaN(lng)) { toast.error('Invalid coordinates'); return; }
    updateGeofence.mutate(
      { id, data: { lat, lng, radius } },
      {
        onSuccess: () => { toast.success('Geofence updated'); qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(id) }); },
        onError: () => toast.error('Failed to update geofence'),
      },
    );
  };

  const usePropertyPinForGeofence = () => {
    if (property?.lat == null || property.lng == null) {
      toast.error('This property does not have an address pin yet. Detect or set its location first.');
      return;
    }
    const radiusDisplay = parseFloat(geoInput.radius) || defaultGeofenceRadius;
    const radius = geofenceRadiusToMeters(radiusDisplay, defaultGeofenceUnit);
    setGeoInput(g => ({ ...g, lat: String(property.lat), lng: String(property.lng), radius: String(radiusDisplay) }));
    updateGeofence.mutate(
      { id, data: { lat: property.lat, lng: property.lng, radius } },
      {
        onSuccess: () => {
          toast.success('Geofence saved at the property address pin');
          qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(id) });
        },
        onError: () => toast.error('Failed to save geofence'),
      },
    );
  };

  const handleTransfer = () => {
    if (!transferForm.newCustomerId) { toast.error('Please select a customer'); return; }
    transferProperty.mutate(
      { id, data: { newCustomerId: Number(transferForm.newCustomerId), notes: transferForm.notes || undefined } as Parameters<typeof transferProperty.mutate>[0]['data'] },
      {
        onSuccess: (updated) => {
          toast.success(`Property transferred to ${updated.customerName}`);
          qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(id) });
          setOwnershipHistory([]);
          customFetch<Array<{ id: number; serviceName: string; performedAt: string }>>(`/api/properties/${id}/service-logs`)
            .then(setServiceLogs)
            .catch(() => undefined);
          setTransferOpen(false);
          setTransferForm({ newCustomerId: '', notes: '', customerSearch: '' });
        },
        onError: () => toast.error('Transfer failed'),
      },
    );
  };

  const handleMeasurementsChange = (zones: MeasurementZone[], totalSqft: number, totalPerimeterFt = 0) => {
    setSavingMeasurements(true);
    updateMeasurements.mutate(
      {
        id,
        data: {
          measurementPolygons: zones as unknown as NonNullable<Parameters<typeof updateMeasurements.mutate>[0]['data']['measurementPolygons']>,
          serviceableAreaSqft: totalSqft || undefined,
          perimeterLinearFeet: totalPerimeterFt || undefined,
        } as Parameters<typeof updateMeasurements.mutate>[0]['data'],
      },
      {
        onSuccess: () => {
          qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(id) });
          setSavingMeasurements(false);
        },
        onError: () => {
          toast.error('Failed to save measurements');
          setSavingMeasurements(false);
        },
      },
    );
  };

  const handlePinChange = (lat: number, lng: number) => {
    updateProperty.mutate(
      { id, data: { lat, lng } },
      {
        onSuccess: () => {
          toast.success('Location saved');
          qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(id) });
        },
        onError: () => toast.error('Failed to save location'),
      },
    );
  };

  const handleGeofenceChange = (lat: number, lng: number, radius: number) => {
    updateGeofence.mutate(
      { id, data: { lat, lng, radius } },
      {
        onSuccess: () => {
          toast.success('Geofence saved');
          qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(id) });
        },
        onError: () => toast.error('Failed to save geofence'),
      },
    );
  };

  const handleAutoMeasure = async () => {
    try {
      const result = await customFetch<{ lat: number; lng: number }>(
        `/api/properties/${id}/geocode`
      );
      if (result.lat && result.lng) {
        await updateProperty.mutateAsync({ id, data: { lat: result.lat, lng: result.lng } });
        qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(id) });
        toast.success('Location detected! Adjust the pin if needed.');
      }
    } catch {
      toast.error('Could not detect location automatically');
    }
  };

  const copyQuoteLink = (token: string) => {
    const url = `${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, '')}/quote/${token}`;
    navigator.clipboard.writeText(url).then(() => toast.success('Quote link copied!'));
  };

  const openQuoteLink = (token: string) => {
    const url = `${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, '')}/quote/${token}`;
    window.open(url, '_blank');
  };

  const selectedCustomer = [...(transferPeople?.items ?? []), ...(allCustomers?.items ?? [])].find(c => String(c.id) === transferForm.newCustomerId);
  const filteredCustomers = (transferPeople?.items ?? []).filter(c => String(c.id) !== String(property?.customerId));

  const currentZones = (property?.measurementPolygons ?? []) as MeasurementZone[];

  if (isLoading) return <div className="p-8 text-center text-muted-foreground">Loading...</div>;
  if (!property) return <div className="p-8 text-center text-muted-foreground">Property not found.</div>;

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {/* Header */}
      <div className="flex items-start gap-4">
        <Button variant="ghost" size="icon" title="Back to properties list" onClick={() => setLocation('/properties')}>
          <ArrowLeft className="w-5 h-5" />
        </Button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-3">
            <MapPin className="w-6 h-6 text-primary shrink-0" />
            <div className="min-w-0">
            {(property as { nickname?: string | null }).nickname ? <p className="text-sm font-medium text-muted-foreground truncate">{(property as { nickname?: string | null }).nickname}</p> : null}
            <a
              href={directionsUrl({ lat: (property as any).lat, lng: (property as any).lng, address: property.address, city: property.city, state: property.state, zip: property.zip }) ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
              title="Open in Google Maps"
              className="block text-3xl font-bold tracking-tight truncate hover:underline text-foreground"
            >{property.address}</a>
            </div>
          </div>
          <div className="flex items-center gap-4 mt-2 text-sm text-muted-foreground flex-wrap">
            <span>{[property.city, property.state, property.zip].filter(Boolean).join(', ')}</span>
            {property.type && <Badge variant="secondary" className="capitalize">{property.type}</Badge>}
            {property.serviceableAreaSqft && (
              <span className="flex items-center gap-1" title={`Serviceable area: ${property.serviceableAreaSqft.toLocaleString(undefined, { maximumFractionDigits: 0 })} sqft`}>
                <Ruler className="w-3.5 h-3.5" />
                {property.serviceableAreaSqft.toLocaleString(undefined, { maximumFractionDigits: 0 })} sqft
              </span>
            )}
            <span>
              Owner:{' '}
              <button
                className="text-primary hover:underline font-medium"
                title={`View ${property.customerName}`}
                onClick={() => setLocation(`/customers/${property.customerId}`)}
              >
                {property.customerName}
              </button>
              {(property as any).customerPhone && (
                <a href={`tel:${(property as any).customerPhone}`} title={`Call ${(property as any).customerPhone}`} className="ml-2 hover:underline">
                  {(property as any).customerPhone}
                </a>
              )}
              {(property as any).customerEmail && (
                <a href={`mailto:${(property as any).customerEmail}`} title={`Email ${(property as any).customerEmail}`} className="ml-2 hover:underline text-xs">
                  {(property as any).customerEmail}
                </a>
              )}
            </span>
          </div>
        </div>
        <div className="flex gap-2 shrink-0 flex-wrap">
          <Button variant="outline" size="sm" title="Log a completed service visit for this property" onClick={() => setLocation(`/visits?customerId=${property.customerId}`)} className="gap-2">
            <Calendar className="w-4 h-4" /> Log Visit
          </Button>
          {property.address && (
            <Button
              variant="outline"
              size="sm"
              title="Open property address in Google Maps"
              className="gap-2"
              onClick={() => { const u = directionsUrl({ lat: (property as any).lat, lng: (property as any).lng, address: property.address, city: property.city, state: property.state, zip: property.zip }); if (u) window.open(u, '_blank'); }}
            >
              <MapPin className="w-4 h-4" /> Map
            </Button>
          )}
          <Button variant="outline" title="Transfer this property to a different customer" onClick={() => setTransferOpen(true)} className="gap-2">
            <GitMerge className="w-4 h-4" /> Transfer
          </Button>
          <Button title="Edit property details" onClick={() => setEditing(true)} className="gap-2">
            <Edit className="w-4 h-4" /> Edit
          </Button>
          {canManageOffice && (
            <>
              <Button variant="outline" title={((property as any).isArchived || (property as any).archivedAt) ? 'Restore this property' : 'Archive this property and keep its measurements and history'} onClick={() => setArchiveDialogOpen(true)} className="gap-2">
                {((property as any).isArchived || (property as any).archivedAt) ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
                {((property as any).isArchived || (property as any).archivedAt) ? 'Unarchive' : 'Archive Property'}
              </Button>
              <Button variant="destructive" title="Permanently delete this property" onClick={() => setDeleteDialogOpen(true)} className="gap-2">
                <Trash2 className="w-4 h-4" /> Delete
              </Button>
            </>
          )}
        </div>
      </div>

      {geocodeFailed && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="flex-1">
            <p className="font-medium">Address not found on the map</p>
            <p className="mt-0.5 text-amber-800 dark:text-amber-300">
              The address could not be geocoded — the map pin is missing. Check for typos or an incomplete address, then save again.{' '}
              <button
                title="Switch to the satellite map tab to manually place the property pin"
                className="font-medium underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-100"
                onClick={() => { setActiveTab('satellite'); setGeocodeFailed(false); }}
              >
                Place pin manually on Satellite Map →
              </button>
            </p>
          </div>
          <button
            aria-label="Dismiss"
            title="Dismiss this geocoding warning"
            className="text-amber-600 hover:text-amber-900 dark:text-amber-400 dark:hover:text-amber-100"
            onClick={() => setGeocodeFailed(false)}
          >
            ✕
          </button>
        </div>
      )}

      <Card data-testid="property-tags-card">
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="text-base flex items-center gap-2"><Tag className="w-4 h-4" />Tags</CardTitle>
            {canManageOffice && !editingTags && (
              <Button
                variant="ghost"
                size="sm"
                title="Edit property tags"
                data-testid="property-tags-edit"
                className="h-7 text-xs gap-1"
                onClick={() => {
                  setTagDraft(attachSettingsTags((property as { tags?: string[] }).tags ?? [], bizTags.map(tag => tag.name)));
                  setEditingTags(true);
                }}
              >
                <Pencil className="w-3 h-3" /> Edit
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {editingTags ? (
            <div className="space-y-3" data-testid="property-tag-editor">
              <div className="flex flex-wrap gap-2">
                {tagDraft.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No tags.</p>
                ) : tagDraft.map(tag => {
                  const canonical = bizTags.find(item => tagMatchKey(item.name) === tagMatchKey(tag));
                  const label = canonical?.name ?? tag;
                  return (
                    <span
                      key={label}
                      title={`Tag: ${label}`}
                      className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full border"
                      style={canonical ? { backgroundColor: canonical.color + '22', borderColor: canonical.color + '66', color: canonical.color } : undefined}
                    >
                      {canonical && <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: canonical.color }} />}
                      {label}
                      <button
                        type="button"
                        className="ml-0.5 hover:opacity-70"
                        title={`Remove tag "${label}"`}
                        data-testid={`property-tag-remove-${label}`}
                        onClick={() => setTagDraft(current => canonical ? toggleLibraryTag(current, canonical.name) : current.filter(item => item !== tag))}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  );
                })}
              </div>
              {bizTags.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {bizTags.filter(tag => !libraryTagSelected(tagDraft, tag.name)).map(tag => (
                    <button
                      key={tag.id}
                      type="button"
                      data-testid={`property-tag-option-${tag.id}`}
                      title={`Add tag "${tag.name}"`}
                      onClick={() => setTagDraft(current => toggleLibraryTag(current, tag.name))}
                      className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border border-dashed hover:border-solid transition-all"
                      style={{ borderColor: tag.color + '88', color: tag.color + 'cc' }}
                    >
                      <Plus className="w-2.5 h-2.5" /> {tag.name}
                    </button>
                  ))}
                  {bizTags.every(tag => libraryTagSelected(tagDraft, tag.name)) && (
                    <p className="text-xs text-muted-foreground">All tags applied</p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Add tags in Settings, under Tags, then pick them here.</p>
              )}
              <p className="text-xs text-muted-foreground">
                Tags are shared. Manage the list in <button type="button" className="underline" onClick={() => { window.location.href = '/settings?tab=tags'; }}>Settings → Tags</button>.
              </p>
              <div className="flex gap-2 justify-end">
                <Button variant="outline" size="sm" onClick={() => setEditingTags(false)}>Cancel</Button>
                <Button size="sm" data-testid="property-tags-save" title="Save tags for this property" onClick={savePropertyTags} disabled={updateProperty.isPending}>
                  {updateProperty.isPending ? 'Saving...' : 'Save tags'}
                </Button>
              </div>
            </div>
          ) : (attachSettingsTags((property as { tags?: string[] }).tags ?? [], bizTags.map(tag => tag.name)).length === 0 ? (
            <p className="text-sm text-muted-foreground">No tags.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {attachSettingsTags((property as { tags?: string[] }).tags ?? [], bizTags.map(tag => tag.name)).map(tag => {
                const canonical = bizTags.find(item => tagMatchKey(item.name) === tagMatchKey(tag));
                const label = canonical?.name ?? tag;
                return (
                  <span
                    key={label}
                    title={`Tag: ${label}`}
                    className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full border"
                    style={canonical ? { backgroundColor: canonical.color + '22', borderColor: canonical.color + '66', color: canonical.color } : undefined}
                  >
                    {canonical && <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: canonical.color }} />}
                    {label}
                  </span>
                );
              })}
            </div>
          ))}
        </CardContent>
      </Card>

      <Tabs value={activeTab} className="w-full" onValueChange={v => { setActiveTab(v); if (v === 'history') loadOwnershipHistory(); }}>
        <TabsList className="mb-4 flex flex-wrap h-auto gap-1">
          <TabsTrigger value="satellite" className="gap-1.5" title="View satellite imagery and serviceable area">
            <Satellite className="w-4 h-4" /> Satellite Map
          </TabsTrigger>
          <TabsTrigger value="quote" className="gap-1.5" title="Generate a quick estimate from this property">
            <Calculator className="w-4 h-4" /> Quick Quote
          </TabsTrigger>
          <TabsTrigger value="details" title="Property details, contacts, and geofence settings">Details & Geofence</TabsTrigger>
          <TabsTrigger value="jobs" title="Job history for this property">Jobs ({jobs?.length ?? 0})</TabsTrigger>
          <TabsTrigger value="plans" title="Active and past service plans for this property">Plans ({propertyPlans.length})</TabsTrigger>
          <TabsTrigger value="quotes" title="Estimates and quotes for this property">Quotes ({quotes?.length ?? 0})</TabsTrigger>
          <TabsTrigger value="blueprints" className="gap-1.5" title="Property blueprints and site maps">
            <DraftingCompass className="w-4 h-4" /> Blueprints ({propertyBlueprints?.length ?? 0})
          </TabsTrigger>
          <TabsTrigger value="media" className="gap-1.5" title="Photos and media attachments for this property">
            <Images className="w-4 h-4" /> Media ({propertyMedia?.length ?? 0})
          </TabsTrigger>
          <TabsTrigger value="repairs" className="gap-1.5" title="Repair and damage logs for this property">
            <Wrench className="w-4 h-4" /> Repairs ({repairLogs?.length ?? 0})
          </TabsTrigger>
          <TabsTrigger value="history" title="Ownership and service history">Ownership History</TabsTrigger>
        </TabsList>

        {/* ── Satellite Map tab ── */}
        <TabsContent value="satellite" className="focus-visible:outline-none space-y-4">
          <Card>
            <CardHeader>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Satellite className="w-5 h-5 text-primary" /> Satellite View & Measurements
                  </CardTitle>
                  <CardDescription>
                    Satellite and Google Maps imagery for this property. These map images stay on this tab. Actual property photos are on the Media tab. Draw labeled zones on the satellite map. Street names stay on the imagery so you can confirm the pin is on the right house. Drag a dot to move it, including after it is saved. Undo removes the last dot. Save stores the measurement. Drag the pin to set the property location.
                    {savingMeasurements && <span className="ml-2 text-primary animate-pulse">Saving...</span>}
                  </CardDescription>
                </div>
                {(!property.lat || !property.lng) && (
                  <Button size="sm" variant="outline" title="Automatically detect this property's GPS coordinates from its address" onClick={handleAutoMeasure} className="gap-2 shrink-0">
                    <MapPin className="w-4 h-4" /> Auto-Detect Location
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {(property as { measurementSizeReview?: { opinion?: string } | null }).measurementSizeReview && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950" data-testid="banner-measurement-size-review">
                  <p className="font-medium">
                    {(property as { measurementSizeReview?: { opinion?: string } | null }).measurementSizeReview?.opinion === 'too_large'
                      ? 'The customer says this measurement looks too large.'
                      : 'The customer says this measurement looks too small.'}
                  </p>
                  <p>Drag a dot on the outline to adjust it, then save.</p>
                </div>
              )}
              <Suspense fallback={<div className="h-80 flex items-center justify-center text-muted-foreground">Loading map...</div>}>
                <PropertySatelliteMap
                  lat={property.lat}
                  lng={property.lng}
                  address={property.address}
                  measurementPolygons={currentZones as import('@/components/map/PropertySatelliteMap').MeasurementZone[]}
                  geofenceRadius={property.geofenceRadius ?? defaultGeofenceRadiusM}
                  geofenceLat={property.geofenceLat}
                  geofenceLng={property.geofenceLng}
                  geofenceUnit={defaultGeofenceUnit}
                  preferredAreaUnit={preferredAreaUnit}
                  defaultMeasurementMode={satelliteMeasurementMode}
                  zoneTypes={zoneTypes}
                  onPinChange={handlePinChange}
                  onMeasurementsChange={handleMeasurementsChange}
                  onGeofenceChange={handleGeofenceChange}
                />
              </Suspense>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Quick Quote tab ── */}
        <TabsContent value="quote" className="focus-visible:outline-none space-y-4">
          {currentZones.length === 0 && (
            <div className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">
              <Ruler className="w-8 h-8 mx-auto mb-2 opacity-30" />
              <p className="text-sm">No measurement zones yet. <button className="text-primary underline font-medium" onClick={() => setActiveTab('satellite')}>Open Satellite Map</button> to draw zones first.</p>
            </div>
          )}
          <Suspense fallback={<div className="h-40 flex items-center justify-center text-muted-foreground">Loading...</div>}>
            <QuickQuotePanel
              propertyId={id}
              customerId={property.customerId}
              zones={currentZones}
              preferredAreaUnit={preferredAreaUnit}
              zoneTypes={zoneTypes}
            />
          </Suspense>

          {/* Embed widget info */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Website Embed Widget</CardTitle>
              <CardDescription>
                Drop this snippet into your website so prospects can get an instant quote without calling in.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="rounded-md bg-muted/50 border p-3 font-mono text-xs overflow-x-auto whitespace-nowrap">
                {`<iframe src="${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, '')}/widget/quote?address=${encodeURIComponent(property?.address ?? '')}" width="420" height="600" frameborder="0" style="border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,0.12)"></iframe>`}
              </div>
              <Button
                size="sm"
                variant="outline"
                title="Copy the iframe embed code for this property's quote widget"
                className="mt-3 gap-2 text-xs"
                onClick={() => {
                  const snippet = `<iframe src="${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, '')}/widget/quote?address=${encodeURIComponent(property?.address ?? '')}" width="420" height="600" frameborder="0" style="border-radius:12px;box-shadow:0 4px 24px rgba(0,0,0,0.12)"></iframe>`;
                  navigator.clipboard.writeText(snippet).then(() => toast.success('Embed code copied!'));
                }}
              >
                <Copy className="w-3 h-3" /> Copy Embed Code
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Details tab ── */}
        <TabsContent value="details" className="focus-visible:outline-none space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card>
              <CardHeader><CardTitle>Property Information</CardTitle></CardHeader>
              <CardContent className="space-y-3 text-sm">
                {(property as { nickname?: string | null }).nickname ? <Row label="Nickname" value={(property as { nickname?: string | null }).nickname} /> : null}
                <Row label="Address" value={property.address} href={directionsUrl({ lat: (property as any).lat, lng: (property as any).lng, address: property.address, city: property.city, state: property.state, zip: property.zip }) ?? undefined} />
                <Row label="City" value={property.city} />
                <Row label="State" value={property.state} />
                <Row label="ZIP" value={property.zip} />
                <Row label="Type" value={property.type} />
                {(() => {
                  const owner = (allCustomers as any)?.items?.find((c: any) => c.id === (property as any).customerId);
                  return owner ? (
                    <div className="flex items-center justify-between">
                      <p className="text-muted-foreground">Owner</p>
                      <Link href={`/customers/${(property as any).customerId}`} className="text-sm text-primary hover:underline font-medium">{owner.name}</Link>
                    </div>
                  ) : null;
                })()}
                {property.lat && <Row label="Coordinates" value={`${property.lat?.toFixed(5)}, ${property.lng?.toFixed(5)}`} />}
                {property.serviceableAreaSqft && (
                  <Row label="Serviceable Area" value={`${property.serviceableAreaSqft.toLocaleString(undefined, { maximumFractionDigits: 0 })} sqft`} />
                )}
                {property.size != null && (
                  <Row label="Property Size" value={`${property.size.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${property.sizeUnit ?? 'sqft'}`} />
                )}
                {(property as any).lastServicedAt && (
                  <Row label="Last Serviced" value={new Date((property as any).lastServicedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} />
                )}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <p className="text-muted-foreground">Notes</p>
                    {!isEditingPropertyNotes && (
                      <button className="text-xs text-muted-foreground hover:text-foreground" title={property.notes ? 'Edit property notes' : 'Add notes for this property'} onClick={() => { setPropertyNotesVal(property.notes ?? ''); setIsEditingPropertyNotes(true); }}>
                        Edit
                      </button>
                    )}
                  </div>
                  {isEditingPropertyNotes ? (
                    <div className="space-y-2">
                      <Textarea value={propertyNotesVal} onChange={e => setPropertyNotesVal(e.target.value)} rows={4} className="text-sm" />
                      <div className="flex gap-2">
                        <Button size="sm" title="Save property notes" className="h-7 text-xs" onClick={() => updateProperty.mutate({ id: Number(id), data: { notes: propertyNotesVal } as any }, { onSuccess: () => { toast.success('Notes saved'); setIsEditingPropertyNotes(false); qc.invalidateQueries({ queryKey: getGetPropertyQueryKey(id) }); } })}>Save</Button>
                        <Button size="sm" variant="ghost" title="Discard notes changes" className="h-7 text-xs" onClick={() => setIsEditingPropertyNotes(false)}>Cancel</Button>
                      </div>
                    </div>
                  ) : (
                    <p className="whitespace-pre-wrap text-sm" title={property.notes || undefined}>{property.notes || <span className="text-muted-foreground italic">No notes yet</span>}</p>
                  )}
                </div>
              </CardContent>
            </Card>

            <Card data-testid="property-call-dispatch-notes">
              <CardHeader>
                <CardTitle>Call and dispatch notes</CardTitle>
                <CardDescription>Rolling notes for this property. Older notes stay visible.</CardDescription>
              </CardHeader>
              <CardContent>
                <CallDispatchNotesPanel customerId={(property as { customerId: number }).customerId} propertyId={Number(id)} />
              </CardContent>
            </Card>

            <Card data-testid="property-coverage-estimates">
              <CardHeader>
                <CardTitle>Product coverage</CardTitle>
                <CardDescription>
                  Fertilizer, seed, and chemical estimates from this property's lawn size
                  {coverageEstimates.data ? ` (${coverageEstimates.data.lawnSqft.toLocaleString()} sq ft, ${coverageEstimates.data.lawnSource})` : ''}.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                {coverageEstimates.isError && <p className="text-muted-foreground">Measure the lawn to estimate product needs.</p>}
                {(coverageEstimates.data?.products ?? []).length === 0 && !coverageEstimates.isError && (
                  <p className="text-muted-foreground">Add a coverage or application rate on fertilizer, seed, or chemical products to estimate this job.</p>
                )}
                {(coverageEstimates.data?.products ?? []).map(product => (
                  <div key={`${product.kind}-${product.id}`} className="rounded-md border p-2">
                    <p className="font-medium">{product.name}</p>
                    {product.error ? <p className="text-xs text-muted-foreground">{product.error}</p> : (
                      <p className="text-xs text-muted-foreground">
                        Needs {product.neededUsage != null ? `${product.neededUsage} ${product.usageUnit ?? ''}` : '—'}
                        {product.neededPurchase != null ? ` (${product.neededPurchase}${product.purchaseSize != null ? ` × ${product.purchaseSize}` : ''} ${product.purchaseUnit ?? 'purchase units'})` : ''}
                        {product.remainingSqft != null ? ` · on hand covers ${Math.round(product.remainingSqft).toLocaleString()} sq ft` : ''}
                        {product.treatedSqft != null ? ` · treated ${Math.round(product.treatedSqft).toLocaleString()} sq ft` : ''}
                        {product.reorder ? ` · Reorder: ${product.reorderReason ?? 'stock is low'}` : ''}
                      </p>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Navigation className="w-5 h-5 text-primary" /> Geofence
                </CardTitle>
                  <CardDescription>Use the property address pin as the center to detect technician arrivals.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="w-full h-40 bg-muted/50 rounded-md border border-dashed flex items-center justify-center relative mb-4 overflow-hidden">
                  <svg width="100%" height="100%" className="absolute inset-0 opacity-10 pointer-events-none">
                    <defs>
                      <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse">
                        <path d="M 20 0 L 0 0 0 20" fill="none" stroke="currentColor" strokeWidth="1" />
                      </pattern>
                    </defs>
                    <rect width="100%" height="100%" fill="url(#grid)" />
                  </svg>
                  {geoInput.lat && geoInput.lng ? (
                    <div className="flex flex-col items-center z-10">
                      <div className="w-20 h-20 rounded-full bg-primary/20 border-2 border-primary/40 flex items-center justify-center">
                        <div className="w-3 h-3 bg-primary rounded-full" />
                      </div>
                      <span className="mt-2 font-mono text-xs text-muted-foreground bg-background px-2 py-0.5 rounded border shadow-sm" title={`Geofence center: ${Number(geoInput.lat).toFixed(6)}, ${Number(geoInput.lng).toFixed(6)} — radius: ${geoInput.radius || defaultGeofenceRadius}${defaultGeofenceUnit}`}>
                        {Number(geoInput.lat).toFixed(4)}, {Number(geoInput.lng).toFixed(4)} · {geoInput.radius || defaultGeofenceRadius}{defaultGeofenceUnit}
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center text-muted-foreground z-10">
                      <MapPin className="w-8 h-8 mb-1 opacity-40" />
                      <span className="text-sm">No pin set</span>
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-3 mb-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">Latitude</label>
                    <Input title="Latitude of the geofence center pin" placeholder="34.0522" value={geoInput.lat} onChange={e => setGeoInput(g => ({ ...g, lat: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">Longitude</label>
                    <Input title="Longitude of the geofence center pin" placeholder="-118.2437" value={geoInput.lng} onChange={e => setGeoInput(g => ({ ...g, lng: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">Radius ({defaultGeofenceUnit})</label>
                    <Input type="number" title={`Geofence radius in ${defaultGeofenceUnit === 'ft' ? 'feet' : 'meters'} — technicians inside this circle are considered on-site`} placeholder={String(defaultGeofenceRadius)} value={geoInput.radius} onChange={e => setGeoInput(g => ({ ...g, radius: e.target.value }))} />
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={usePropertyPinForGeofence}
                  disabled={property.lat == null || property.lng == null || updateGeofence.isPending}
                  className="w-full mb-3"
                  title={property.lat == null || property.lng == null ? 'Set the property address pin before centering the geofence' : 'Copy the saved property address coordinates into the geofence center'}
                >
                  <MapPin className="w-4 h-4 mr-2" /> Use & Save Property Address Pin
                </Button>
                <Button onClick={handleSaveGeofence} disabled={updateGeofence.isPending} className="w-full">
                  {updateGeofence.isPending ? 'Saving...' : 'Set Geofence Pin'}
                </Button>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ── Jobs tab ── */}
        <TabsContent value="jobs" className="focus-visible:outline-none">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Job History at This Property</CardTitle>
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setLocation(`/schedule?action=create&propertyId=${property.id}&customerId=${property.customerId}&address=${encodeURIComponent([property.address, property.city, property.state].filter(Boolean).join(', '))}`)}>
                <Plus className="w-3.5 h-3.5" /> Create Job
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              {serviceLogs.length > 0 && (
                <div className="border-b px-4 py-3">
                  <p className="text-sm font-medium">Service dates kept with this land</p>
                  <p className="text-xs text-muted-foreground mb-2">Completed service dates recorded on this property. Invoices and messages stay with the customer who received them.</p>
                  <ul className="space-y-1 text-sm">
                    {serviceLogs.map(log => (
                      <li key={log.id} className="flex justify-between gap-3">
                        <span>{log.serviceName}</span>
                        <span className="text-muted-foreground">{new Date(log.performedAt).toLocaleDateString()}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Title</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Scheduled</TableHead>
                    <TableHead>Assignee</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...(jobs ?? [])].sort((a, b) => new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime()).map(job => (
                    <TableRow key={job.id} className="hover:bg-muted/50 cursor-pointer" onClick={() => setLocation(`/schedule?jobId=${job.id}`)}>
                      <TableCell className="font-medium" title={job.title}>{job.title}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Badge className={`capitalize ${STATUS_COLORS[job.status] ?? ''}`} title={`Job status: ${job.status.replace(/_/g, ' ')}`}>
                            {job.status.replace(/_/g, ' ')}
                          </Badge>
                          {(job as any).invoiceStatus && (
                            <Badge variant="outline" className={`capitalize text-xs ${(job as any).invoiceStatus === 'paid' ? 'border-emerald-300 text-emerald-700' : (job as any).invoiceStatus === 'overdue' ? 'border-red-300 text-red-700' : 'border-amber-300 text-amber-700'}`} title={`Invoice status: ${(job as any).invoiceStatus}`}>
                              {(job as any).invoiceStatus}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground" title={new Date(job.scheduledAt).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}>
                        {new Date(job.scheduledAt).toLocaleDateString()}
                      </TableCell>
                      <TableCell className="text-sm" title={job.assigneeName ?? undefined}>{job.assigneeName ?? '-'}</TableCell>
                      <TableCell className="text-right font-medium" title={`Job total: $${(job.totalAmount ?? 0).toLocaleString()}`}>${(job.totalAmount ?? 0).toLocaleString()}</TableCell>
                    </TableRow>
                  ))}
                  {!jobs?.length && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center py-12 text-muted-foreground">
                        <Calendar className="w-8 h-8 mx-auto mb-2 opacity-30" />
                        <p className="mb-3">No jobs recorded at this property.</p>
                        <Button size="sm" variant="outline" onClick={() => setLocation(`/schedule?propertyId=${property.id}`)}>Schedule a Job</Button>
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Plans tab ── */}
        <TabsContent value="plans" className="focus-visible:outline-none">
          <Card>
            <CardHeader className="flex flex-row items-start justify-between gap-3">
              <div>
                <CardTitle>Service Plans</CardTitle>
                <CardDescription>All service plans associated with this property.</CardDescription>
              </div>
              <Button size="sm" variant="outline" className="gap-1.5 shrink-0" title="Create a new service plan for this property" onClick={() => setLocation(`/plans/new?propertyId=${id}&customerId=${property.customerId}`)}>
                <Plus className="w-3.5 h-3.5" /> Add Plan
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              {propertyPlans.length === 0 ? (
                <div className="py-8 text-center flex flex-col items-center gap-3">
                  <p className="text-sm text-muted-foreground">No service plans for this property.</p>
                  <Button size="sm" variant="outline" className="gap-1.5" title="Create a new service plan for this property" onClick={() => setLocation(`/plans/new?propertyId=${id}&customerId=${property.customerId}`)}>
                    <Plus className="w-3.5 h-3.5" /> Add Plan
                  </Button>
                </div>
              ) : (
                <div className="divide-y">
                  {propertyPlans.map(plan => (
                    <div
                      key={plan.id}
                      className="flex items-center justify-between gap-4 px-4 py-3 cursor-pointer hover:bg-muted/50"
                      onClick={() => setLocation(`/plans/${plan.id}`)}
                    >
                      <div className="flex-1 min-w-0">
                        <p className="font-medium truncate">{plan.templateName}</p>
                        <p className="text-xs text-muted-foreground">
                          {new Date(plan.startDate).toLocaleDateString()} – {new Date(plan.endDate).toLocaleDateString()} · ${plan.billingPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })} / {plan.billingCycle.replace(/_/g, ' ')}
                          {(plan as any).nextBillingDate && <> · <span className="text-amber-600">Next: {new Date((plan as any).nextBillingDate + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span></>}
                        </p>
                      </div>
                      {(plan as any).remainingVisits != null && (
                        <span className="text-xs text-muted-foreground shrink-0">{(plan as any).remainingVisits} visit{(plan as any).remainingVisits !== 1 ? 's' : ''} left</span>
                      )}
                      <Badge
                        variant="outline"
                        className={`capitalize shrink-0 ${plan.status === 'active' ? 'bg-emerald-50 text-emerald-700 border-emerald-300' : plan.status === 'cancelled' ? 'text-muted-foreground' : 'bg-amber-50 text-amber-700 border-amber-300'}`}
                      >
                        {plan.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Quotes tab ── */}
        <TabsContent value="quotes" className="focus-visible:outline-none">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Calculator className="w-5 h-5" /> Instant Quotes
              </CardTitle>
              <CardDescription>All generated quotes for this property. Click a link to share with the customer.</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Service</TableHead>
                    <TableHead>Area</TableHead>
                    <TableHead>Price</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Link</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(quotes ?? []).map((q: Quote) => (
                    <TableRow key={q.id}>
                      <TableCell className="font-medium" title={q.serviceName}>{q.serviceName}</TableCell>
                      <TableCell className="text-sm text-muted-foreground" title={q.totalAreaSqft ? `Area: ${q.totalAreaSqft.toLocaleString(undefined, { maximumFractionDigits: 0 })} sqft` : undefined}>
                        {q.totalAreaSqft ? `${q.totalAreaSqft.toLocaleString(undefined, { maximumFractionDigits: 0 })} sqft` : '—'}
                      </TableCell>
                      <TableCell className="font-medium" title={`Quote price: $${q.calculatedPrice.toFixed(2)}`}>${q.calculatedPrice.toFixed(2)}</TableCell>
                      <TableCell>
                        <Badge className={`capitalize ${QUOTE_STATUS_COLORS[q.status] ?? ''}`} title={`Quote status: ${q.status}`}>
                          {q.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground" title={new Date(q.createdAt).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}>
                        {new Date(q.createdAt).toLocaleDateString()}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center gap-1 justify-end">
                          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => copyQuoteLink(q.token)}>
                            <Copy className="w-3 h-3" />
                          </Button>
                          <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => openQuoteLink(q.token)}>
                            <ExternalLink className="w-3 h-3" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                  {!quotes?.length && (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center py-12 text-muted-foreground">
                        <Calculator className="w-8 h-8 mx-auto mb-2 opacity-30" />
                        No quotes generated yet.{' '}
                        <button
                          className="underline text-primary hover:opacity-80"
                          onClick={() => setActiveTab('quote')}
                        >
                          Open Quick Quote →
                        </button>
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Blueprints tab ── */}
        <TabsContent value="blueprints" className="focus-visible:outline-none">
          <Card>
            <CardHeader className="flex flex-row items-start justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <DraftingCompass className="w-5 h-5" /> Blueprints
                </CardTitle>
                <CardDescription>
                  Every canvas design created for this property, including archived ones. A blueprint is archived
                  automatically once its job is completed or its estimate is declined — it drops off the main
                  Blueprints list but stays here and remains fully reusable.
                </CardDescription>
              </div>
              <Button size="sm" variant="outline" title="Create a new irrigation or landscape blueprint for this property" className="gap-1.5 shrink-0" onClick={() => setLocation(`/blueprints/new?propertyId=${id}`)}>
                <Plus className="w-3.5 h-3.5" /> New Blueprint
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Mode</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Estimate</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(propertyBlueprints ?? []).map(bp => (
                    <TableRow
                      key={bp.id}
                      className="hover:bg-muted/50 cursor-pointer"
                      onClick={() => setLocation(`/blueprints/${bp.id}`)}
                    >
                      <TableCell className="font-medium" title={bp.name}>{bp.name}</TableCell>
                      <TableCell><Badge variant="outline" className="capitalize text-[10px]" title={`Blueprint mode: ${bp.mode}`}>{bp.mode}</Badge></TableCell>
                      <TableCell>
                        {bp.isArchived ? (
                          <Badge variant="outline" className="gap-1 text-[10px] text-muted-foreground">
                            <Archive className="w-2.5 h-2.5" /> Archived
                          </Badge>
                        ) : (
                          <Badge className="bg-emerald-500/10 text-emerald-700 border-transparent text-[10px]">Active</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground" title={new Date(bp.createdAt).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}>
                        {new Date(bp.createdAt).toLocaleDateString()}
                      </TableCell>
                      <TableCell className="text-right font-medium" title={bp.totalEstimate != null ? `Blueprint estimate: $${bp.totalEstimate.toLocaleString()}` : undefined}>
                        {bp.totalEstimate != null ? `${bp.totalEstimate.toLocaleString()}` : '—'}
                      </TableCell>
                      <TableCell className="text-right">
                        {bp.isArchived && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="gap-1.5 text-xs h-7"
                            title="Restore this blueprint from the archive"
                            disabled={updateBlueprint.isPending}
                            onClick={e => handleUnarchiveBlueprint(e, bp.id)}
                          >
                            <ArchiveRestore className="w-3 h-3" /> {updateBlueprint.isPending ? 'Restoring…' : 'Unarchive'}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                  {!propertyBlueprints?.length && (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center py-12 text-muted-foreground">
                        <DraftingCompass className="w-8 h-8 mx-auto mb-2 opacity-30" />
                        No blueprints created for this property yet.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Media tab ── */}
        <TabsContent value="media" className="focus-visible:outline-none">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Images className="w-5 h-5 text-primary" /> Property Photos & Videos
              </CardTitle>
              <CardDescription>
                Actual property photos and videos. Satellite and Google Maps images stay on the Satellite Map tab. Star a photo to set it as the cover image.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <MediaGallery
                entityType="property"
                entityId={id}
                media={propertyMedia ?? []}
                onMediaAdded={() => refetchPropertyMedia()}
                onMediaDeleted={() => refetchPropertyMedia()}
                allowCover={true}
                readOnly={!canManageJobs}
              />
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Ownership History tab ── */}
        <TabsContent value="history" className="focus-visible:outline-none">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Clock className="w-5 h-5" /> Ownership History
              </CardTitle>
              <CardDescription>
                Full record of every customer who has owned this property.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {ownershipLoading ? (
                <div className="text-center py-8 text-muted-foreground">Loading history...</div>
              ) : ownershipHistory.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  <Clock className="w-8 h-8 mx-auto mb-2 opacity-30" />
                  <p>No transfer history. This property has always been owned by{' '}
                    <button className="text-primary hover:underline" onClick={() => setLocation(`/customers/${property.customerId}`)}>
                      {property.customerName}
                    </button>.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-center gap-4 p-4 rounded-lg border border-primary/20 bg-primary/5">
                    <div className="w-2.5 h-2.5 rounded-full bg-primary shrink-0" />
                    <div className="flex-1">
                      <p className="font-medium">
                        <button className="text-primary hover:underline" onClick={() => setLocation(`/customers/${property.customerId}`)}>
                          {property.customerName}
                        </button>
                      </p>
                      <p className="text-xs text-muted-foreground">Current owner</p>
                    </div>
                    <Badge variant="secondary">Current</Badge>
                  </div>
                  {ownershipHistory.map(h => (
                    <div key={h.id} className="flex items-start gap-4 p-4 rounded-lg border bg-muted/30">
                      <ArrowRight className="w-4 h-4 text-muted-foreground mt-0.5 shrink-0" />
                      <div className="flex-1 space-y-1">
                        <div className="flex items-center gap-2 text-sm">
                          <button className="font-medium hover:text-primary hover:underline" title={`View ${h.previousCustomerName ?? 'Unknown'}`} onClick={() => setLocation(`/customers/${h.previousCustomerId}`)}>
                            {h.previousCustomerName ?? 'Unknown'}
                          </button>
                          <ArrowRight className="w-3 h-3 text-muted-foreground" />
                          <button className="font-medium hover:text-primary hover:underline" title={`View ${h.newCustomerName ?? 'Unknown'}`} onClick={() => setLocation(`/customers/${h.newCustomerId}`)}>
                            {h.newCustomerName ?? 'Unknown'}
                          </button>
                        </div>
                        {h.notes && <p className="text-xs text-muted-foreground" title={h.notes}>{h.notes}</p>}
                        <p className="text-xs text-muted-foreground" title={new Date(h.transferredAt).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}>
                          {new Date(h.transferredAt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Repairs tab ── */}
        <TabsContent value="repairs" className="focus-visible:outline-none space-y-4">
          {/* Summary cards */}
          {repairSummary && (
            <div className="grid grid-cols-3 gap-3">
              <Card>
                <CardContent className="pt-4 pb-3">
                  <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1"><DollarSign className="w-3.5 h-3.5" /> Total Spent</div>
                  <p className="text-2xl font-bold">${repairSummary.totalCost.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
                  <p className="text-xs text-muted-foreground">{repairSummary.count} repair{repairSummary.count !== 1 ? 's' : ''}</p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="pt-4 pb-3">
                  <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1"><TrendingUp className="w-3.5 h-3.5" /> Parts Cost</div>
                  <p className="text-2xl font-bold">${repairSummary.totalPartsCost.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
                  <p className="text-xs text-muted-foreground">Labor: ${repairSummary.totalLaborCost.toLocaleString(undefined, { minimumFractionDigits: 2 })}</p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="pt-4 pb-3">
                  <div className="flex items-center gap-2 text-muted-foreground text-xs mb-1"><BarChart3 className="w-3.5 h-3.5" /> This Year</div>
                  <p className="text-2xl font-bold">
                    ${(repairSummary.byYear?.find(y => y.year === new Date().getFullYear())?.totalCost ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    vs. ${(repairSummary.byYear?.find(y => y.year === new Date().getFullYear() - 1)?.totalCost ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2 })} last year
                  </p>
                </CardContent>
              </Card>
            </div>
          )}

          {/* Header with Log Repair button */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-medium">Repair History</h3>
              {repairLogs && repairLogs.length > 0 && <Badge variant="secondary" className="text-xs">{repairLogs.length}</Badge>}
              {repairFilterElementId && (
                <Badge variant="secondary" className="gap-1 text-xs cursor-pointer" onClick={() => setRepairFilterElementId(null)}>
                  Element: {repairFilterElementId} ✕
                </Badge>
              )}
            </div>
            <Button size="sm" title="Log a new irrigation system repair at this property" className="gap-1.5" onClick={() => { setRepairForm(EMPTY_REPAIR); setRepairDialogOpen(true); }}>
              <Plus className="w-3.5 h-3.5" /> Log Repair
            </Button>
          </div>

          {/* Repair log table */}
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Component</TableHead>
                  <TableHead>Replaced</TableHead>
                  <TableHead>With</TableHead>
                  <TableHead className="text-right">Cost</TableHead>
                  <TableHead className="w-8" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {(repairFilterElementId
                  ? repairLogs?.filter(r => r.elementId === repairFilterElementId)
                  : repairLogs
                )?.slice().sort((a, b) => new Date(b.performedAt).getTime() - new Date(a.performedAt).getTime()).map(r => (
                  <TableRow key={r.id} className="cursor-pointer hover:bg-muted/40" onClick={() => setRepairFilterElementId(r.elementId ?? null)}>
                    <TableCell className="text-sm" title={new Date(r.performedAt).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}>{new Date(r.performedAt).toLocaleDateString()}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className="capitalize text-xs" title={`Component type: ${r.componentType}`}>{r.componentType}</Badge>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground" title={r.replacedWhat ?? undefined}>{r.replacedWhat ?? '—'}</TableCell>
                    <TableCell className="text-sm" title={r.replacedWithName ? `Replaced with: ${r.replacedWithName}${r.nozzleBrand ? ` (${r.nozzleBrand})` : ''}` : undefined}>
                      {r.replacedWithName ?? '—'}
                      {r.nozzleBrand && <span className="text-xs text-muted-foreground ml-1">({r.nozzleBrand})</span>}
                    </TableCell>
                    <TableCell className="text-right font-medium text-sm" title={`Repair cost: $${r.totalCost.toFixed(2)}`}>${r.totalCost.toFixed(2)}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive disabled:opacity-40"
                        title="Delete this repair record"
                        disabled={deleteRepairLog.isPending}
                        onClick={e => {
                          e.stopPropagation();
                          deleteRepairLog.mutate({ id: r.id }, {
                            onSuccess: () => { toast.success('Repair log deleted'); refetchRepairLogs(); },
                            onError: () => toast.error('Failed to delete'),
                          });
                        }}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {!repairLogs?.length && (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center text-muted-foreground py-8">
                      No repairs logged yet. Click "Log Repair" to record the first one.
                    </TableCell>
                  </TableRow>
                )}
                {(repairLogs?.length ?? 0) > 1 && (
                  <TableRow className="bg-muted/30 font-semibold">
                    <TableCell colSpan={4} className="text-sm">Total</TableCell>
                    <TableCell className="text-right text-sm">${(repairLogs ?? []).reduce((s, r) => s + r.totalCost, 0).toFixed(2)}</TableCell>
                    <TableCell />
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </Card>
        </TabsContent>
      </Tabs>

      {/* ── Log Repair Dialog ── */}
      <Dialog open={repairDialogOpen} onOpenChange={setRepairDialogOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Wrench className="w-4 h-4" /> Log Irrigation Repair</DialogTitle>
            <DialogDescription>Record a repair or replacement made on this property's irrigation system.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1 col-span-2">
                <Label className="text-xs">Component Type</Label>
                <Select value={repairForm.componentType} onValueChange={v => setRepairForm(f => ({ ...f, componentType: v }))}>
                  <SelectTrigger className="h-9" title="Select the type of irrigation component that was repaired"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="sprinkler">Sprinkler Head</SelectItem>
                    <SelectItem value="valve">Valve / Valve Box</SelectItem>
                    <SelectItem value="controller">Controller</SelectItem>
                    <SelectItem value="pipe">Pipe / Lateral Line</SelectItem>
                    <SelectItem value="fitting">Fitting / Coupler</SelectItem>
                    <SelectItem value="backflow">Backflow Preventer</SelectItem>
                    <SelectItem value="wiring">Wiring</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1 col-span-2">
                <Label className="text-xs">What was replaced / repaired?</Label>
                <Input className="h-9" title="Describe what was repaired or replaced (e.g. broken rotor head, leaking valve body)" placeholder="e.g. Broken rotor head, leaking valve body" value={repairForm.replacedWhat} onChange={e => setRepairForm(f => ({ ...f, replacedWhat: e.target.value }))} />
              </div>
              <div className="space-y-1 col-span-2">
                <Label className="text-xs">Replaced with (name / model)</Label>
                <Input className="h-9" title="Name or model of the replacement part (e.g. Hunter PGP Ultra, Rain Bird 5000)" placeholder="e.g. Hunter PGP Ultra, Rain Bird 5000" value={repairForm.replacedWithName} onChange={e => setRepairForm(f => ({ ...f, replacedWithName: e.target.value }))} />
              </div>
            </div>
            {(repairForm.componentType === 'sprinkler') && (
              <div className="rounded-lg border p-3 space-y-3 bg-muted/20">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Nozzle Details (optional)</p>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label className="text-xs">Brand</Label>
                    <Input className="h-8" title="Nozzle manufacturer brand name" placeholder="Hunter, Rain Bird…" value={repairForm.nozzleBrand} onChange={e => setRepairForm(f => ({ ...f, nozzleBrand: e.target.value }))} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Type</Label>
                    <Select value={repairForm.nozzleType} onValueChange={v => setRepairForm(f => ({ ...f, nozzleType: v }))}>
                      <SelectTrigger className="h-8" title="Type of irrigation nozzle being replaced"><SelectValue placeholder="Type" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="rotor">Rotor</SelectItem>
                        <SelectItem value="popup">Popup / Fixed Spray</SelectItem>
                        <SelectItem value="drip">Drip</SelectItem>
                        <SelectItem value="bubbler">Bubbler</SelectItem>
                        <SelectItem value="other">Other</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">GPM</Label>
                    <Input type="number" step="0.01" className="h-8" title="Nozzle flow rate in gallons per minute" placeholder="0.00" value={repairForm.nozzleGpm} onChange={e => setRepairForm(f => ({ ...f, nozzleGpm: e.target.value }))} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Radius (ft)</Label>
                    <Input type="number" step="0.5" className="h-8" title="Nozzle spray radius in feet" placeholder="12" value={repairForm.nozzleRadiusFt} onChange={e => setRepairForm(f => ({ ...f, nozzleRadiusFt: e.target.value }))} />
                  </div>
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">Parts Cost ($)</Label>
                <Input type="number" step="0.01" min="0" title="Cost of parts used in this repair" className="h-9" placeholder="0.00" value={repairForm.partsCost} onChange={e => setRepairForm(f => ({ ...f, partsCost: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Labor Cost ($)</Label>
                <Input type="number" step="0.01" min="0" title="Labor cost for this repair" className="h-9" placeholder="0.00" value={repairForm.laborCost} onChange={e => setRepairForm(f => ({ ...f, laborCost: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Date Performed</Label>
                <Input type="date" title="Date the repair was performed" className="h-9" value={repairForm.performedAt} onChange={e => setRepairForm(f => ({ ...f, performedAt: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Performed By</Label>
                <Select value="" onValueChange={() => {}}>
                  <SelectTrigger className="h-9"><SelectValue placeholder="Any staff" /></SelectTrigger>
                  <SelectContent>
                    {allUsers?.map(u => <SelectItem key={u.id} value={String(u.id)}>{u.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1 col-span-2">
                <Label className="text-xs">Notes</Label>
                <Textarea className="text-sm" title="Additional notes about this repair" rows={2} placeholder="Describe what was done…" value={repairForm.notes} onChange={e => setRepairForm(f => ({ ...f, notes: e.target.value }))} />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" title="Discard this repair log entry" onClick={() => setRepairDialogOpen(false)}>Cancel</Button>
            <Button title="Save this irrigation repair record" disabled={createRepairLog.isPending} onClick={() => {
              createRepairLog.mutate({
                data: {
                  propertyId: id,
                  componentType: repairForm.componentType,
                  replacedWhat: repairForm.replacedWhat || undefined,
                  replacedWithName: repairForm.replacedWithName || undefined,
                  nozzleBrand: repairForm.nozzleBrand || undefined,
                  nozzleType: repairForm.nozzleType || undefined,
                  nozzleGpm: repairForm.nozzleGpm ? Number(repairForm.nozzleGpm) : undefined,
                  nozzleRadiusFt: repairForm.nozzleRadiusFt ? Number(repairForm.nozzleRadiusFt) : undefined,
                  partsCost: Number(repairForm.partsCost) || 0,
                  laborCost: Number(repairForm.laborCost) || 0,
                  notes: repairForm.notes || undefined,
                  performedAt: repairForm.performedAt ? new Date(repairForm.performedAt).toISOString() : new Date().toISOString(),
                },
              }, {
                onSuccess: () => {
                  toast.success('Repair logged');
                  setRepairDialogOpen(false);
                  setRepairForm(EMPTY_REPAIR);
                  refetchRepairLogs();
                  qc.invalidateQueries({ queryKey: getGetRepairLogSummaryQueryKey({ propertyId: id } as Parameters<typeof useGetRepairLogSummary>[0]) });
                },
                onError: () => toast.error('Failed to log repair'),
              });
            }}>
              {createRepairLog.isPending ? 'Saving…' : 'Log Repair'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={archiveDialogOpen} onOpenChange={setArchiveDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{((property as any).isArchived || (property as any).archivedAt) ? 'Restore property?' : 'Archive property?'}</DialogTitle>
            <DialogDescription>
              {((property as any).isArchived || (property as any).archivedAt)
                ? `Restore ${property.address} and make it active again?`
                : `Archive ${property.address}? Measurements, notes, and service history stay on the record. It leaves active property lists until someone restores it or transfers it to a new customer.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={recordActionBusy} onClick={() => setArchiveDialogOpen(false)}>Cancel</Button>
            <Button disabled={recordActionBusy} onClick={handleArchiveProperty}>{recordActionBusy ? 'Saving…' : ((property as any).isArchived || (property as any).archivedAt) ? 'Unarchive Property' : 'Archive Property'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Permanently delete property?</DialogTitle>
            <DialogDescription>This permanently deletes {property.address} and may remove related records. This cannot be undone.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={recordActionBusy} onClick={() => setDeleteDialogOpen(false)}>Cancel</Button>
            <Button variant="destructive" disabled={recordActionBusy} onClick={handleDeleteProperty}>{recordActionBusy ? 'Deleting…' : 'Permanently Delete'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Property Sheet */}
      <Sheet open={editing} onOpenChange={setEditing}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          <SheetHeader className="pb-4">
            <SheetTitle>Edit Property</SheetTitle>
            <SheetDescription>Update property details and address information.</SheetDescription>
          </SheetHeader>
          <div className="space-y-4 pb-6">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Nickname</label>
              <Input data-testid="input-property-nickname" title="Optional short name shown with the street address" value={form.nickname ?? ''} maxLength={80} onChange={e => setForm(f => ({ ...f, nickname: e.target.value }))} placeholder="Optional name, such as North pasture" />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Street Address <span className="text-destructive">*</span></label>
              <Input title="Property street address" value={form.address} onChange={e => setForm(f => ({ ...f, address: e.target.value }))} placeholder="123 Main St" />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-1 space-y-1.5">
                <label className="text-sm font-medium">City</label>
                <Input title="City" value={form.city} onChange={e => setForm(f => ({ ...f, city: e.target.value }))} placeholder="Los Angeles" />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">State</label>
                <Input title="2-letter state code" value={form.state} onChange={e => setForm(f => ({ ...f, state: e.target.value }))} placeholder="CA" maxLength={2} />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">ZIP</label>
                <Input title="ZIP / postal code" value={form.zip} onChange={e => setForm(f => ({ ...f, zip: e.target.value }))} placeholder="90210" />
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Property Type</label>
              <Select value={form.type} onValueChange={v => setForm(f => ({ ...f, type: v }))}>
                <SelectTrigger title="Property type (residential, commercial, etc.)"><SelectValue placeholder="Select type..." /></SelectTrigger>
                <SelectContent>
                  {['residential', 'commercial', 'hoa', 'industrial', 'other'].map(t => (
                    <SelectItem key={t} value={t} className="capitalize">{t}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Property Size</label>
              <div className="flex gap-2">
                <Input
                  type="number"
                  min="0"
                  step="any"
                  title="Total lot or service area size"
                  value={form.size}
                  onChange={e => setForm(f => ({ ...f, size: e.target.value }))}
                  placeholder="e.g. 5000"
                  className="flex-1"
                />
                <Select value={form.sizeUnit || 'sqft'} onValueChange={v => setForm(f => ({ ...f, sizeUnit: v }))}>
                  <SelectTrigger className="w-28" title="Unit of measurement for the property size"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="sqft">sqft</SelectItem>
                    <SelectItem value="acres">acres</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <p className="text-xs text-muted-foreground">Used to calculate chemical application rates per acre / per 1,000 sqft.</p>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Notes</label>
              <Textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="Gate code, access instructions, special notes..." className="min-h-[100px]" />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium flex items-center gap-1.5"><Tag className="w-3.5 h-3.5" /> Tags</label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {formTags.map(tag => {
                  const canonical = bizTags.find(item => tagMatchKey(item.name) === tagMatchKey(tag));
                  const label = canonical?.name ?? tag;
                  return (
                    <span key={label} className="inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full border"
                      style={canonical ? { backgroundColor: canonical.color + '22', borderColor: canonical.color + '66', color: canonical.color } : undefined}>
                      {canonical && <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: canonical.color }} />}
                      {label}
                      <button type="button" onClick={() => setFormTags(ts => canonical ? toggleLibraryTag(ts, canonical.name) : ts.filter(item => item !== tag))} className="ml-0.5 hover:opacity-70"><X className="w-3 h-3" /></button>
                    </span>
                  );
                })}
              </div>
              {bizTags.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {bizTags.filter(t => !libraryTagSelected(formTags, t.name)).map(t => (
                    <button key={t.id} type="button" title={`Add tag "${t.name}"`}
                      onClick={() => setFormTags(ts => toggleLibraryTag(ts, t.name))}
                      className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border border-dashed hover:border-solid transition-all"
                      style={{ borderColor: t.color + '88', color: t.color + 'cc' }}>
                      <Plus className="w-2.5 h-2.5" /> {t.name}
                    </button>
                  ))}
                  {bizTags.every(t => libraryTagSelected(formTags, t.name)) && <p className="text-xs text-muted-foreground">All tags applied</p>}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Add tags in Settings, under Tags, then pick them here.</p>
              )}
            </div>
            <Separator />
            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => setEditing(false)}>Cancel</Button>
              <Button onClick={handleSaveEdit} disabled={updateProperty.isPending} className="gap-2">
                <Save className="w-4 h-4" />
                {updateProperty.isPending ? 'Saving...' : 'Save Changes'}
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {/* Transfer Property Sheet */}
      <Sheet open={transferOpen} onOpenChange={setTransferOpen}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          <SheetHeader className="pb-4">
            <SheetTitle className="flex items-center gap-2">
              <GitMerge className="w-5 h-5" /> Transfer Property
            </SheetTitle>
            <SheetDescription>
              Measurements, drawings, notes, jobs, and estimates move with this property. Invoices and the previous customer’s messages stay on their account.
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-5 pb-6">
            <div className="rounded-lg border p-4 bg-muted/30 space-y-1">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Current Owner</p>
              <p className="font-semibold">{property.customerName}</p>
            </div>

            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <div className="flex-1 border-t" />
              <ArrowRight className="w-4 h-4 shrink-0" />
              <div className="flex-1 border-t" />
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Transfer To <span className="text-destructive">*</span></label>
              <Popover open={customerPickerOpen} onOpenChange={setCustomerPickerOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" role="combobox" className="w-full justify-between font-normal">
                    {selectedCustomer ? (
                      <span>
                        {selectedCustomer.name}
                        {selectedCustomer.company && <span className="text-muted-foreground ml-2">· {selectedCustomer.company}</span>}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">Search for a customer or lead...</span>
                    )}
                    <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-full p-0" align="start">
                  <Command shouldFilter={false}>
                    <CommandInput
                      placeholder="Search customers and leads..."
                      value={transferForm.customerSearch}
                      onValueChange={v => setTransferForm(f => ({ ...f, customerSearch: v }))}
                    />
                    <CommandEmpty>No customers or leads found.</CommandEmpty>
                    <CommandGroup className="max-h-60 overflow-y-auto">
                      {filteredCustomers.slice(0, 50).map(c => (
                        <CommandItem
                          key={c.id}
                          value={String(c.id)}
                          onSelect={() => {
                            setTransferForm(f => ({ ...f, newCustomerId: String(c.id), customerSearch: '' }));
                            setCustomerPickerOpen(false);
                          }}
                        >
                          <Check className={cn("mr-2 h-4 w-4", transferForm.newCustomerId === String(c.id) ? 'opacity-100' : 'opacity-0')} />
                          <div>
                            <div className="font-medium">{(c as { recordKind?: string }).recordKind === 'lead' ? `${c.name} (Lead)` : c.name}</div>
                            {c.company && <div className="text-xs text-muted-foreground">{c.company}</div>}
                          </div>
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Transfer Notes</label>
              <Textarea
                value={transferForm.notes}
                onChange={e => setTransferForm(f => ({ ...f, notes: e.target.value }))}
                placeholder="Reason for transfer, sale details, etc..."
                className="min-h-[80px]"
              />
            </div>

            <div className="flex gap-3 rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800 p-3">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <p className="text-xs text-amber-700 dark:text-amber-400">
                Scheduled visits move with the property. Invoices and messages stay with the previous customer.
              </p>
            </div>

            <Separator />
            <div className="flex gap-3 justify-end">
              <Button variant="outline" onClick={() => setTransferOpen(false)}>Cancel</Button>
              <Button
                onClick={handleTransfer}
                disabled={!transferForm.newCustomerId || transferProperty.isPending}
                className="gap-2"
              >
                <GitMerge className="w-4 h-4" />
                {transferProperty.isPending ? 'Transferring...' : 'Confirm Transfer'}
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Row({ label, value, href }: { label: string; value: string | null | undefined; href?: string }) {
  if (!value) return null;
  return (
    <div className="flex gap-2">
      <span className="text-muted-foreground min-w-[100px] shrink-0">{label}</span>
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline text-primary" title={`${label}: ${value}`}>{value}</a>
      ) : (
        <span className="font-medium" title={`${label}: ${value}`}>{value}</span>
      )}
    </div>
  );
}
