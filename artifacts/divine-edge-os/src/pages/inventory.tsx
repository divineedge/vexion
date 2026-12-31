import React, { useState, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import {
  useListInventoryItems, getListInventoryItemsQueryKey,
  useGetInventoryItem, getGetInventoryItemQueryKey,
  useGetInventorySummary, getGetInventorySummaryQueryKey,
  useCreateInventoryItem, useUpdateInventoryItem, useDeleteInventoryItem,
  useAdjustInventoryStock,
  useGetTenantSettings, getGetTenantSettingsQueryKey,
  useListInventoryLocations, getListInventoryLocationsQueryKey,
  useCreateInventoryLocation, useUpdateInventoryLocation, useDeleteInventoryLocation,
  useGetLocationStock, getGetLocationStockQueryKey,
  useTransferInventoryStock,
  useAdjustLocationStock,
  useGetInventoryItemByLocation, getGetInventoryItemByLocationQueryKey,
  useListInventoryTypes, getListInventoryTypesQueryKey, getListInventoryTypesQueryOptions,
  useListInventorySizes, getListInventorySizesQueryKey, getListInventorySizesQueryOptions,
  useListInventoryMaterials, getListInventoryMaterialsQueryKey,
  useListInventoryScheduleRatings, getListInventoryScheduleRatingsQueryKey,
  useCreateInventoryType,
  useCreateInventorySize,
  useListVendors, getListVendorsQueryKey,
  useUpdateTenantSettings,
  useDuplicateInventoryItems,
  useListChemicalProducts, getListChemicalProductsQueryKey,
  useUpdateChemicalProduct,
  customFetch,
} from '@workspace/api-client-react';
import type { InventoryItem, InventoryLocation, InventorySize, InventoryType } from '@workspace/api-client-react';
import { useAuth } from '@/contexts/AuthContext';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { isFromPickerPortal } from '@/components/shared/SearchableCombobox';
import { CreatableOptionMenu } from '@/components/inventory/CreatableOptionMenu';
import { Separator } from '@/components/ui/separator';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from 'sonner';
import { ImportExportControls } from '@/components/data-io/ImportExportControls';
import {
  Search, Plus, AlertTriangle, Package, DollarSign, Edit, Trash2,
  TrendingUp, ArrowRight, Eye, EyeOff, PlusCircle, MinusCircle,
  Warehouse, Truck, ArrowLeftRight, MapPin, Building2,
  PackageSearch, Copy, Settings,
} from 'lucide-react';
import { InventoryGroupingCard } from '@/components/inventory/InventoryGroupingCard';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useDebounce } from '@/hooks/use-debounce';
import { inventoryLocationError, removeInventoryLocation, upsertInventoryLocation } from '@/lib/inventoryLocations';
import { groupInventoryItems, type InventoryGroupBy } from '@/lib/inventoryGrouping';
import { MATERIAL_PRESETS, SCHEDULE_PRESETS } from '@/lib/inventoryIdentity';
import { categoryChoices, feetFromLength, formatInventoryQuantity, formatSizeCoverage, formatSizeLength, formatSizeVolume, inventoryListFigures, inventorySizeOptions, isInventoryKit, isPipeTypeName, namedId, onHandQuantityLabel, parseLinkedPartsDraft, parseReorderPoint, pipeSellPerFoot, readUsesDefaultMarkup, rewriteCategory, showsStockAlert, sizeIdAcrossTypes, unitForChemicalSize } from '@/lib/inventoryPartForm';
import { LinkedPartsEditor, type LinkRow } from '@/components/inventory/LinkedPartsEditor';
import { KitForm } from '@/components/inventory/KitForm';
import { serverErrorMessage } from '@/lib/serverError';
import { ShrinkageReport } from '@/components/inventory/ShrinkageReport';
import { InventoryReceiptsPanel } from '@/components/inventory/InventoryReceiptsPanel';
import { InventoryPhotoThumb } from '@/components/inventory/InventoryPhotoThumb';
import { InventoryPhotoField } from '@/components/inventory/InventoryPhotoField';

function ItemLocationSection({ inventoryItemId }: { inventoryItemId: number }) {
  const { data: locationStock } = useGetInventoryItemByLocation(inventoryItemId, {
    query: { queryKey: getGetInventoryItemByLocationQueryKey(inventoryItemId) },
  });
  if (!locationStock || locationStock.length === 0) return null;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide flex items-center gap-1.5">
        <MapPin className="w-3.5 h-3.5" /> Stock by Location
      </p>
      <div className="rounded-lg border divide-y text-sm">
        {locationStock.map(loc => (
          <div key={loc.id} className="flex items-center justify-between px-3 py-2">
            <div className="flex items-center gap-2 text-sm">
              {loc.locationName?.toLowerCase().includes('trailer')
                ? <Truck className="w-3.5 h-3.5 text-muted-foreground" />
                : <Warehouse className="w-3.5 h-3.5 text-muted-foreground" />}
              <span>{loc.locationName}</span>
            </div>
            <span className={`font-semibold ${loc.isLowStock ? 'text-destructive' : ''}`}>
              {loc.quantity} {loc.unit}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function LocationStockCard({
  location,
  canManage,
  onEditLocation,
  onDeleteLocation,
  onViewItem,
  onAdjust,
  onTransfer,
}: {
  location: InventoryLocation;
  canManage: boolean;
  onEditLocation: () => void;
  onDeleteLocation: () => void;
  onViewItem: (id: number) => void;
  onAdjust: (itemId: number, itemName: string) => void;
  onTransfer: () => void;
}) {
  const { data: stock, isLoading } = useGetLocationStock(location.id, {
    query: { queryKey: getGetLocationStockQueryKey(location.id) },
  });
  const lowCount = (stock ?? []).filter(s => s.isLowStock).length;

  return (
    <Card className={lowCount > 0 ? 'border-destructive/30' : ''}>
      <CardContent className="p-0">
        <div className="p-4 border-b flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold text-sm">
            {location.type === 'trailer'
              ? <Truck className="w-4 h-4 text-muted-foreground" />
              : location.type === 'warehouse'
                ? <Warehouse className="w-4 h-4 text-muted-foreground" />
                : <MapPin className="w-4 h-4 text-muted-foreground" />
            }
            {location.name}
            {!location.isActive && <Badge variant="outline" className="text-[10px]">Inactive</Badge>}
            {lowCount > 0 && (
              <Badge variant="destructive" className="text-[10px] gap-1">
                <AlertTriangle className="w-3 h-3" /> {lowCount} low
              </Badge>
            )}
            {stock && stock.length > 0 && (
              <span className="text-xs font-normal text-muted-foreground">({stock.length} item{stock.length !== 1 ? 's' : ''})</span>
            )}
          </div>
          {canManage && (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" className="gap-1 text-xs h-7"
                title={`Transfer stock to ${location.name}`} onClick={onTransfer}>
                <ArrowLeftRight className="w-3 h-3" /> Transfer
              </Button>
              <Button size="sm" variant="ghost" className="gap-1 text-xs h-7"
                title="Edit location" data-testid={`button-edit-location-${location.id}`} onClick={onEditLocation}>
                <Edit className="w-3 h-3" /> Edit
              </Button>
              <Button size="sm" variant="ghost" className="gap-1 text-xs h-7 text-destructive"
                title="Delete location" data-testid={`button-delete-location-${location.id}`} onClick={onDeleteLocation}>
                <Trash2 className="w-3 h-3" /> Delete
              </Button>
            </div>
          )}
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Item</TableHead>
              <TableHead>SKU</TableHead>
              <TableHead className="text-right">Qty Here</TableHead>
              <TableHead className="text-right">Reorder At</TableHead>
              <TableHead className="text-right">Sell Price</TableHead>
              <TableHead className="w-[120px]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={6} className="text-center py-6 text-muted-foreground">Loading…</TableCell></TableRow>
            ) : !stock || stock.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center py-6 text-muted-foreground">
                  No stock at this location. Use Transfer to move items here.
                </TableCell>
              </TableRow>
            ) : stock.map(entry => (
              <TableRow key={entry.id} className={entry.isLowStock ? 'bg-destructive/5' : ''}>
                <TableCell className="font-medium">
                  <div className="flex items-center gap-1.5">
                    {entry.isLowStock && <AlertTriangle className="w-3.5 h-3.5 text-destructive shrink-0" />}
                    {entry.itemName}
                  </div>
                </TableCell>
                <TableCell className="font-mono text-xs text-muted-foreground">{entry.itemSku}</TableCell>
                <TableCell className="text-right">
                  <span className={`font-bold ${entry.isLowStock ? 'text-destructive' : ''}`}>{entry.quantity}</span>
                  {entry.unit && <span className="text-xs text-muted-foreground ml-1">{entry.unit}</span>}
                  {entry.isLowStock && <Badge variant="destructive" className="ml-2 text-[10px]">Low</Badge>}
                </TableCell>
                <TableCell className="text-right text-muted-foreground">{entry.reorderPoint}</TableCell>
                <TableCell className="text-right">${(entry.unitPrice ?? 0).toFixed(2)}</TableCell>
                <TableCell className="text-right">
                  <div className="flex items-center justify-end gap-1">
                    {canManage && (
                      <Button size="sm" variant="ghost" className="h-7 px-2 text-xs gap-1"
                        title="Adjust quantity at this location"
                        onClick={() => onAdjust(entry.inventoryItemId, entry.itemName ?? '')}>
                        <PlusCircle className="w-3.5 h-3.5" />
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs"
                      onClick={() => onViewItem(entry.inventoryItemId)}>
                      View
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

type ItemForm = {
  name: string;
  sku: string;
  description: string;
  category: string;
  typeId: string;
  sizeId: string;
  material: string;
  scheduleRating: string;
  costPrice: string;
  markupPct: string;
  quantity: string;
  reorderPoint: string;
  unit: string;
  lengthReceived: string;
  pricePerFoot: string;
  availableForBlueprint: boolean;
  commissionPct: string;
  vendorId: string;
  stockAlerts: boolean;
  sprayProductId: string;
  linkQuantity: string;
  links: LinkRow[];
  linkCostOverride: string;
  purchaseSize: string;
  purchaseUnit: string;
  usageUnit: string;
  coverageAmount: string;
  coverageUnit: string;
  applicationRate: string;
  applicationRateUnit: string;
  applicationRateArea: string;
  photoUrl: string | null;
  photoPreview: string | null;
};

const EMPTY_FORM: ItemForm = {
  name: '', sku: '', description: '', category: '', typeId: '', sizeId: '', material: '', scheduleRating: '',
  costPrice: '', markupPct: '', quantity: '0', reorderPoint: '5', unit: 'each',
  lengthReceived: '', pricePerFoot: '',
  availableForBlueprint: false, commissionPct: '', vendorId: '', stockAlerts: true, sprayProductId: '',
  linkQuantity: '', links: [], linkCostOverride: '',
  purchaseSize: '', purchaseUnit: 'gal', usageUnit: '', coverageAmount: '', coverageUnit: 'sqft',
  applicationRate: '', applicationRateUnit: 'oz', applicationRateArea: '1000',
  photoUrl: null, photoPreview: null,
};

export default function InventoryPage() {
  const [, setLocation] = useLocation();
  const { user, isTechnician, isOwner, isManager, isDepartmentManager, isCrewManager, canManageOffice } = useAuth();
  const canManage = !isTechnician;
  const isAdmin = isOwner || isManager || isDepartmentManager || isCrewManager || canManageOffice;
  const qc = useQueryClient();

  const [search, setSearch] = useState('');
  const [catalogFilter, setCatalogFilter] = useState<'all' | 'kit' | 'part'>('all');
  const [kitDraft, setKitDraft] = useState<InventoryItem | 'new' | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const debouncedSearch = useDebounce(search, 300);
  const [typeFilter, setTypeFilter] = useState('');
  const [sizeFilter, setSizeFilter] = useState('');
  const [materialFilter, setMaterialFilter] = useState('');
  const [scheduleFilter, setScheduleFilter] = useState('');
  const [sortKey, setSortKey] = useState<'name' | 'sizeName' | 'material' | 'scheduleRating' | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [sheetMode, setSheetMode] = useState<'create' | 'edit' | 'view' | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [form, setForm] = useState<ItemForm>(EMPTY_FORM);
  const [sellPreview, setSellPreview] = useState<number | null>(null);

  // Locations
  const [activeTab, setActiveTab] = useState<'all' | 'by-location' | 'by-location-overview' | 'shrinkage'>('all');
  const [selectedLocationId, setSelectedLocationId] = useState<number | 'all'>('all');
  const [locDialogOpen, setLocDialogOpen] = useState(false);
  const [locForm, setLocForm] = useState({ name: '', description: '', type: 'warehouse' as 'warehouse' | 'trailer' | 'other', isActive: true });
  const [editingLocId, setEditingLocId] = useState<number | null>(null);
  const [deleteLocTarget, setDeleteLocTarget] = useState<InventoryLocation | null>(null);
  const [deleteLocError, setDeleteLocError] = useState('');

  // Transfer dialog
  const [transferDialogOpen, setTransferDialogOpen] = useState(false);
  // 'main_stock' is a UI sentinel for "from main warehouse" — mapped to undefined/null on submit
  const [transferForm, setTransferForm] = useState({ inventoryItemId: '', fromLocationId: 'main_stock', toLocationId: '', quantity: '1', reason: '' });

  // Stock adjustment dialog (global)
  const [adjustDialogOpen, setAdjustDialogOpen] = useState(false);
  const [adjustItemId, setAdjustItemId] = useState<number | null>(null);
  const [adjustItemName, setAdjustItemName] = useState('');
  const [adjustIsKit, setAdjustIsKit] = useState(false);
  const [adjustDelta, setAdjustDelta] = useState('');
  const [adjustReason, setAdjustReason] = useState('');

  // Per-location stock adjustment dialog
  const [locAdjustDialogOpen, setLocAdjustDialogOpen] = useState(false);
  const [locAdjustLocationId, setLocAdjustLocationId] = useState<number | null>(null);
  const [locAdjustItemId, setLocAdjustItemId] = useState<number | null>(null);
  const [locAdjustItemName, setLocAdjustItemName] = useState('');
  const [locAdjustLocationName, setLocAdjustLocationName] = useState('');
  const [locAdjustDelta, setLocAdjustDelta] = useState('');
  const [locAdjustReason, setLocAdjustReason] = useState('');

  const [draftCategories, setDraftCategories] = useState<string[]>([]);
  const [duplicateChoice, setDuplicateChoice] = useState<{ ids: number[]; shareStock: boolean } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const { data: settings } = useGetTenantSettings({ query: { queryKey: getGetTenantSettingsQueryKey() } });
  const defaultMarkupPct = settings?.defaultMarkupPct ?? 20;
  const showCostPriceToTech = settings?.showCostPriceToTech ?? false;
  const canSeeCost = !isTechnician || showCostPriceToTech;

  const adjustStock = useAdjustInventoryStock();
  const adjustLocationStockMutation = useAdjustLocationStock();

  // Location hooks
  const locationQueryKey = getListInventoryLocationsQueryKey();
  const { data: locations } = useListInventoryLocations({
    query: { queryKey: locationQueryKey },
    request: { cache: 'no-store' },
  });
  const createLocation = useCreateInventoryLocation();
  const updateLocation = useUpdateInventoryLocation();
  const deleteLocation = useDeleteInventoryLocation();
  const transferStock = useTransferInventoryStock();
  const { data: locationStock } = useGetLocationStock(
    typeof selectedLocationId === 'number' ? selectedLocationId : 0,
    { query: { enabled: typeof selectedLocationId === 'number', queryKey: getGetLocationStockQueryKey(typeof selectedLocationId === 'number' ? selectedLocationId : 0) } }
  );

  const openLocationEditor = (location: InventoryLocation | null) => {
    setEditingLocId(location?.id ?? null);
    setLocForm({
      name: location?.name ?? '',
      description: location?.description ?? '',
      type: (location?.type ?? 'warehouse') as typeof locForm.type,
      isActive: location?.isActive ?? true,
    });
    setLocDialogOpen(true);
  };

  const handleSaveLocation = () => {
    if (!locForm.name.trim()) { toast.error('Location name is required'); return; }
    const data = { ...locForm, name: locForm.name.trim(), description: locForm.description.trim() };
    if (editingLocId) {
      updateLocation.mutate({ id: editingLocId, data }, {
        onSuccess: (updated) => {
          toast.success('Location updated');
          qc.setQueryData(locationQueryKey, (current: InventoryLocation[] | undefined) => upsertInventoryLocation(current, updated));
          void qc.invalidateQueries({ queryKey: locationQueryKey });
          setLocDialogOpen(false);
          setEditingLocId(null);
        },
        onError: (error: unknown) => toast.error(inventoryLocationError(error, 'Failed to update location')),
      });
    } else {
      createLocation.mutate({ data }, {
        onSuccess: (created) => {
          toast.success('Location created');
          qc.setQueryData(locationQueryKey, (current: InventoryLocation[] | undefined) => upsertInventoryLocation(current, created));
          void qc.invalidateQueries({ queryKey: locationQueryKey });
          setLocDialogOpen(false);
        },
        onError: (error: unknown) => toast.error(inventoryLocationError(error, 'Failed to create location')),
      });
    }
  };

  const askDeleteLocation = (location: InventoryLocation) => {
    setDeleteLocError('');
    setDeleteLocTarget(location);
  };

  const handleDeleteLocation = () => {
    if (!deleteLocTarget) return;
    const location = deleteLocTarget;
    deleteLocation.mutate({ id: location.id }, {
      onSuccess: () => {
        toast.success(`Deleted ${location.name}`);
        qc.setQueryData(locationQueryKey, (current: InventoryLocation[] | undefined) => removeInventoryLocation(current, location.id));
        void qc.invalidateQueries({ queryKey: locationQueryKey });
        void qc.invalidateQueries({ queryKey: getGetLocationStockQueryKey(location.id) });
        if (selectedLocationId === location.id) {
          setActiveTab('all');
          setSelectedLocationId('all');
        }
        if (editingLocId === location.id) {
          setLocDialogOpen(false);
          setEditingLocId(null);
        }
        setDeleteLocTarget(null);
        setDeleteLocError('');
      },
      onError: (error: unknown) => {
        const message = inventoryLocationError(error, 'Could not delete this location');
        setDeleteLocError(message);
        toast.error(message);
      },
    });
  };

  const handleTransfer = () => {
    const transferQuantity = Number(transferForm.quantity);
    if (!transferForm.inventoryItemId || !transferForm.toLocationId || !Number.isFinite(transferQuantity) || transferQuantity <= 0) {
      toast.error('Fill in all required transfer fields');
      return;
    }
    const fromLocId = transferForm.fromLocationId === 'main_stock' ? undefined : parseInt(transferForm.fromLocationId, 10);
    transferStock.mutate({
      data: {
        inventoryItemId: parseInt(transferForm.inventoryItemId, 10),
        fromLocationId: fromLocId,
        toLocationId: parseInt(transferForm.toLocationId, 10),
        quantity: transferQuantity,
        reason: transferForm.reason || undefined,
      }
    }, {
      onSuccess: () => {
        toast.success('Stock transferred');
        qc.invalidateQueries({ queryKey: getListInventoryLocationsQueryKey() });
        qc.invalidateQueries({ queryKey: getListInventoryItemsQueryKey() });
        setTransferDialogOpen(false);
        setTransferForm({ inventoryItemId: '', fromLocationId: 'main_stock', toLocationId: '', quantity: '1', reason: '' });
      },
      onError: (e: any) => toast.error(e?.message ?? 'Transfer failed'),
    });
  };

  const openAdjustDialog = (id: number, name: string) => {
    setAdjustItemId(id);
    setAdjustItemName(name);
    setAdjustDelta('');
    setAdjustReason('');
    setAdjustDialogOpen(true);
  };

  const openLocAdjustDialog = (locationId: number, locationName: string, itemId: number, itemName: string) => {
    setLocAdjustLocationId(locationId);
    setLocAdjustLocationName(locationName);
    setLocAdjustItemId(itemId);
    setLocAdjustItemName(itemName);
    setLocAdjustDelta('');
    setLocAdjustReason('');
    setLocAdjustDialogOpen(true);
  };

  const handleLocAdjustStock = () => {
    if (!locAdjustLocationId || !locAdjustItemId || !locAdjustDelta) { toast.error('Enter a quantity change'); return; }
    const delta = Number(locAdjustDelta);
    if (!Number.isFinite(delta) || delta === 0) { toast.error('Enter a non-zero quantity'); return; }
    adjustLocationStockMutation.mutate(
      { id: locAdjustLocationId, data: { inventoryItemId: locAdjustItemId, delta, reason: locAdjustReason || undefined } },
      {
        onSuccess: () => {
          toast.success(`Stock at ${locAdjustLocationName} adjusted by ${delta > 0 ? '+' : ''}${delta}`);
          qc.invalidateQueries({ queryKey: getGetLocationStockQueryKey(locAdjustLocationId) });
          qc.invalidateQueries({ queryKey: getListInventoryItemsQueryKey() });
          qc.invalidateQueries({ queryKey: getGetInventorySummaryQueryKey() });
          setLocAdjustDialogOpen(false);
        },
        onError: (e: any) => toast.error(e?.message ?? 'Failed to adjust stock'),
      }
    );
  };

  const handleAdjustStock = () => {
    if (!adjustItemId || !adjustDelta) { toast.error('Enter a quantity change'); return; }
    const delta = Number(adjustDelta);
    if (!Number.isFinite(delta) || delta === 0) { toast.error('Enter a non-zero quantity'); return; }
    adjustStock.mutate({ id: adjustItemId, data: { delta, reason: adjustReason || undefined } }, {
      onSuccess: () => {
        toast.success(adjustIsKit && delta < 0
          ? `Used ${Math.abs(delta)}. The tied parts were deducted.`
          : `Stock adjusted by ${delta > 0 ? '+' : ''}${delta}`);
        qc.invalidateQueries({ queryKey: getListInventoryItemsQueryKey() });
        qc.invalidateQueries({ queryKey: getGetInventorySummaryQueryKey() });
        if (selectedId === adjustItemId) qc.invalidateQueries({ queryKey: getGetInventoryItemQueryKey(adjustItemId) });
        setAdjustDialogOpen(false);
      },
      onError: (error: unknown) => toast.error(serverErrorMessage(error, 'Failed to adjust stock')),
    });
  };

  const { data: summary } = useGetInventorySummary({ query: { queryKey: getGetInventorySummaryQueryKey() } });
  const listParams = {
    q: debouncedSearch || undefined,
    typeId: typeFilter ? Number(typeFilter) : undefined,
    sizeId: sizeFilter ? Number(sizeFilter) : undefined,
    material: materialFilter || undefined,
    scheduleRating: scheduleFilter || undefined,
  };
  const { data: items, isLoading } = useListInventoryItems(
    listParams,
    { query: { queryKey: getListInventoryItemsQueryKey(listParams) } },
  );
  const { data: partTypes = [] } = useListInventoryTypes({ query: { queryKey: getListInventoryTypesQueryKey() } });
  const { data: partSizes = [] } = useListInventorySizes(undefined, { query: { queryKey: getListInventorySizesQueryKey() } });
  const updateSettings = useUpdateTenantSettings();
  const groupBy: InventoryGroupBy = settings?.inventoryGroupBy === 'size' || settings?.inventoryGroupBy === 'material' ? settings.inventoryGroupBy : 'type';
  const listedItems = useMemo(() => {
    const list = items ?? [];
    const filtered = catalogFilter === 'kit'
      ? list.filter(item => isInventoryKit(item))
      : catalogFilter === 'part'
        ? list.filter(item => !isInventoryKit(item))
        : list;
    if (!sortKey) return filtered;
    return [...filtered].sort((a, b) => {
      const left = String((sortKey === 'name' ? a.name : a[sortKey]) ?? '');
      const right = String((sortKey === 'name' ? b.name : b[sortKey]) ?? '');
      const compared = left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });
      return sortDir === 'asc' ? compared : -compared;
    });
  }, [items, catalogFilter, sortKey, sortDir]);
  const groupedItems = useMemo(() => groupInventoryItems(listedItems, groupBy), [listedItems, groupBy]);
  const visibleIds = listedItems.map(item => item.id);
  const listColumnCount = (canSeeCost ? 13 : 12) + (canManage ? 1 : 0);
  const sizeOptions = useMemo(() => inventorySizeOptions(partSizes).map(option => {
    const size = partSizes.find(row => String(row.id) === option.value);
    return {
      ...option,
      detail: [formatSizeVolume(size?.volumeAmount, size?.volumeUnit), formatSizeCoverage(size?.coverageAmount, size?.coverageUnit), formatSizeLength(size?.lengthAmount, size?.lengthUnit)].filter(Boolean).join(" · ") || null,
      volumeAmount: size?.volumeAmount ?? null,
      volumeUnit: size?.volumeUnit ?? null,
      coverageAmount: size?.coverageAmount ?? null,
      coverageUnit: size?.coverageUnit ?? null,
      lengthAmount: size?.lengthAmount ?? null,
      lengthUnit: size?.lengthUnit ?? null,
    };
  }), [partSizes]);
  const { data: storedCategories } = useQuery({
    queryKey: ['inventory-categories'],
    queryFn: () => customFetch<{ names: string[] }>('/api/inventory/categories'),
  });
  const { data: storedMaterials } = useListInventoryMaterials({ query: { queryKey: getListInventoryMaterialsQueryKey() } });
  const { data: storedScheduleRatings } = useListInventoryScheduleRatings({ query: { queryKey: getListInventoryScheduleRatingsQueryKey() } });
  const materialChoices = useMemo(() => {
    const names = new Set<string>([...MATERIAL_PRESETS, ...(storedMaterials?.names ?? [])]);
    return [...names];
  }, [storedMaterials]);
  const scheduleChoices = useMemo(() => {
    const names = new Set<string>([...SCHEDULE_PRESETS, ...(storedScheduleRatings?.names ?? [])]);
    return [...names];
  }, [storedScheduleRatings]);
  const toggleSort = (key: 'name' | 'sizeName' | 'material' | 'scheduleRating') => {
    if (sortKey === key) setSortDir(current => current === 'asc' ? 'desc' : 'asc');
    else {
      setSortKey(key);
      setSortDir('asc');
    }
  };
  const { data: selectedItem } = useGetInventoryItem(selectedId!, {
    query: { enabled: selectedId != null, queryKey: getGetInventoryItemQueryKey(selectedId!) },
  });
  const selectedFigures = selectedItem ? inventoryListFigures({
    costPrice: selectedItem.costPrice,
    pricePerFoot: selectedItem.pricePerFoot,
    unitPrice: selectedItem.unitPrice,
    markupPct: selectedItem.markupPct,
    defaultMarkupPct,
    usesDefaultMarkup: readUsesDefaultMarkup(selectedItem),
  }) : null;

  const createItem = useCreateInventoryItem();
  const duplicateInventory = useDuplicateInventoryItems();
  const updateItem = useUpdateInventoryItem();
  const deleteItem = useDeleteInventoryItem();
  const createType = useCreateInventoryType();
  const createSize = useCreateInventorySize();
  const { data: vendors = [] } = useListVendors({ query: { queryKey: getListVendorsQueryKey() } });
  const { data: sprayProducts = [] } = useListChemicalProducts({ query: { queryKey: getListChemicalProductsQueryKey(), enabled: canManage } });
  const updateSprayProduct = useUpdateChemicalProduct();
  const [sprayBaseline, setSprayBaseline] = useState<number | null>(null);

  const categoryOptions = useMemo(
    () => categoryChoices(
      [...(items ?? []).map(item => item.category ?? ''), ...(storedCategories?.names ?? [])],
      draftCategories,
      form.category,
    ),
    [items, storedCategories, draftCategories, form.category],
  );
  const selectedTypeName = partTypes.find(type => String(type.id) === form.typeId)?.name ?? '';
  const pipePart = isPipeTypeName(selectedTypeName);
  const pipeFootSell = pipePart ? pipeSellPerFoot(form.pricePerFoot, form.markupPct, defaultMarkupPct) : null;

  const rememberType = (created: InventoryType) => {
    qc.setQueryData(getListInventoryTypesQueryKey(), (current: InventoryType[] | undefined) => {
      const list = current ?? [];
      if (list.some(type => type.id === created.id)) return list;
      return [...list, created].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    });
  };

  const rememberSize = (created: InventorySize) => {
    qc.setQueryData(getListInventorySizesQueryKey(), (current: InventorySize[] | undefined) => {
      const list = current ?? [];
      if (list.some(size => size.id === created.id)) return list;
      return [...list, created];
    });
  };

  const errorStatus = (err: unknown) => (
    err && typeof err === 'object' && 'status' in err && typeof err.status === 'number' ? err.status : undefined
  );

  const addType = async (name: string) => {
    const existingId = namedId(partTypes, name);
    if (existingId != null) {
      const existingName = partTypes.find(type => type.id === existingId)?.name ?? name;
      setForm(current => ({ ...current, typeId: String(existingId), unit: isPipeTypeName(existingName) ? 'ft' : current.unit }));
      return;
    }
    try {
      const created = await createType.mutateAsync({ data: { name } });
      rememberType(created);
      setForm(current => ({ ...current, typeId: String(created.id), unit: isPipeTypeName(created.name) ? 'ft' : current.unit }));
      toast.success(`Added type ${created.name}`);
      void qc.invalidateQueries({ queryKey: getListInventorySizesQueryKey() });
    } catch (err) {
      if (errorStatus(err) === 409) {
        const fresh = await qc.fetchQuery(getListInventoryTypesQueryOptions()) as InventoryType[];
        const id = namedId(fresh, name);
        if (id != null) {
          rememberType(fresh.find(type => type.id === id)!);
          setForm(current => ({ ...current, typeId: String(id) }));
          return;
        }
      }
      toast.error('Could not add that type');
      throw err;
    }
  };

  const addSize = async (name: string) => {
    const typeId = Number(form.typeId);
    if (!typeId) { toast.error('Choose a type before adding a size'); throw new Error('Choose a type first'); }
    const existingId = namedId(partSizes, name);
    if (existingId != null) {
      setForm(current => ({ ...current, sizeId: String(existingId) }));
      return;
    }
    try {
      const created = await createSize.mutateAsync({ data: { typeId, name } });
      rememberSize(created);
      setForm(current => ({ ...current, sizeId: String(created.id) }));
      toast.success(`Added size ${created.name}`);
    } catch (err) {
      if (errorStatus(err) === 409) {
        const fresh = await qc.fetchQuery(getListInventorySizesQueryOptions()) as InventorySize[];
        const id = namedId(fresh, name);
        if (id != null) {
          const match = fresh.find(size => size.id === id);
          if (match) rememberSize(match);
          setForm(current => ({ ...current, sizeId: String(id) }));
          return;
        }
      }
      toast.error('Could not add that size');
      throw err;
    }
  };

  const refreshCatalog = () => {
    void qc.invalidateQueries({ queryKey: getListInventoryTypesQueryKey() });
    void qc.invalidateQueries({ queryKey: getListInventorySizesQueryKey() });
    void qc.invalidateQueries({ queryKey: getListInventoryItemsQueryKey() });
    void qc.invalidateQueries({ queryKey: getGetInventorySummaryQueryKey() });
    void qc.invalidateQueries({ queryKey: ['inventory-categories'] });
    if (selectedId) void qc.invalidateQueries({ queryKey: getGetInventoryItemQueryKey(selectedId) });
  };

  const requestError = (err: unknown, fallback: string) => {
    if (err && typeof err === 'object' && 'data' in err) {
      const data = (err as { data?: { error?: string } }).data;
      if (data?.error) return data.error;
    }
    return fallback;
  };

  const renameSize = async (value: string, next: { name: string; volumeAmount: number | null; volumeUnit: string | null; coverageAmount: number | null; coverageUnit: string | null; lengthAmount: number | null; lengthUnit: string | null }) => {
    try {
      const saved = await customFetch<{ name: string; updatedItems: number }>(`/api/inventory/sizes/${value}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: next.name,
          volumeAmount: next.volumeAmount,
          volumeUnit: next.volumeUnit,
          coverageAmount: next.coverageAmount,
          coverageUnit: next.coverageUnit,
          lengthAmount: next.lengthAmount,
          lengthUnit: next.lengthUnit,
        }),
      });
      toast.success(`Updated ${saved.name} on ${saved.updatedItems} item${saved.updatedItems === 1 ? '' : 's'}`);
      refreshCatalog();
    } catch (err) {
      toast.error(requestError(err, 'Could not update that size'));
      throw err;
    }
  };

  const mergeSize = async (source: string, keep: string) => {
    try {
      const saved = await customFetch<{ keptName: string; movedItems: number }>(`/api/inventory/sizes/${source}/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepId: Number(keep) }),
      });
      if (form.sizeId === source) setForm(current => ({ ...current, sizeId: keep }));
      if (sizeFilter === source) setSizeFilter(keep);
      toast.success(`Merged into ${saved.keptName}. Moved ${saved.movedItems} item${saved.movedItems === 1 ? '' : 's'}.`);
      refreshCatalog();
    } catch (err) {
      toast.error(requestError(err, 'Could not merge those sizes'));
      throw err;
    }
  };

  const deleteSize = async (source: string) => {
    try {
      const saved = await customFetch<{ name: string; clearedItems: number }>(`/api/inventory/sizes/${source}`, { method: 'DELETE' });
      if (form.sizeId === source) setForm(current => ({ ...current, sizeId: '' }));
      if (sizeFilter === source) setSizeFilter('');
      toast.success(saved.clearedItems
        ? `Deleted ${saved.name} and cleared it from ${saved.clearedItems} item${saved.clearedItems === 1 ? '' : 's'}`
        : `Deleted ${saved.name}`);
      refreshCatalog();
    } catch (err) {
      toast.error(requestError(err, 'Could not delete that size'));
      throw err;
    }
  };

  const renameType = async (value: string, next: { name: string }) => {
    try {
      const saved = await customFetch<{ name: string; updatedItems: number }>(`/api/inventory/types/${value}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: next.name }),
      });
      toast.success(`Updated ${saved.name} on ${saved.updatedItems} item${saved.updatedItems === 1 ? '' : 's'}`);
      refreshCatalog();
    } catch (err) {
      toast.error(requestError(err, 'Could not update that type'));
      throw err;
    }
  };

  const mergeType = async (source: string, keep: string) => {
    try {
      const saved = await customFetch<{ keptName: string; movedItems: number }>(`/api/inventory/types/${source}/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepId: Number(keep) }),
      });
      if (form.typeId === source) setForm(current => ({ ...current, typeId: keep }));
      if (typeFilter === source) setTypeFilter(keep);
      toast.success(`Merged into ${saved.keptName}. Moved ${saved.movedItems} item${saved.movedItems === 1 ? '' : 's'}.`);
      refreshCatalog();
    } catch (err) {
      toast.error(requestError(err, 'Could not merge those types'));
      throw err;
    }
  };

  const deleteType = async (source: string) => {
    try {
      const saved = await customFetch<{ name: string; clearedItems: number; removedSizes: number }>(`/api/inventory/types/${source}`, { method: 'DELETE' });
      if (form.typeId === source) setForm(current => ({ ...current, typeId: '', sizeId: '' }));
      if (typeFilter === source) setTypeFilter('');
      const cleared = saved.clearedItems
        ? ` Cleared it from ${saved.clearedItems} item${saved.clearedItems === 1 ? '' : 's'}.`
        : '';
      const sizes = saved.removedSizes
        ? ` Removed ${saved.removedSizes} size${saved.removedSizes === 1 ? '' : 's'} that belonged only to it.`
        : '';
      toast.success(`Deleted ${saved.name}.${cleared}${sizes}`);
      refreshCatalog();
    } catch (err) {
      toast.error(requestError(err, 'Could not delete that type'));
      throw err;
    }
  };

  const renameCategory = async (from: string, next: { name: string }) => {
    try {
      const saved = await customFetch<{ name: string; updatedItems: number }>('/api/inventory/categories/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: next.name }),
      });
      setForm(current => ({ ...current, category: rewriteCategory(current.category, from, saved.name) ?? '' }));
      setDraftCategories(current => current.map(name => rewriteCategory(name, from, saved.name) ?? '').filter(Boolean));
      toast.success(`Updated ${saved.name} on ${saved.updatedItems} item${saved.updatedItems === 1 ? '' : 's'}`);
      refreshCatalog();
    } catch (err) {
      toast.error(requestError(err, 'Could not update that category'));
      throw err;
    }
  };

  const mergeCategory = async (source: string, keep: string) => {
    try {
      const saved = await customFetch<{ name: string; movedItems: number }>('/api/inventory/categories/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source, keep }),
      });
      setForm(current => ({ ...current, category: rewriteCategory(current.category, source, saved.name) ?? '' }));
      setDraftCategories(current => current.map(name => rewriteCategory(name, source, saved.name) ?? '').filter(Boolean));
      toast.success(`Merged into ${saved.name}. Moved ${saved.movedItems} item${saved.movedItems === 1 ? '' : 's'}.`);
      refreshCatalog();
    } catch (err) {
      toast.error(requestError(err, 'Could not merge those categories'));
      throw err;
    }
  };

  const deleteCategory = async (name: string) => {
    try {
      const saved = await customFetch<{ name: string; clearedItems: number }>('/api/inventory/categories/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      setForm(current => ({ ...current, category: rewriteCategory(current.category, name, null) ?? '' }));
      setDraftCategories(current => current.map(value => rewriteCategory(value, name, null) ?? '').filter(Boolean));
      toast.success(saved.clearedItems
        ? `Deleted ${saved.name} and cleared it from ${saved.clearedItems} item${saved.clearedItems === 1 ? '' : 's'}`
        : `Deleted ${saved.name}`);
      refreshCatalog();
    } catch (err) {
      toast.error(requestError(err, 'Could not delete that category'));
      throw err;
    }
  };

  const addCategory = (name: string) => {
    const match = categoryOptions.find(option => option.toLowerCase() === name.trim().toLowerCase());
    const chosen = match ?? name.trim();
    if (!match) setDraftCategories(current => current.some(option => option.toLowerCase() === chosen.toLowerCase()) ? current : [...current, chosen]);
    setForm(current => ({ ...current, category: chosen }));
  };

  // Recompute sell preview whenever cost or markup changes in the form
  const updateSellPreview = (cost: string, markup: string) => {
    const c = parseFloat(cost);
    const m = parseFloat(markup || String(defaultMarkupPct));
    if (!isNaN(c) && !isNaN(m)) setSellPreview(c * (1 + m / 100));
    else setSellPreview(null);
  };

  const openCreate = () => {
    // Do NOT pre-fill markupPct — leave it blank so the placeholder shows the current
    // default and the server uses the live tenant default (avoids stale frontend value).
    setSprayBaseline(null);
    setForm({ ...EMPTY_FORM });
    setDraftCategories([]);
    setSellPreview(null);
    setSelectedId(null);
    setSheetMode('create');
  };

  const openView = (id: number) => {
    setSelectedId(id);
    setSheetMode('view');
  };

  const openEdit = (id: number) => {
    const item = items?.find(i => i.id === id);
    if (!item) return;
    const costVal = item.costPrice != null ? String(item.costPrice) : '';
    const explicitMarkup = readUsesDefaultMarkup(item) === false;
    const figures = inventoryListFigures({
      costPrice: item.costPrice,
      pricePerFoot: item.pricePerFoot,
      unitPrice: item.unitPrice,
      markupPct: item.markupPct,
      defaultMarkupPct,
      usesDefaultMarkup: readUsesDefaultMarkup(item),
    });
    const mPct = explicitMarkup || Math.abs(figures.markupPct - defaultMarkupPct) >= 0.001 ? String(figures.markupPct) : '';
    const linkedSpray = sprayProducts.find(product => product.inventoryItemId === id);
    setSprayBaseline(linkedSpray?.id ?? null);
    setForm({
      name: item.name,
      sku: item.sku,
      description: item.description ?? '',
      category: item.category ?? '',
      typeId: item.typeId != null ? String(item.typeId) : '',
      sizeId: item.sizeId != null ? String(item.sizeId) : '',
      material: item.material ?? '',
      scheduleRating: item.scheduleRating ?? '',
      costPrice: costVal,
      markupPct: mPct,
      quantity: String(item.quantity),
      reorderPoint: String(item.reorderPoint),
      unit: item.unit ?? 'each',
      lengthReceived: item.lengthReceived != null ? String(item.lengthReceived) : '',
      pricePerFoot: item.pricePerFoot != null ? String(item.pricePerFoot) : '',
      availableForBlueprint: item.availableForBlueprint ?? false,
      commissionPct: item.commissionPct != null ? String(item.commissionPct) : '',
      vendorId: item.vendorId != null ? String(item.vendorId) : '',
      stockAlerts: item.stockAlerts !== false,
      sprayProductId: linkedSpray ? String(linkedSpray.id) : '',
      linkQuantity: item.linkedParts ? String(item.linkedParts.quantity) : '',
      links: item.linkedParts?.components.map(component => ({
        key: `link-${component.inventoryItemId}`,
        inventoryItemId: component.inventoryItemId,
        quantity: String(component.quantity),
      })) ?? [],
      linkCostOverride: item.linkedParts?.costOverride != null ? String(item.linkedParts.costOverride) : '',
      purchaseSize: (item as InventoryItem & { purchaseSize?: number | null }).purchaseSize != null ? String((item as InventoryItem & { purchaseSize?: number | null }).purchaseSize) : '',
      purchaseUnit: (item as InventoryItem & { purchaseUnit?: string | null }).purchaseUnit ?? 'gal',
      usageUnit: (item as InventoryItem & { usageUnit?: string | null }).usageUnit ?? '',
      coverageAmount: (item as InventoryItem & { coverageAmount?: number | null }).coverageAmount != null ? String((item as InventoryItem & { coverageAmount?: number | null }).coverageAmount) : '',
      coverageUnit: (item as InventoryItem & { coverageUnit?: string | null }).coverageUnit ?? 'sqft',
      applicationRate: (item as InventoryItem & { applicationRate?: number | null }).applicationRate != null ? String((item as InventoryItem & { applicationRate?: number | null }).applicationRate) : '',
      applicationRateUnit: (item as InventoryItem & { applicationRateUnit?: string | null }).applicationRateUnit ?? 'oz',
      applicationRateArea: (item as InventoryItem & { applicationRateArea?: number | null }).applicationRateArea != null ? String((item as InventoryItem & { applicationRateArea?: number | null }).applicationRateArea) : '1000',
      photoUrl: (item as InventoryItem & { photoUrl?: string | null }).photoUrl ?? null,
      photoPreview: null,
    });
    setDraftCategories([]);
    updateSellPreview(costVal, mPct);
    setSelectedId(id);
    setSheetMode('edit');
  };

  const handleSave = () => {
    if (!form.name || !form.sku) { toast.error('Name and SKU are required'); return; }
    if (form.sizeId && !form.typeId) { toast.error('Choose a type before choosing a size'); return; }
    const length = form.lengthReceived.trim();
    const perFoot = form.pricePerFoot.trim();
    if (length && (!Number.isFinite(Number(length)) || Number(length) < 0)) { toast.error('Length received must be a non-negative number'); return; }
    if (perFoot && (!Number.isFinite(Number(perFoot)) || Number(perFoot) < 0)) { toast.error('Price per foot must be a non-negative number'); return; }
    const quantity = Number(form.quantity);
    if (!Number.isFinite(quantity) || quantity < 0) { toast.error('Quantity must be a non-negative number'); return; }
    const reorderPoint = parseReorderPoint(form.reorderPoint);
    if (reorderPoint === 'invalid') { toast.error('Reorder point must be a number, 0 or more'); return; }
    const linked = parseLinkedPartsDraft(form.linkQuantity, form.links, form.linkCostOverride);
    if (!linked.ok) { toast.error(linked.error); return; }
    const data = {
      name: form.name,
      sku: form.sku,
      description: form.description || undefined,
      category: form.category.trim(),
      typeId: form.typeId ? parseInt(form.typeId, 10) : null,
      sizeId: form.sizeId ? parseInt(form.sizeId, 10) : null,
      material: form.material.trim() || null,
      scheduleRating: form.scheduleRating.trim() || null,
      costPrice: parseFloat(form.costPrice) || 0,
      markupPct: form.markupPct.trim() === '' ? null : parseFloat(form.markupPct),
      quantity,
      reorderPoint,
      unit: pipePart ? 'ft' : (form.usageUnit || form.unit || 'each'),
      usageUnit: form.usageUnit || undefined,
      purchaseSize: form.purchaseSize ? Number(form.purchaseSize) : null,
      purchaseUnit: form.purchaseSize ? form.purchaseUnit : null,
      coverageAmount: form.coverageAmount ? Number(form.coverageAmount) : null,
      coverageUnit: form.coverageAmount ? form.coverageUnit : null,
      applicationRate: form.applicationRate ? Number(form.applicationRate) : null,
      applicationRateUnit: form.applicationRate ? form.applicationRateUnit : null,
      applicationRateArea: form.applicationRate ? Number(form.applicationRateArea || 1000) : null,
      applicationRateAreaUnit: form.applicationRate ? 'sqft' : null,
      taxInclusiveUnitCost: parseFloat(form.costPrice) || 0,
      lengthReceived: length ? Number(length) : null,
      pricePerFoot: perFoot ? Number(perFoot) : null,
      availableForBlueprint: form.availableForBlueprint,
      commissionPct: form.commissionPct ? parseFloat(form.commissionPct) : undefined,
      vendorId: form.vendorId ? parseInt(form.vendorId, 10) : null,
      stockAlerts: form.stockAlerts,
      catalogKind: linked.value ? 'kit' as const : 'part' as const,
      linkedParts: linked.value,
      photoUrl: form.photoUrl,
    };

    const syncSprayLink = async (itemId: number) => {
      const nextId = form.sprayProductId ? Number(form.sprayProductId) : null;
      if (sprayBaseline && sprayBaseline !== nextId) {
        const previous = sprayProducts.find(product => product.id === sprayBaseline);
        if (previous) await updateSprayProduct.mutateAsync({ id: previous.id, data: { name: previous.name, inventoryItemId: null } });
      }
      if (nextId && nextId !== sprayBaseline) {
        const product = sprayProducts.find(product => product.id === nextId);
        if (product) await updateSprayProduct.mutateAsync({ id: product.id, data: { name: product.name, inventoryItemId: itemId } });
      }
      qc.invalidateQueries({ queryKey: getListChemicalProductsQueryKey() });
    };

    if (sheetMode === 'create') {
      createItem.mutate({ data }, {
        onSuccess: item => {
          void syncSprayLink(item.id).catch(() => toast.error('Item was saved, but the spray product link was not'));
          toast.success('Item added');
          qc.invalidateQueries({ queryKey: getListInventoryItemsQueryKey() });
          qc.invalidateQueries({ queryKey: getGetInventorySummaryQueryKey() });
          setSheetMode(null);
        },
        onError: () => toast.error('Failed to add item'),
      });
    } else if (sheetMode === 'edit' && selectedId) {
      updateItem.mutate({ id: selectedId, data }, {
        onSuccess: () => {
          void syncSprayLink(selectedId).catch(() => toast.error('Item was saved, but the spray product link was not'));
          toast.success('Item updated');
          qc.invalidateQueries({ queryKey: getListInventoryItemsQueryKey() });
          qc.invalidateQueries({ queryKey: getGetInventoryItemQueryKey(selectedId) });
          qc.invalidateQueries({ queryKey: getGetInventorySummaryQueryKey() });
          setSheetMode(null);
        },
        onError: (error: unknown) => {
          const detail = error instanceof Error ? error.message.replace(/^HTTP \d+ [^:]+:\s*/, '') : '';
          toast.error(detail ? `Failed to update item. ${detail}` : 'Failed to update item');
        },
      });
    }
  };

  const askDuplicate = (ids: number[]) => {
    if (ids.length === 0) return;
    setDuplicateChoice({ ids, shareStock: false });
  };

  const duplicateIds = (ids: number[], shareStock: boolean) => {
    if (ids.length === 0) return;
    duplicateInventory.mutate({ data: { ids, shareStock } }, {
      onSuccess: (result) => {
        const count = result.items.length;
        const kind = shareStock ? 'shared-stock' : 'separate';
        toast.success(count === 1 ? `Created ${result.items[0]?.name ?? 'a copy'} as a ${kind} copy` : `Created ${count} ${kind} copies`);
        qc.invalidateQueries({ queryKey: getListInventoryItemsQueryKey() });
        qc.invalidateQueries({ queryKey: getGetInventorySummaryQueryKey() });
        setSelectedIds(current => current.filter(id => !ids.includes(id)));
        const created = result.items[0];
        if (count === 1 && created) {
          setSelectedId(created.id);
          setSheetMode('view');
          qc.invalidateQueries({ queryKey: getGetInventoryItemQueryKey(created.id) });
        }
      },
      onError: () => toast.error('Could not duplicate inventory'),
    });
  };

  const handleDelete = (id: number) => {
    deleteItem.mutate({ id }, {
      onSuccess: () => {
        toast.success('Item deleted');
        qc.invalidateQueries({ queryKey: getListInventoryItemsQueryKey() });
        qc.invalidateQueries({ queryKey: getGetInventorySummaryQueryKey() });
        setSheetMode(null);
      },
      onError: () => toast.error('Failed to delete item'),
    });
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Inventory</h1>
          <p className="text-muted-foreground mt-1">Manage parts, tools, and materials.</p>
        </div>
        <div className="flex items-center gap-2">
          <ImportExportControls
            entity="inventory"
            entityLabel="Inventory"
            exportQuery={{ q: search || undefined, ...(typeof selectedLocationId === 'number' ? { locationId: String(selectedLocationId) } : {}) }}
            onImportComplete={() => {
              qc.invalidateQueries({ queryKey: getListInventoryItemsQueryKey() });
              qc.invalidateQueries({ queryKey: getGetInventorySummaryQueryKey() });
              qc.invalidateQueries({ queryKey: getListInventoryTypesQueryKey() });
              qc.invalidateQueries({ queryKey: getListInventorySizesQueryKey() });
            }}
          />
          {canManage && (
            <Button variant="outline" title="Transfer stock between locations" className="gap-2" onClick={() => { setTransferDialogOpen(true); }}>
              <ArrowLeftRight className="w-4 h-4" /> Transfer
            </Button>
          )}
          {canManage && (
            <Button variant="outline" title="Add a kit with its own name and price, tied to parts" className="gap-2" data-testid="button-add-kit" onClick={() => setKitDraft('new')}>
              <Package className="w-4 h-4" /> Add Kit
            </Button>
          )}
          {canManageOffice && (
            <Button
              variant="outline"
              title="Inventory settings"
              aria-label="Inventory settings"
              className="gap-2"
              data-testid="button-inventory-settings"
              onClick={() => setSettingsOpen(true)}
            >
              <Settings className="w-4 h-4" /> Inventory settings
            </Button>
          )}
          {canManage && (
            <Button title="Add a new inventory item" className="gap-2" data-testid="button-add-inventory-item" onClick={openCreate}>
              <Plus className="w-4 h-4" /> Add Item
            </Button>
          )}
        </div>
      </div>

      <InventoryReceiptsPanel />

      {/* Location filter bar */}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          title="Show inventory across all locations"
          onClick={() => { setActiveTab('all'); setSelectedLocationId('all'); }}
          className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors ${activeTab === 'all' ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-muted border-border'}`}
        >
          All Items
        </button>
        {(locations?.length ?? 0) > 0 && (
          <button
            title="See stock quantities across all locations at a glance"
            onClick={() => { setActiveTab('by-location-overview'); setSelectedLocationId('all'); }}
            className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors flex items-center gap-1.5 ${activeTab === 'by-location-overview' ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-muted border-border'}`}
          >
            <Warehouse className="w-3 h-3" /> By Location
          </button>
        )}
        {locations?.map(loc => (
          <span key={loc.id} className="inline-flex items-center">
            <button
              data-testid={`location-chip-${loc.id}`}
              onClick={() => { setActiveTab('by-location'); setSelectedLocationId(loc.id); }}
              className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors flex items-center gap-1.5 ${activeTab === 'by-location' && typeof selectedLocationId === 'number' && selectedLocationId === loc.id ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-muted border-border'} ${!loc.isActive ? 'opacity-60' : ''}`}
            >
              {loc.type === 'trailer' ? <Truck className="w-3 h-3" /> : loc.type === 'warehouse' ? <Warehouse className="w-3 h-3" /> : <MapPin className="w-3 h-3" />}
              {loc.name}
              {!loc.isActive && <span className="text-[10px] uppercase tracking-wide">Inactive</span>}
            </button>
          </span>
        ))}
        {isAdmin && (
          <button
            title="Review inventory count variances and shrinkage loss"
            onClick={() => { setActiveTab('shrinkage'); setSelectedLocationId('all'); }}
            className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors flex items-center gap-1.5 ${activeTab === 'shrinkage' ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-muted border-border'}`}
          >
            <PackageSearch className="w-3 h-3" /> Shrinkage
          </button>
        )}
        {canManage && (
          <Button
            variant="ghost"
            size="sm"
            title="Add a new storage location (warehouse, trailer, vehicle)"
            className="h-8 px-2 text-xs text-muted-foreground gap-1"
            data-testid="button-add-location"
            onClick={() => openLocationEditor(null)}
          >
            <Plus className="w-3 h-3" /> Add Location
          </Button>
        )}
      </div>

      {/* KPI Cards */}
      {activeTab !== 'shrinkage' && <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardContent className="p-6 flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-muted-foreground">Total Value</p>
              <p className="text-3xl font-bold" title={`Total inventory value at sell price: $${(summary?.totalValue ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}>${(summary?.totalValue ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
            </div>
            <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary">
              <DollarSign className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-6 flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-muted-foreground">Total Items</p>
              <p className="text-3xl font-bold" title={`${summary?.totalItems ?? 0} distinct inventory items`}>{summary?.totalItems ?? 0}</p>
            </div>
            <div className="w-10 h-10 rounded-full bg-blue-500/10 flex items-center justify-center text-blue-500">
              <Package className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>
        <Card className={(summary?.lowStockCount ?? 0) > 0 ? 'border-destructive/50 bg-destructive/5' : ''}>
          <CardContent className="p-6 flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-destructive">Low Stock Alerts</p>
              <p className="text-3xl font-bold text-destructive" title={`${summary?.lowStockCount ?? 0} item${(summary?.lowStockCount ?? 0) !== 1 ? 's' : ''} at or below their reorder threshold`}>{summary?.lowStockCount ?? 0}</p>
            </div>
            <div className="w-10 h-10 rounded-full bg-destructive/10 flex items-center justify-center text-destructive">
              <AlertTriangle className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>
      </div>}

      {activeTab === 'shrinkage' && isAdmin && <ShrinkageReport />}

      {/* By-Location Overview — all locations at once */}
      {activeTab === 'by-location-overview' && (
        <div className="space-y-4">
          {!locations || locations.length === 0 ? (
            <Card><CardContent className="py-10 text-center text-muted-foreground">No locations defined yet. Use the Add Location button to create one.</CardContent></Card>
          ) : locations.map(loc => (
            <LocationStockCard
              key={loc.id}
              location={loc}
              canManage={canManage}
              onEditLocation={() => openLocationEditor(loc)}
              onDeleteLocation={() => askDeleteLocation(loc)}
              onViewItem={openView}
              onAdjust={(itemId, itemName) => openLocAdjustDialog(loc.id, loc.name, itemId, itemName)}
              onTransfer={() => { setTransferForm(f => ({ ...f, toLocationId: String(loc.id) })); setTransferDialogOpen(true); }}
            />
          ))}
        </div>
      )}

      {/* Single-Location Stock View */}
      {activeTab === 'by-location' && typeof selectedLocationId === 'number' && (
        <Card>
          <CardContent className="p-0">
            <div className="p-4 border-b flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-sm">
                {locations?.find(l => l.id === selectedLocationId)?.type === 'trailer'
                  ? <Truck className="w-4 h-4 text-muted-foreground" />
                  : <Warehouse className="w-4 h-4 text-muted-foreground" />
                }
                Stock at: {locations?.find(l => l.id === selectedLocationId)?.name}
              </div>
              <div className="flex items-center gap-2">
                {canManage && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1 text-xs"
                    title="Transfer stock to or from this location"
                    onClick={() => {
                      setTransferForm(f => ({ ...f, toLocationId: String(selectedLocationId) }));
                      setTransferDialogOpen(true);
                    }}
                  >
                    <ArrowLeftRight className="w-3 h-3" /> Transfer
                  </Button>
                )}
                {canManage && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1 text-xs"
                    title="Edit this location's name, type, description, or active status"
                    data-testid="button-edit-selected-location"
                    onClick={() => {
                      const loc = locations?.find(l => l.id === selectedLocationId);
                      if (loc) openLocationEditor(loc);
                    }}
                  >
                    <Edit className="w-3 h-3" /> Edit Location
                  </Button>
                )}
                {canManage && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1 text-xs text-destructive"
                    title="Delete this location when it has no stock or history"
                    data-testid="button-delete-selected-location"
                    onClick={() => {
                      const loc = locations?.find(l => l.id === selectedLocationId);
                      if (loc) askDeleteLocation(loc);
                    }}
                  >
                    <Trash2 className="w-3 h-3" /> Delete Location
                  </Button>
                )}
              </div>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Item</TableHead>
                  <TableHead>SKU</TableHead>
                  <TableHead className="text-right">Qty at Location</TableHead>
                  <TableHead className="text-right">Reorder At</TableHead>
                  <TableHead className="text-right">Sell Price</TableHead>
                  <TableHead className="w-[120px]" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {!locationStock || locationStock.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                      No stock assigned to this location. Use the Transfer button to move items here.
                    </TableCell>
                  </TableRow>
                ) : locationStock.map(entry => (
                  <TableRow
                    key={entry.id}
                    className={entry.isLowStock ? 'bg-destructive/5' : ''}
                  >
                    <TableCell className="font-medium" title={entry.itemName}>
                      <div className="flex items-center gap-1.5">
                        {entry.isLowStock && <AlertTriangle className="w-3.5 h-3.5 text-destructive shrink-0" />}
                        {entry.itemName}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground" title={entry.itemSku ? `SKU: ${entry.itemSku}` : undefined}>{entry.itemSku}</TableCell>
                    <TableCell className="text-right" title={`${entry.quantity} in stock at this location${entry.isLowStock ? ' — low stock' : ''}`}>
                      <span className={`font-bold ${entry.isLowStock ? 'text-destructive' : ''}`}>{entry.quantity}</span>
                      {entry.isLowStock && <Badge variant="destructive" className="ml-2 text-[10px]">Low</Badge>}
                    </TableCell>
                    <TableCell className="text-right text-muted-foreground" title={`Reorder at: ${entry.reorderPoint}`}>{entry.reorderPoint}</TableCell>
                    <TableCell className="text-right" title={`Sell price: $${(entry.unitPrice ?? 0).toFixed(2)}`}>${(entry.unitPrice ?? 0).toFixed(2)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        {canManage && (
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" title="Adjust quantity at this location"
                            onClick={() => openLocAdjustDialog(selectedLocationId, locations?.find(l => l.id === selectedLocationId)?.name ?? '', entry.inventoryItemId, entry.itemName ?? '')}>
                            <PlusCircle className="w-3.5 h-3.5" />
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => openView(entry.inventoryItemId)}>
                          View
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* All Items Table */}
      {activeTab === 'all' && <Card>
        <CardContent className="p-0">
          <div className="p-4 border-b flex items-center gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                title="Search inventory by SKU, name, type, size, material, or schedule"
                placeholder="Search by SKU, name, type, size, material, or schedule..."
                className="pl-9"
                data-testid="input-inventory-search"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </div>
            <div className="flex items-center rounded-md border p-1 bg-muted/50 gap-1" role="group" aria-label="Parts or kits">
              <Button type="button" size="sm" variant={catalogFilter === 'all' ? 'secondary' : 'ghost'} className="h-8 px-3 text-xs" data-testid="filter-catalog-all" onClick={() => setCatalogFilter('all')}>All</Button>
              <Button type="button" size="sm" variant={catalogFilter === 'part' ? 'secondary' : 'ghost'} className="h-8 px-3 text-xs" data-testid="filter-catalog-parts" onClick={() => setCatalogFilter('part')}>Parts</Button>
              <Button type="button" size="sm" variant={catalogFilter === 'kit' ? 'secondary' : 'ghost'} className="h-8 px-3 text-xs" data-testid="filter-catalog-kits" onClick={() => setCatalogFilter('kit')}>Kits</Button>
            </div>
            <Select
              value={typeFilter || '__all__'}
              onValueChange={value => setTypeFilter(value === '__all__' ? '' : value)}
            >
              <SelectTrigger className="w-[160px]" title="Filter the list by type" data-testid="select-filter-type">
                <SelectValue placeholder="All types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All types</SelectItem>
                {partTypes.map(type => <SelectItem key={type.id} value={String(type.id)}>{type.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select
              value={sizeFilter || '__all__'}
              onValueChange={value => setSizeFilter(value === '__all__' ? '' : value)}
            >
              <SelectTrigger className="w-[180px]" title="Filter the list by size" data-testid="select-filter-size">
                <SelectValue placeholder="All sizes" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All sizes</SelectItem>
                {sizeOptions.map(size => (
                  <SelectItem key={size.value} value={size.value}>{size.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={materialFilter || '__all__'}
              onValueChange={value => setMaterialFilter(value === '__all__' ? '' : value)}
            >
              <SelectTrigger className="w-[160px]" title="Filter the list by material" data-testid="select-filter-material">
                <SelectValue placeholder="All materials" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All materials</SelectItem>
                {materialChoices.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select
              value={scheduleFilter || '__all__'}
              onValueChange={value => setScheduleFilter(value === '__all__' ? '' : value)}
            >
              <SelectTrigger className="w-[180px]" title="Filter the list by schedule or rating" data-testid="select-filter-schedule">
                <SelectValue placeholder="All schedules" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All schedules</SelectItem>
                {scheduleChoices.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}
              </SelectContent>
            </Select>
            {canManageOffice && (
              <div className="flex items-center rounded-md border p-1 bg-muted/50 gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant={groupBy === 'type' ? 'secondary' : 'ghost'}
                  className="h-8 px-3 text-xs"
                  data-testid="button-organize-by-type"
                  title="Organize this list by type"
                  onClick={() => updateSettings.mutate({ data: { inventoryGroupBy: 'type' } }, {
                    onSuccess: () => qc.invalidateQueries({ queryKey: getGetTenantSettingsQueryKey() }),
                    onError: () => toast.error('Could not save the organize-by setting'),
                  })}
                >By type</Button>
                <Button
                  type="button"
                  size="sm"
                  variant={groupBy === 'size' ? 'secondary' : 'ghost'}
                  className="h-8 px-3 text-xs"
                  data-testid="button-organize-by-size"
                  title="Organize this list by size"
                  onClick={() => updateSettings.mutate({ data: { inventoryGroupBy: 'size' } }, {
                    onSuccess: () => qc.invalidateQueries({ queryKey: getGetTenantSettingsQueryKey() }),
                    onError: () => toast.error('Could not save the organize-by setting'),
                  })}
                >By size</Button>
                <Button
                  type="button"
                  size="sm"
                  variant={groupBy === 'material' ? 'secondary' : 'ghost'}
                  className="h-8 px-3 text-xs"
                  data-testid="button-organize-by-material"
                  title="Organize this list by material"
                  onClick={() => updateSettings.mutate({ data: { inventoryGroupBy: 'material' } }, {
                    onSuccess: () => qc.invalidateQueries({ queryKey: getGetTenantSettingsQueryKey() }),
                    onError: () => toast.error('Could not save the organize-by setting'),
                  })}
                >By material</Button>
              </div>
            )}
            {canManage && selectedIds.length > 0 && (
              <Button
                variant="outline"
                className="gap-2"
                title="Duplicate the selected items"
                data-testid="button-duplicate-selected"
                disabled={duplicateInventory.isPending}
                onClick={() => askDuplicate(selectedIds)}
              >
                <Copy className="w-4 h-4" /> Duplicate {selectedIds.length} selected
              </Button>
            )}
            {!canSeeCost && (
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <EyeOff className="w-3.5 h-3.5" /> Buy price hidden
              </div>
            )}
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                {canManage && (
                  <TableHead className="w-10">
                    <Checkbox
                      checked={visibleIds.length > 0 && visibleIds.every(id => selectedIds.includes(id))}
                      onCheckedChange={checked => setSelectedIds(checked === true ? visibleIds : [])}
                      aria-label="Select all inventory items"
                      data-testid="checkbox-inventory-all"
                    />
                  </TableHead>
                )}
                <TableHead>
                  <button type="button" className="font-medium" title="Sort by name" onClick={() => toggleSort('name')}>Item</button>
                </TableHead>
                <TableHead>SKU</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>
                  <button type="button" className="font-medium" title="Sort by size" data-testid="sort-inventory-size" onClick={() => toggleSort('sizeName')}>Size</button>
                </TableHead>
                <TableHead>
                  <button type="button" className="font-medium" title="Sort by material" data-testid="sort-inventory-material" onClick={() => toggleSort('material')}>Material</button>
                </TableHead>
                <TableHead>
                  <button type="button" className="font-medium" title="Sort by schedule or rating" data-testid="sort-inventory-schedule" onClick={() => toggleSort('scheduleRating')}>Schedule/Rating</button>
                </TableHead>
                <TableHead>Category</TableHead>
                {canSeeCost && <TableHead className="text-right">Tax-inclusive unit cost</TableHead>}
                <TableHead className="text-right">Price / ft</TableHead>
                <TableHead className="text-right">
                  <span className="flex items-center justify-end gap-1">
                    <TrendingUp className="w-3.5 h-3.5" /> Markup
                  </span>
                </TableHead>
                <TableHead className="text-right">Sell Price</TableHead>
                <TableHead className="text-right">Qty</TableHead>
                <TableHead className="w-[32px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={listColumnCount} className="text-center py-8 text-muted-foreground">Loading inventory...</TableCell></TableRow>
              ) : listedItems.length === 0 ? (
                <TableRow><TableCell colSpan={listColumnCount} className="text-center py-8 text-muted-foreground">{catalogFilter === 'kit' ? 'No kits yet. Use Add Kit to create one and attach the parts it uses.' : 'No items found.'}</TableCell></TableRow>
              ) : (
                groupedItems.map(group => (
                  <React.Fragment key={group.key}>
                    <TableRow className="bg-muted/40 hover:bg-muted/40" data-testid={`inventory-group-${group.key}`}>
                      <TableCell colSpan={listColumnCount} className="py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {groupBy === 'type' ? 'Type' : groupBy === 'size' ? 'Size' : 'Material'}: {group.label}
                        <span className="ml-2 font-normal normal-case">{group.items.length} item{group.items.length === 1 ? '' : 's'}</span>
                      </TableCell>
                    </TableRow>
                    {group.items.map(item => {
                      const figures = inventoryListFigures({
                        costPrice: item.costPrice,
                        pricePerFoot: item.pricePerFoot,
                        unitPrice: item.unitPrice,
                        markupPct: item.markupPct,
                        defaultMarkupPct,
                        usesDefaultMarkup: readUsesDefaultMarkup(item),
                      });
                      return (
                  <TableRow
                    key={item.id}
                    className={`cursor-pointer ${showsStockAlert(item) ? 'bg-destructive/5 hover:bg-destructive/10' : 'hover:bg-muted/50'}`}
                    onClick={() => openView(item.id)}
                    data-testid={`inventory-item-${item.id}`}
                  >
                    {canManage && (
                      <TableCell onClick={event => event.stopPropagation()}>
                        <Checkbox
                          checked={selectedIds.includes(item.id)}
                          onCheckedChange={checked => setSelectedIds(current => (
                            checked === true ? [...current, item.id] : current.filter(id => id !== item.id)
                          ))}
                          aria-label={`Select ${item.name}`}
                          data-testid={`checkbox-inventory-${item.id}`}
                        />
                      </TableCell>
                    )}
                    <TableCell className="font-medium" title={item.name}>
                      <span className="inline-flex items-center gap-2">
                        <InventoryPhotoThumb
                          photoUrl={(item as InventoryItem & { photoUrl?: string | null }).photoUrl}
                          alt=""
                          testId={`inventory-photo-${item.id}`}
                        />
                        {item.name}
                        {isInventoryKit(item) && <Badge variant="secondary" data-testid={`badge-kit-${item.id}`}>Kit</Badge>}
                      </span>
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground" title={item.sku ? `SKU: ${item.sku}` : undefined}>{item.sku}</TableCell>
                    <TableCell>{item.typeName ? <Badge variant="outline" title={`Type: ${item.typeName}`}>{item.typeName}</Badge> : <span className="text-xs text-muted-foreground">—</span>}</TableCell>
                    <TableCell>{item.sizeName ? <Badge variant="secondary" title={`Size: ${item.sizeName}`}>{item.sizeName}</Badge> : <span className="text-xs text-muted-foreground">—</span>}</TableCell>
                    <TableCell>{item.material ? <Badge variant="outline" title={`Material: ${item.material}`}>{item.material}</Badge> : <span className="text-xs text-muted-foreground">—</span>}</TableCell>
                    <TableCell>{item.scheduleRating ? <Badge variant="outline" title={`Schedule/Rating: ${item.scheduleRating}`}>{item.scheduleRating}</Badge> : <span className="text-xs text-muted-foreground">—</span>}</TableCell>
                    <TableCell>
                      {item.category && <Badge variant="outline" title={`Category: ${item.category}`}>{item.category}</Badge>}
                    </TableCell>
                    {canSeeCost && (
                      <TableCell className="text-right text-muted-foreground text-sm" title={item.costPrice != null ? `Cost price: $${item.costPrice.toFixed(2)}` : 'No cost price set'}>
                        {item.costPrice != null ? `$${item.costPrice.toFixed(2)}` : '—'}
                      </TableCell>
                    )}
                    <TableCell className="text-right text-sm" data-testid={`list-price-per-foot-${item.id}`} title={figures.pricePerFoot != null ? `Price per foot: $${figures.pricePerFoot.toFixed(2)}` : 'No price per foot'}>
                      {figures.pricePerFoot != null ? `$${figures.pricePerFoot.toFixed(2)}` : '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      <span className="text-xs bg-primary/10 text-primary px-1.5 py-0.5 rounded font-medium" data-testid={`list-markup-${item.id}`} title={`Markup: ${figures.markupPct.toFixed(0)}%`}>
                        {figures.markupPct.toFixed(0)}%
                      </span>
                    </TableCell>
                    <TableCell className="text-right font-medium" data-testid={`list-sell-price-${item.id}`} title={figures.pricePerFoot != null ? `Sell price: $${figures.sellPrice.toFixed(2)} per foot` : `Sell price: $${figures.sellPrice.toFixed(2)}`}>
                      ${figures.sellPrice.toFixed(2)}{figures.pricePerFoot != null ? '/ft' : ''}
                    </TableCell>
                    <TableCell className="text-right" title={`${formatInventoryQuantity(item.quantity)} ${item.unit || 'units'} in stock`} data-testid={`inventory-qty-${item.id}`}>
                      <span className={`font-medium ${showsStockAlert(item) ? 'text-destructive' : ''}`} data-testid={`list-quantity-${item.id}`}>
                        {formatInventoryQuantity(item.quantity)} {item.unit || ''}
                      </span>
                    </TableCell>
                    <TableCell onClick={event => event.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        {showsStockAlert(item) && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-destructive" title={`Low stock — reorder point is ${item.reorderPoint} ${item.unit || 'units'}`}>
                            <AlertTriangle className="w-3.5 h-3.5" /> Low
                          </span>
                        )}
                        {canManage && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs gap-1"
                            title="Duplicate this item"
                            data-testid={`button-duplicate-item-${item.id}`}
                            disabled={duplicateInventory.isPending}
                            onClick={() => askDuplicate([item.id])}
                          >
                            <Copy className="w-3.5 h-3.5" /> Duplicate
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                      );
                    })}
                  </React.Fragment>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>}

      {/* View Detail Sheet */}
      <Sheet open={sheetMode === 'view'} onOpenChange={open => { if (!open) setSheetMode(mode => mode === 'view' ? null : mode); }}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          {selectedItem ? (
            <>
              <SheetHeader className="pb-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <SheetTitle title={selectedItem.name}>
                      <span className="inline-flex items-center gap-2">
                        <InventoryPhotoThumb
                          photoUrl={(selectedItem as InventoryItem & { photoUrl?: string | null }).photoUrl}
                          alt={selectedItem.name}
                          className="h-12 w-12 rounded border object-cover bg-muted"
                          testId="inventory-photo-view"
                        />
                        {selectedItem.name}
                        {isInventoryKit(selectedItem) && <Badge variant="secondary" data-testid="badge-kit">Kit</Badge>}
                      </span>
                    </SheetTitle>
                    <SheetDescription className="font-mono mt-1" title={selectedItem.sku ? `SKU: ${selectedItem.sku}` : undefined}>{selectedItem.sku}</SheetDescription>
                  </div>
                  <div className="flex items-center gap-2">
                    {showsStockAlert(selectedItem) && (
                      <>
                        <Badge variant="destructive" className="gap-1" title={`Stock below reorder point of ${selectedItem.reorderPoint} ${selectedItem.unit ?? 'units'}`}><AlertTriangle className="w-3 h-3" /> Low Stock</Badge>
                        {canManage && (
                          <Button size="sm" variant="outline" className="gap-1.5 text-amber-700 border-amber-300 hover:bg-amber-50" onClick={() => { const prefill = encodeURIComponent(JSON.stringify({ title: `Reorder: ${selectedItem.name}`, description: `Item ${selectedItem.sku ?? ''} is below reorder point (${selectedItem.reorderPoint ?? '?'} ${selectedItem.unit ?? 'units'}). Current quantity: ${selectedItem.quantity}.` })); setLocation(`/tasks?prefill=${prefill}`); }}>
                            <Plus className="w-3.5 h-3.5" /> Reorder Task
                          </Button>
                        )}
                      </>
                    )}
                    {selectedItem.availableForBlueprint && <Badge variant="outline" className="text-primary border-primary/40">Blueprint Ready</Badge>}
                    {canManage && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        data-testid="button-duplicate-open-item"
                        disabled={duplicateInventory.isPending}
                        onClick={() => askDuplicate([selectedItem.id])}
                      >
                        <Copy className="w-3.5 h-3.5" /> Duplicate
                      </Button>
                    )}
                    {canManage && (
                      <Button size="sm" variant="outline" className="gap-1.5" data-testid="button-edit-inventory-item" onClick={() => { if (isInventoryKit(selectedItem)) setKitDraft(selectedItem); else openEdit(selectedItem.id); }}>
                        <Edit className="w-3.5 h-3.5" /> Edit
                      </Button>
                    )}
                  </div>
                </div>
              </SheetHeader>

              <div className="space-y-5">
                {/* Pricing breakdown */}
                <div className="rounded-xl border overflow-hidden">
                  <div className="bg-muted/40 px-4 py-2 text-xs font-semibold text-muted-foreground uppercase tracking-wide">Pricing</div>
                  <div className="divide-y">
                    {canSeeCost && selectedItem.costPrice != null && (
                      <div className="flex items-center justify-between px-4 py-3">
                        <div className="flex items-center gap-2 text-sm">
                          {canSeeCost ? <Eye className="w-4 h-4 text-muted-foreground" /> : <EyeOff className="w-4 h-4 text-muted-foreground" />}
                          <span className="text-muted-foreground">Tax-inclusive unit cost</span>
                        </div>
                        <span className="font-medium" title={`Buy/cost price: $${selectedItem.costPrice.toFixed(2)}`}>${selectedItem.costPrice.toFixed(2)}</span>
                      </div>
                    )}
                    <div className="flex items-center justify-between px-4 py-3">
                      <div className="flex items-center gap-2 text-sm">
                        <TrendingUp className="w-4 h-4 text-primary" />
                        <span className="text-muted-foreground">Markup</span>
                      </div>
                      <span className="font-medium text-primary" title={`Markup applied: +${(selectedFigures?.markupPct ?? defaultMarkupPct).toFixed(0)}%`}>+{(selectedFigures?.markupPct ?? defaultMarkupPct).toFixed(0)}%</span>
                    </div>
                    <div className="flex items-center justify-between px-4 py-3 bg-primary/5">
                      <div className="flex items-center gap-2 text-sm font-semibold">
                        <ArrowRight className="w-4 h-4 text-primary" />
                        <span>Sell Price</span>
                      </div>
                      <span className="text-lg font-bold text-primary" data-testid="text-item-sell-price" title={`Sell price charged to customers: $${(selectedFigures?.sellPrice ?? selectedItem.unitPrice).toFixed(2)}`}>${(selectedFigures?.sellPrice ?? selectedItem.unitPrice).toFixed(2)}{selectedFigures?.pricePerFoot != null ? '/ft' : ''}</span>
                    </div>
                  </div>
                </div>

                <Separator />

                {/* Stock info */}
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">In Stock</p>
                    <p className={`text-2xl font-bold ${showsStockAlert(selectedItem) ? 'text-destructive' : ''}`} data-testid="text-item-quantity" title={`${formatInventoryQuantity(selectedItem.quantity)} ${selectedItem.unit ?? 'units'} in stock${showsStockAlert(selectedItem) ? ' — below reorder point' : ''}`}>
                      {formatInventoryQuantity(selectedItem.quantity)} <span className="text-sm font-normal text-muted-foreground">{selectedItem.unit}</span>
                    </p>
                    {selectedItem.stockItemId != null && (
                      <p className="text-xs text-muted-foreground" data-testid="text-shared-stock">
                        On-hand quantity is shared. Receiving, using, or adjusting it changes the same stock as the original item.
                      </p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Reorder At</p>
                    <p className="text-2xl font-bold" data-testid="text-reorder-point" title={`Reorder when on hand is at or below ${selectedItem.reorderPoint} ${selectedItem.unit ?? 'units'}`}>{selectedItem.reorderPoint} <span className="text-sm font-normal text-muted-foreground">{selectedItem.unit}</span></p>
                    {selectedItem.reorderPoint === 0 && <p className="text-xs text-muted-foreground">Only when out of stock.</p>}
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Type</p>
                    <p className="text-sm font-medium">{selectedItem.typeName || 'None'}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Size</p>
                    <p className="text-sm font-medium">{selectedItem.sizeName || 'None'}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Material</p>
                    <p className="text-sm font-medium" data-testid="text-inventory-material">{selectedItem.material || 'None'}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Schedule/Rating</p>
                    <p className="text-sm font-medium" data-testid="text-inventory-schedule">{selectedItem.scheduleRating || 'None'}</p>
                  </div>
                  {selectedItem.category && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Category</p>
                      <Badge variant="outline" title={`Category: ${selectedItem.category}`}>{selectedItem.category}</Badge>
                    </div>
                  )}
                  {(selectedItem as InventoryItem & { purchaseSize?: number | null; purchaseUnit?: string | null }).purchaseSize != null && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Purchase size</p>
                      <p className="text-sm font-medium" data-testid="text-purchase-size">{(selectedItem as InventoryItem & { purchaseSize?: number | null }).purchaseSize} {(selectedItem as InventoryItem & { purchaseUnit?: string | null }).purchaseUnit}</p>
                    </div>
                  )}
                  {(selectedItem as InventoryItem & { usageUnit?: string | null }).usageUnit && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Usage unit</p>
                      <p className="text-sm font-medium">{(selectedItem as InventoryItem & { usageUnit?: string | null }).usageUnit}</p>
                    </div>
                  )}
                  {(selectedItem as InventoryItem & { coverageAmount?: number | null }).coverageAmount != null && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Coverage</p>
                      <p className="text-sm font-medium" data-testid="text-coverage-amount">{(selectedItem as InventoryItem & { coverageAmount?: number | null }).coverageAmount} sq ft per purchase</p>
                    </div>
                  )}
                  {(selectedItem as InventoryItem & { applicationRate?: number | null }).applicationRate != null && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Application rate</p>
                      <p className="text-sm font-medium">{(selectedItem as InventoryItem & { applicationRate?: number | null }).applicationRate} {(selectedItem as InventoryItem & { applicationRateUnit?: string | null }).applicationRateUnit} per {(selectedItem as InventoryItem & { applicationRateArea?: number | null }).applicationRateArea ?? 1000} sq ft</p>
                    </div>
                  )}
                  {selectedItem.lengthReceived != null && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Length received</p>
                      <p className="text-sm font-medium">{selectedItem.lengthReceived} ft</p>
                    </div>
                  )}
                  {selectedItem.pricePerFoot != null && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Price per foot</p>
                      <p className="text-sm font-medium" data-testid="text-price-per-foot" title="Per-foot price before markup">${selectedItem.pricePerFoot.toFixed(2)}</p>
                    </div>
                  )}
                </div>
                {isInventoryKit(selectedItem) && (
                  <div className="space-y-2" data-testid="linked-parts">
                    <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Linked parts</p>
                    {selectedItem.linkedParts && selectedItem.linkedParts.components.length > 0 ? (
                      <>
                        <p className="text-sm" data-testid="text-link-ratio">
                          {formatInventoryQuantity(selectedItem.linkedParts.quantity)} {selectedItem.unit || 'units'} uses {selectedItem.linkedParts.components.map(component => `${formatInventoryQuantity(component.quantity)} ${component.unit || 'units'} ${component.name}`).join(', ')}.
                        </p>
                        <p className="text-xs text-muted-foreground" data-testid="kit-stock-note">This kit is its own item. Using it on a job, or reducing its quantity here, deducts those parts. Saving an estimate or invoice does not change stock.</p>
                      </>
                    ) : (
                      <p className="text-sm text-muted-foreground">No parts attached yet. Edit the kit to tie the parts it uses.</p>
                    )}
                    {selectedItem.linkedParts?.combinedCost != null && (
                      <p className="text-sm" data-testid="text-combined-cost">
                        Combined cost for 1 {selectedItem.unit || 'unit'}: ${ (selectedItem.linkedParts.costOverride ?? selectedItem.linkedParts.combinedCost).toFixed(2) }
                        {selectedItem.linkedParts.costOverride != null ? ` (override; parts sum to $${selectedItem.linkedParts.combinedCost.toFixed(2)})` : ''}
                      </p>
                    )}
                  </div>
                )}

                {canManage && (
                  <Button
                    variant="outline"
                    className="w-full gap-2"
                    data-testid="button-adjust-stock"
                    onClick={() => { setAdjustIsKit(isInventoryKit(selectedItem)); openAdjustDialog(selectedItem.id, selectedItem.name); }}
                  >
                    <PlusCircle className="w-4 h-4" /> Adjust Stock
                  </Button>
                )}

                <ItemLocationSection inventoryItemId={selectedItem.id} />

                {(selectedItem as any).supplierName && (
                  <>
                    <Separator />
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide flex items-center gap-1.5">
                        <Building2 className="w-3.5 h-3.5" /> Supplier
                      </p>
                      <p className="text-sm font-medium">{(selectedItem as any).supplierName}</p>
                    </div>
                  </>
                )}

                {sprayProducts.some(product => product.inventoryItemId === selectedItem.id) && (
                  <>
                    <Separator />
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Spray products</p>
                      {sprayProducts.filter(product => product.inventoryItemId === selectedItem.id).map(product => (
                        <p key={product.id} className="text-sm">{product.name}</p>
                      ))}
                    </div>
                  </>
                )}

                {selectedItem.description && (
                  <>
                    <Separator />
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Description</p>
                      <p className="text-sm">{selectedItem.description}</p>
                    </div>
                  </>
                )}

                {canManage && (
                  <>
                    <Separator />
                    <Button
                      variant="ghost"
                      className="text-destructive hover:text-destructive gap-2 w-full"
                      onClick={() => handleDelete(selectedItem.id)}
                      disabled={deleteItem.isPending}
                    >
                      <Trash2 className="w-4 h-4" /> Delete Item
                    </Button>
                  </>
                )}
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center text-muted-foreground text-sm">Loading...</div>
          )}
        </SheetContent>
      </Sheet>

      {/* Create / Edit Sheet */}
      <Sheet open={sheetMode === 'create' || sheetMode === 'edit'} onOpenChange={open => { if (!open) setSheetMode(mode => (mode === 'create' || mode === 'edit') ? null : mode); }}>
        <SheetContent
          className="w-full sm:max-w-md overflow-y-auto"
          onInteractOutside={event => { isFromPickerPortal(event); }}
          onPointerDownOutside={event => { isFromPickerPortal(event); }}
          onFocusOutside={event => { event.preventDefault(); }}
        >
          <SheetHeader className="pb-4">
            <SheetTitle>{sheetMode === 'create' ? 'Add Inventory Item' : 'Edit Item'}</SheetTitle>
            <SheetDescription>
              {sheetMode === 'create' ? 'Add a new part or material to inventory.' : 'Update this item\'s details.'}
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-4 pb-6">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5 col-span-2">
                <label className="text-sm font-medium">Name <span className="text-destructive">*</span></label>
                <Input title="Item name as it appears in inventory and on invoices. Put the fitting name here; size, material, and schedule are separate fields." placeholder="e.g. Male Adapter" data-testid="input-inventory-name" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
              </div>
              <div className="space-y-1.5 col-span-2">
                <label className="text-sm font-medium">SKU <span className="text-destructive">*</span></label>
                <Input title="Unique stock-keeping unit identifier for this item" placeholder="BGV-1IN" className="font-mono" data-testid="input-inventory-sku" value={form.sku} onChange={e => setForm(f => ({ ...f, sku: e.target.value }))} />
              </div>
              <div className="col-span-2">
                <InventoryPhotoField
                  photoUrl={form.photoUrl}
                  previewUrl={form.photoPreview}
                  onChange={({ photoUrl, previewUrl }) => setForm(current => ({ ...current, photoUrl, photoPreview: previewUrl }))}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Type</label>
                <CreatableOptionMenu
                  testId="select-part-type"
                  title="Type for this part"
                  placeholder="No type"
                  noneLabel="No type"
                  value={form.typeId}
                  options={partTypes.map(type => ({ value: String(type.id), label: type.name }))}
                  emptyText="No types yet. Add one below."
                  addPlaceholder="New type, such as Pipe"
                  addLabel="Type"
                  adding={createType.isPending}
                  onChange={typeId => {
                    const nextName = partTypes.find(type => String(type.id) === typeId)?.name ?? '';
                    const nextPipe = isPipeTypeName(nextName);
                    setForm(current => ({
                      ...current,
                      typeId,
                      sizeId: typeId ? sizeIdAcrossTypes(current.sizeId, partSizes) : '',
                      unit: nextPipe ? 'ft' : (current.unit === 'ft' ? 'each' : current.unit),
                      lengthReceived: nextPipe ? current.lengthReceived : '',
                      pricePerFoot: nextPipe ? current.pricePerFoot : '',
                    }));
                  }}
                  onAdd={addType}
                  manage={canManage ? { noun: 'type', onRename: renameType, onMerge: mergeType, onDelete: deleteType } : undefined}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Size</label>
                <CreatableOptionMenu
                  testId="select-part-size"
                  title="Size. The same list is available for every type and category."
                  placeholder="No size"
                  noneLabel="No size"
                  value={form.sizeId}
                  options={sizeOptions}
                  emptyText="No sizes yet. Add one below."
                  addPlaceholder="New size, such as 1&quot;"
                  addLabel="Size"
                  adding={createSize.isPending}
                  onChange={sizeId => {
                    const chemicalUnit = unitForChemicalSize(partSizes.find(size => String(size.id) === sizeId)?.name);
                    setForm(current => ({ ...current, sizeId, unit: chemicalUnit ?? current.unit }));
                  }}
                  onAdd={addSize}
                  manage={canManage ? { noun: 'size', volume: true, onRename: renameSize, onMerge: mergeSize, onDelete: deleteSize } : undefined}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Material</label>
                <Input
                  list="inventory-material-presets"
                  title="Material, such as PVC, Poly, or Brass. Blank is allowed."
                  placeholder="PVC, Poly, Brass..."
                  data-testid="input-part-material"
                  value={form.material}
                  onChange={e => setForm(f => ({ ...f, material: e.target.value }))}
                />
                <datalist id="inventory-material-presets">
                  {materialChoices.map(name => <option key={name} value={name} />)}
                </datalist>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Schedule/Rating</label>
                <Input
                  list="inventory-schedule-presets"
                  title="Schedule or rating, such as Sch 40 or Class 200. Blank is allowed."
                  placeholder="Sch 40, Class 200..."
                  data-testid="input-part-schedule"
                  value={form.scheduleRating}
                  onChange={e => setForm(f => ({ ...f, scheduleRating: e.target.value }))}
                />
                <datalist id="inventory-schedule-presets">
                  {scheduleChoices.map(name => <option key={name} value={name} />)}
                </datalist>
              </div>
              <div className="space-y-1.5 col-span-2">
                <label className="text-sm font-medium">Category</label>
                <CreatableOptionMenu
                  testId="select-part-category"
                  title="Category for this part"
                  placeholder="No category"
                  noneLabel="No category"
                  value={form.category}
                  options={categoryOptions.map(name => ({ value: name, label: name }))}
                  emptyText="No categories yet. Add one below."
                  addPlaceholder="New category"
                  addLabel="Category"
                  onChange={category => setForm(current => ({ ...current, category }))}
                  onAdd={addCategory}
                  manage={canManage ? { noun: 'category', onRename: renameCategory, onMerge: mergeCategory, onDelete: deleteCategory } : undefined}
                />
              </div>
            </div>

            <Separator />

            {/* Pricing section */}
            <div className="space-y-3">
              <p className="text-sm font-semibold">Pricing</p>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Tax-inclusive unit cost ($)</label>
                  <Input
                    type="number"
                    step="0.01"
                    title="Cost to purchase this item (not shown to technicians)"
                    placeholder="0.00"
                    value={form.costPrice}
                    onChange={e => {
                      setForm(f => ({ ...f, costPrice: e.target.value }));
                      updateSellPreview(e.target.value, form.markupPct);
                    }}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Markup (%)</label>
                  <Input
                    type="number"
                    step="1"
                    title={`Leave blank to use the company standard of ${defaultMarkupPct}%. Type a percent to override it for this item.`}
                    placeholder={String(defaultMarkupPct)}
                    data-testid="input-inventory-markup"
                    value={form.markupPct}
                    onChange={e => {
                      setForm(f => ({ ...f, markupPct: e.target.value }));
                      updateSellPreview(form.costPrice, e.target.value);
                    }}
                  />
                  <p className="text-xs text-muted-foreground">Blank uses the company standard ({defaultMarkupPct}%).</p>
                </div>
              </div>

              {pipePart && (
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Length received (ft)</label>
                    <Input
                      type="number"
                      min={0}
                      step="0.1"
                      title="Feet of pipe that arrived with this stock"
                      placeholder="0"
                      data-testid="input-length-received"
                      value={form.lengthReceived}
                      onChange={e => {
                        const lengthReceived = e.target.value;
                        setForm(current => {
                          const next = { ...current, lengthReceived, unit: 'ft' };
                          if (sheetMode === 'create') {
                            const parsed = Number(lengthReceived);
                            if (lengthReceived.trim() !== '' && Number.isFinite(parsed)) next.quantity = String(feetFromLength(parsed));
                          }
                          return next;
                        });
                      }}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Price per foot ($)</label>
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      title="Per-foot price before markup. Inventory markup is added the same way it is added to a buy price."
                      placeholder="0.00"
                      data-testid="input-price-per-foot"
                      value={form.pricePerFoot}
                      onChange={e => setForm(current => ({ ...current, pricePerFoot: e.target.value, unit: 'ft' }))}
                    />
                  </div>
                  <p className="col-span-2 text-xs text-muted-foreground">Pipe is stocked in feet. Markup is added to the per-foot price, and that sell price is what a sale charges.</p>
                </div>
              )}

              {/* Sell price preview */}
              <div className={`flex items-center justify-between rounded-lg border px-4 py-3 ${pipeFootSell != null || sellPreview != null ? 'border-primary/30 bg-primary/5' : 'border-dashed'}`}>
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <ArrowRight className="w-4 h-4 text-primary" />
                  <span>{pipeFootSell != null ? 'Sell price per foot' : 'Sell Price'}</span>
                </div>
                <span data-testid="text-sell-price" className={`text-lg font-bold ${pipeFootSell != null || sellPreview != null ? 'text-primary' : 'text-muted-foreground'}`}>
                  {pipeFootSell != null
                    ? `$${pipeFootSell.toFixed(2)}/ft`
                    : sellPreview != null ? `$${sellPreview.toFixed(2)}` : '—'}
                </span>
              </div>
            </div>

            <Separator />

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Purchase size</label>
                <Input type="number" min={0} step="any" placeholder="e.g. 2.5" data-testid="input-purchase-size" value={form.purchaseSize} onChange={e => setForm(f => ({ ...f, purchaseSize: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Purchase unit</label>
                <Select value={form.purchaseUnit} onValueChange={purchaseUnit => setForm(f => ({ ...f, purchaseUnit }))}>
                  <SelectTrigger data-testid="select-purchase-unit"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="gal">gal</SelectItem>
                    <SelectItem value="fl oz">fl oz</SelectItem>
                    <SelectItem value="lb">lb</SelectItem>
                    <SelectItem value="wt oz">wt oz</SelectItem>
                    <SelectItem value="oz">oz (fluid)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Usage unit</label>
                <Select value={form.usageUnit || 'none'} onValueChange={usageUnit => setForm(f => ({ ...f, usageUnit: usageUnit === 'none' ? '' : usageUnit, unit: usageUnit === 'none' ? f.unit : usageUnit }))}>
                  <SelectTrigger data-testid="select-usage-unit"><SelectValue placeholder="Same as unit" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Same as unit</SelectItem>
                    <SelectItem value="fl oz">fl oz</SelectItem>
                    <SelectItem value="wt oz">wt oz</SelectItem>
                    <SelectItem value="oz">oz (fluid)</SelectItem>
                    <SelectItem value="lb">lb</SelectItem>
                    <SelectItem value="gal">gal</SelectItem>
                    <SelectItem value="ft">ft</SelectItem>
                    <SelectItem value="each">each</SelectItem>
                    <SelectItem value="count">count</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">Track use in small amounts. 1 gal = 128 fl oz. 16 wt oz = 1 lb. Stored oz stays a fluid ounce.</p>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Coverage (sq ft per purchase)</label>
                <Input type="number" min={0} step="any" placeholder="e.g. 5000" data-testid="input-coverage-amount" value={form.coverageAmount} onChange={e => setForm(f => ({ ...f, coverageAmount: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Application rate</label>
                <Input type="number" min={0} step="any" placeholder="e.g. 4" data-testid="input-application-rate" value={form.applicationRate} onChange={e => setForm(f => ({ ...f, applicationRate: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Rate unit / 1,000 sq ft</label>
                <Select value={form.applicationRateUnit} onValueChange={applicationRateUnit => setForm(f => ({ ...f, applicationRateUnit }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="fl oz">fl oz</SelectItem>
                    <SelectItem value="wt oz">wt oz</SelectItem>
                    <SelectItem value="oz">oz (fluid)</SelectItem>
                    <SelectItem value="lb">lb</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">{onHandQuantityLabel(form.unit, partSizes.find(size => String(size.id) === form.sizeId)?.lengthUnit, pipePart)}</label>
                <Input type="number" min={0} step="any" title={pipePart ? 'Feet of this pipe currently in stock' : 'Current stock quantity on hand'} data-testid="input-inventory-quantity" value={form.quantity} onChange={e => setForm(f => ({ ...f, quantity: e.target.value }))} />
                {sheetMode === 'edit' && selectedItem?.stockItemId != null && (
                  <p className="text-xs text-muted-foreground">This quantity is shared. Saving it changes the original item's on-hand stock too.</p>
                )}
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Reorder At</label>
                <Input type="number" min={0} step="any" title="Reorder when on hand is at or below this number. 0 means only when out of stock." data-testid="input-reorder-point" value={form.reorderPoint} onChange={e => setForm(f => ({ ...f, reorderPoint: e.target.value }))} />
                <p className="text-xs text-muted-foreground">0 is saved. Reorder only when on hand is at or below it.</p>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Unit</label>
                <Input title="Unit of measure (e.g. each, ft, gallon)" placeholder="each" value={form.unit} onChange={e => setForm(f => ({ ...f, unit: e.target.value }))} />
              </div>
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3 bg-muted/20">
              <div>
                <p className="text-sm font-medium">Stock alerts</p>
                <p className="text-xs text-muted-foreground">Turn this off to leave the item out of low-stock and reorder alerts. It still stays in the list and can still be used.</p>
              </div>
              <Switch
                data-testid="switch-stock-alerts"
                title={form.stockAlerts ? 'Stock alerts are on' : 'Stock alerts are off'}
                checked={form.stockAlerts}
                onCheckedChange={checked => setForm(current => ({ ...current, stockAlerts: checked }))}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Description</label>
              <Input title="Optional description or notes about this item" placeholder="Optional notes" value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} />
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Salesperson Commission (%)</label>
              <Input
                type="number"
                step="0.1"
                min="0"
                max="100"
                title="Percentage of gross margin paid as commission to the salesperson on this item"
                placeholder="0"
                value={form.commissionPct}
                onChange={e => setForm(f => ({ ...f, commissionPct: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">Percentage of gross margin paid as commission to the salesperson on this item.</p>
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Supplier</label>
              <CreatableOptionMenu
                testId="select-part-supplier"
                title="Supplier from the vendor list"
                placeholder="No supplier"
                noneLabel="No supplier"
                value={form.vendorId}
                options={vendors.map(vendor => ({ value: String(vendor.id), label: vendor.name }))}
                emptyText="No vendors yet. Add vendors on the Vendors page."
                onChange={vendorId => setForm(current => ({ ...current, vendorId }))}
              />
              <p className="text-xs text-muted-foreground">Choose a vendor that already exists. This list does not take a typed supplier name.</p>
            </div>

            <Separator />

            <div className="flex items-center justify-between rounded-lg border p-3 bg-muted/20">
              <div>
                <p className="text-sm font-medium">Available for Blueprint design</p>
                <p className="text-xs text-muted-foreground">Show this item as a pickable option in the Blueprint canvas palette.</p>
              </div>
              <Switch
                title={form.availableForBlueprint ? 'Available for blueprint canvas palette — click to disable' : 'Not in blueprint palette — click to enable'}
                checked={form.availableForBlueprint}
                onCheckedChange={v => setForm(f => ({ ...f, availableForBlueprint: v }))}
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Spray product</label>
              <p className="text-xs text-muted-foreground">Link the chemical used for spraying. Linked products draw from this quantity. Gallons and ounces convert. Pounds stay pounds.</p>
              <Select value={form.sprayProductId || 'none'} onValueChange={value => setForm(current => ({ ...current, sprayProductId: value === 'none' ? '' : value }))}>
                <SelectTrigger data-testid="select-spray-product" title="Chemical product that draws from this inventory item"><SelectValue placeholder="Not linked" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Not linked</SelectItem>
                  {sprayProducts.map(product => (
                    <SelectItem key={product.id} value={String(product.id)}>{product.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Separator />
            <LinkedPartsEditor
              items={items ?? []}
              selfId={sheetMode === 'edit' ? selectedId : null}
              unit={pipePart ? 'ft' : (form.unit || 'each')}
              linkQuantity={form.linkQuantity}
              links={form.links}
              costOverride={form.linkCostOverride}
              onLinkQuantity={linkQuantity => setForm(current => ({ ...current, linkQuantity }))}
              onLinks={links => setForm(current => ({ ...current, links }))}
              onCostOverride={linkCostOverride => setForm(current => ({ ...current, linkCostOverride }))}
            />
            <Separator />
            <div className="flex gap-3 justify-end">
              {sheetMode === 'edit' && selectedId != null && (
                <Button
                  variant="outline"
                  className="mr-auto gap-1.5"
                  data-testid="button-duplicate-editing-item"
                  disabled={duplicateInventory.isPending}
                  onClick={() => askDuplicate([selectedId])}
                >
                  <Copy className="w-3.5 h-3.5" /> Duplicate
                </Button>
              )}
              <Button variant="outline" onClick={() => setSheetMode(null)}>Cancel</Button>
              <Button title={sheetMode === 'create' ? 'Add this item to inventory' : 'Save changes to this inventory item'} data-testid="button-save-inventory-item" onClick={handleSave} disabled={createItem.isPending || updateItem.isPending}>
                {createItem.isPending || updateItem.isPending ? 'Saving...' : sheetMode === 'create' ? 'Add Item' : 'Save Changes'}
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <Sheet open={kitDraft != null} onOpenChange={open => { if (!open) setKitDraft(null); }}>
        <SheetContent
          className="w-full sm:max-w-md overflow-y-auto"
          onInteractOutside={event => { isFromPickerPortal(event); }}
          onPointerDownOutside={event => { isFromPickerPortal(event); }}
          onFocusOutside={event => { event.preventDefault(); }}
        >
          <SheetHeader className="pb-4">
            <SheetTitle>{kitDraft === 'new' ? 'Add kit' : 'Edit kit'}</SheetTitle>
            <SheetDescription>A kit is its own catalog item. The parts you attach stay in inventory and are deducted when the kit is used.</SheetDescription>
          </SheetHeader>
          {kitDraft != null && (
            <KitForm
              key={kitDraft === 'new' ? 'new' : kitDraft.id}
              items={items ?? []}
              kit={kitDraft === 'new' ? null : kitDraft}
              defaultMarkupPct={defaultMarkupPct}
              onCancel={() => setKitDraft(null)}
              onSaved={() => {
                qc.invalidateQueries({ queryKey: getListInventoryItemsQueryKey() });
                qc.invalidateQueries({ queryKey: getGetInventorySummaryQueryKey() });
                if (kitDraft !== 'new') qc.invalidateQueries({ queryKey: getGetInventoryItemQueryKey(kitDraft.id) });
                setKitDraft(null);
              }}
            />
          )}
        </SheetContent>
      </Sheet>

      {/* Location Management Dialog */}
      <Dialog open={locDialogOpen} onOpenChange={open => { if (!open) setLocDialogOpen(false); }}>
        <DialogContent className="sm:max-w-sm" data-testid="dialog-location">
          <DialogHeader>
            <DialogTitle>{editingLocId ? 'Edit Location' : 'New Inventory Location'}</DialogTitle>
            <DialogDescription>
              {editingLocId
                ? 'Rename this location or change its type, description, and whether it is active.'
                : 'Create a named location such as a warehouse or crew trailer.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 pt-1">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Name <span className="text-destructive">*</span></label>
              <Input data-testid="input-location-name" placeholder="e.g. Main Warehouse" value={locForm.name} onChange={e => setLocForm(f => ({ ...f, name: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Type</label>
              <Select value={locForm.type} onValueChange={v => setLocForm(f => ({ ...f, type: v as typeof locForm.type }))}>
                <SelectTrigger data-testid="select-location-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="warehouse">Warehouse</SelectItem>
                  <SelectItem value="trailer">Trailer</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Description</label>
              <Input data-testid="input-location-description" placeholder="Optional description" value={locForm.description} onChange={e => setLocForm(f => ({ ...f, description: e.target.value }))} />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Active</p>
                <p className="text-xs text-muted-foreground">Inactive locations stay in history but are not offered for new receipts.</p>
              </div>
              <Switch
                data-testid="switch-location-active"
                title={locForm.isActive ? 'Location is active' : 'Location is inactive'}
                checked={locForm.isActive}
                onCheckedChange={value => setLocForm(current => ({ ...current, isActive: value }))}
              />
            </div>
            <div className="flex gap-2 justify-end pt-2">
              {editingLocId != null && (
                <Button
                  variant="outline"
                  className="mr-auto text-destructive"
                  data-testid="button-delete-location-from-edit"
                  onClick={() => {
                    const location = locations?.find(item => item.id === editingLocId);
                    if (location) askDeleteLocation(location);
                  }}
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </Button>
              )}
              <Button variant="outline" onClick={() => setLocDialogOpen(false)}>Cancel</Button>
              <Button data-testid="button-save-location" onClick={handleSaveLocation} disabled={createLocation.isPending || updateLocation.isPending}>
                {createLocation.isPending || updateLocation.isPending ? 'Saving...' : editingLocId ? 'Update' : 'Create'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteLocTarget != null} onOpenChange={open => { if (!open && !deleteLocation.isPending) { setDeleteLocTarget(null); setDeleteLocError(''); } }}>
        <AlertDialogContent data-testid="dialog-delete-location">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteLocTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the location only when it has no stock on hand and is not part of transfer, job, or receipt history. Stock quantities are not erased.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteLocError && (
            <p role="alert" data-testid="location-delete-error" className="text-sm text-destructive">{deleteLocError}</p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete-location">Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              data-testid="button-confirm-delete-location"
              disabled={deleteLocation.isPending}
              onClick={handleDeleteLocation}
            >
              {deleteLocation.isPending ? 'Deleting...' : 'Delete location'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Transfer Dialog */}
      <Dialog open={transferDialogOpen} onOpenChange={open => { if (!open) setTransferDialogOpen(false); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Transfer Stock</DialogTitle>
            <DialogDescription>Move inventory from one location to another.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 pt-1">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Item <span className="text-destructive">*</span></label>
              <Select value={transferForm.inventoryItemId} onValueChange={v => setTransferForm(f => ({ ...f, inventoryItemId: v }))}>
                <SelectTrigger><SelectValue placeholder="Select item..." /></SelectTrigger>
                <SelectContent>
                  {items?.map(item => (
                    <SelectItem key={item.id} value={String(item.id)}>{item.name} (stock: {item.quantity})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">From Location</label>
                <Select value={transferForm.fromLocationId} onValueChange={v => setTransferForm(f => ({ ...f, fromLocationId: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="main_stock">Main Warehouse Stock</SelectItem>
                    {locations?.map(loc => (
                      <SelectItem key={loc.id} value={String(loc.id)}>{loc.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">To Location <span className="text-destructive">*</span></label>
                <Select value={transferForm.toLocationId} onValueChange={v => setTransferForm(f => ({ ...f, toLocationId: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent>
                    {locations?.map(loc => (
                      <SelectItem key={loc.id} value={String(loc.id)}>{loc.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Quantity <span className="text-destructive">*</span></label>
              <Input type="number" min={0} step="any" value={transferForm.quantity} onChange={e => setTransferForm(f => ({ ...f, quantity: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Reason</label>
              <Input placeholder="e.g. Stocking trailer for week" value={transferForm.reason} onChange={e => setTransferForm(f => ({ ...f, reason: e.target.value }))} />
            </div>
            <div className="flex gap-2 justify-end pt-2">
              <Button variant="outline" onClick={() => setTransferDialogOpen(false)}>Cancel</Button>
              <Button onClick={handleTransfer} disabled={transferStock.isPending}>
                {transferStock.isPending ? 'Transferring...' : 'Transfer'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Per-Location Stock Adjustment Dialog */}
      <Dialog open={locAdjustDialogOpen} onOpenChange={open => { if (!open) setLocAdjustDialogOpen(false); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Adjust Stock at Location</DialogTitle>
            <DialogDescription>
              Adjust the quantity of <strong>{locAdjustItemName}</strong> at <strong>{locAdjustLocationName}</strong>.
              Enter a positive number to add stock or a negative number to remove it.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Quantity Change <span className="text-destructive">*</span></label>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="icon" onClick={() => setLocAdjustDelta(d => String((Number(d || '0') || 0) - 1))}>
                  <MinusCircle className="w-4 h-4" />
                </Button>
                <Input
                  type="number"
                  step="any"
                  className="text-center font-bold text-lg"
                  value={locAdjustDelta}
                  onChange={e => setLocAdjustDelta(e.target.value)}
                  placeholder="0"
                />
                <Button variant="outline" size="icon" onClick={() => setLocAdjustDelta(d => String((Number(d || '0') || 0) + 1))}>
                  <PlusCircle className="w-4 h-4" />
                </Button>
              </div>
              {locAdjustDelta && Number.isFinite(Number(locAdjustDelta)) && Number(locAdjustDelta) !== 0 && (
                <p className={`text-xs font-medium ${Number(locAdjustDelta) > 0 ? 'text-emerald-600' : 'text-destructive'}`}>
                  {Number(locAdjustDelta) > 0 ? `+${locAdjustDelta} units will be added at this location` : `${locAdjustDelta} units will be removed from this location`}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Reason (optional)</label>
              <Input
                placeholder="e.g. Restocked from main warehouse"
                value={locAdjustReason}
                onChange={e => setLocAdjustReason(e.target.value)}
              />
            </div>
            <div className="flex gap-3 justify-end pt-2">
              <Button variant="outline" onClick={() => setLocAdjustDialogOpen(false)}>Cancel</Button>
              <Button onClick={handleLocAdjustStock} disabled={adjustLocationStockMutation.isPending || !locAdjustDelta}>
                {adjustLocationStockMutation.isPending ? 'Saving...' : 'Apply Adjustment'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={duplicateChoice != null} onOpenChange={open => { if (!open) setDuplicateChoice(null); }}>
        <DialogContent className="sm:max-w-md" data-testid="dialog-duplicate-choice">
          <DialogHeader>
            <DialogTitle>{(duplicateChoice?.ids.length ?? 0) > 1 ? `Duplicate ${duplicateChoice?.ids.length} items` : 'Duplicate item'}</DialogTitle>
            <DialogDescription>
              Each copy is a new item with its own name and SKU. Choose whether it keeps its own stock.
            </DialogDescription>
          </DialogHeader>
          <fieldset className="space-y-2 pt-2">
            <legend className="sr-only">How the copy handles stock</legend>
            <label className={`flex cursor-pointer gap-3 rounded-lg border p-3 ${duplicateChoice?.shareStock ? '' : 'border-primary bg-primary/5'}`}>
              <input
                type="radio"
                name="duplicate-stock"
                className="mt-1"
                data-testid="radio-duplicate-separate"
                checked={duplicateChoice?.shareStock !== true}
                onChange={() => setDuplicateChoice(current => current ? { ...current, shareStock: false } : current)}
              />
              <span>
                <span className="block text-sm font-medium">Separate item</span>
                <span className="block text-xs text-muted-foreground">Copy the catalog so you can change the size or other details. This copy has its own stock, starting at 0. Using it does not change the original quantity.</span>
              </span>
            </label>
            <label className={`flex cursor-pointer gap-3 rounded-lg border p-3 ${duplicateChoice?.shareStock ? 'border-primary bg-primary/5' : ''}`}>
              <input
                type="radio"
                name="duplicate-stock"
                className="mt-1"
                data-testid="radio-duplicate-shared"
                checked={duplicateChoice?.shareStock === true}
                onChange={() => setDuplicateChoice(current => current ? { ...current, shareStock: true } : current)}
              />
              <span>
                <span className="block text-sm font-medium">Shared stock</span>
                <span className="block text-xs text-muted-foreground">Same physical inventory, with its own markup and sell price. Using either one changes the same quantity.</span>
              </span>
            </label>
          </fieldset>
          <div className="flex gap-3 justify-end pt-2">
            <Button variant="outline" onClick={() => setDuplicateChoice(null)}>Cancel</Button>
            <Button
              data-testid="button-confirm-duplicate"
              disabled={duplicateInventory.isPending || duplicateChoice == null}
              onClick={() => {
                if (!duplicateChoice) return;
                const { ids, shareStock } = duplicateChoice;
                setDuplicateChoice(null);
                duplicateIds(ids, shareStock);
              }}
            >
              Duplicate
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Stock Adjustment Dialog */}
      <Dialog open={adjustDialogOpen} onOpenChange={open => { if (!open) setAdjustDialogOpen(false); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Adjust Stock</DialogTitle>
            <DialogDescription>
              Enter a positive number to receive stock, or a negative number to record consumption. Item: <strong>{adjustItemName}</strong>
              {adjustIsKit && (
                <span className="block mt-2" data-testid="adjust-kit-note">Reducing this kit deducts the tied parts. Adding quantity only changes the kit&apos;s own count. An estimate or invoice does not move stock.</span>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Quantity Change <span className="text-destructive">*</span></label>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => setAdjustDelta(d => String((Number(d || '0') || 0) - 1))}
                >
                  <MinusCircle className="w-4 h-4" />
                </Button>
                <Input
                  type="number"
                  step="any"
                  className="text-center font-bold text-lg"
                  data-testid="input-adjust-delta"
                  value={adjustDelta}
                  onChange={e => setAdjustDelta(e.target.value)}
                  placeholder="0"
                />
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => setAdjustDelta(d => String((Number(d || '0') || 0) + 1))}
                >
                  <PlusCircle className="w-4 h-4" />
                </Button>
              </div>
              {adjustDelta && Number.isFinite(Number(adjustDelta)) && Number(adjustDelta) !== 0 && (
                <p className={`text-xs font-medium ${Number(adjustDelta) > 0 ? 'text-emerald-600' : 'text-destructive'}`}>
                  {Number(adjustDelta) > 0
                    ? `+${adjustDelta} ${items?.find(item => item.id === adjustItemId)?.unit || 'units'} will be added`
                    : `${adjustDelta} ${items?.find(item => item.id === adjustItemId)?.unit || 'units'} will be removed`}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Reason (optional)</label>
              <Input
                placeholder="e.g. Restocked from supplier"
                value={adjustReason}
                onChange={e => setAdjustReason(e.target.value)}
              />
            </div>
            <div className="flex gap-3 justify-end pt-2">
              <Button variant="outline" onClick={() => setAdjustDialogOpen(false)}>Cancel</Button>
              <Button data-testid="button-apply-stock-adjustment" onClick={handleAdjustStock} disabled={adjustStock.isPending || !adjustDelta}>
                {adjustStock.isPending ? 'Saving...' : 'Apply Adjustment'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
        <SheetContent className="w-full sm:max-w-xl overflow-y-auto">
          <SheetHeader className="pb-2">
            <SheetTitle>Inventory settings</SheetTitle>
            <SheetDescription>Organize inventory items by type, size, or material, and manage those labels.</SheetDescription>
          </SheetHeader>
          {canManageOffice && <InventoryGroupingCard />}
        </SheetContent>
      </Sheet>
    </div>
  );
}
