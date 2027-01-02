import { StaffAuthorizationCheckbox } from '@/components/payments/CardAuthorization';
import React, { useState, useEffect, useRef, useCallback, forwardRef, useImperativeHandle } from 'react';
import {
  listCustomers, getListCustomersQueryKey,
  useCreateCustomer,
  useDeleteCustomer,
  useGetTenantSettings, getGetTenantSettingsQueryKey,
  useListTags, getListTagsQueryKey,
  customFetch,
} from '@workspace/api-client-react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { sourceChoiceLabel, useAds } from '@/lib/ads';
import { phoneInputValue } from '@/lib/phoneInput';
import { loadStripe, type Stripe as StripeInstance } from '@stripe/stripe-js';
import { Elements, CardElement, useStripe, useElements } from '@stripe/react-stripe-js';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Separator } from '@/components/ui/separator';
import { Search, Plus, Building, Phone, Mail, Save, X, User, Tag, FileText, Home, AlertTriangle, Filter, Zap, MapPin, CreditCard, DollarSign, Briefcase, MoreHorizontal, Trash2, Archive, ArchiveRestore } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useLocation, useSearch } from 'wouter';
import { useDebounce } from '@/hooks/use-debounce';
import PropertyTransferDialog from '@/components/property/PropertyTransferDialog';
import { toast } from 'sonner';
import { TemplateSendButton } from '@/components/communications/TemplateMessaging';
import { useAuth } from '@/contexts/AuthContext';
import { getActiveCustomerFields, isCustomerFieldVisible } from '@/lib/fieldConfig';
import { ImportExportControls } from '@/components/data-io/ImportExportControls';
import { CustomerDuplicateDialog, type DuplicateCustomerDetails } from '@/components/customer/CustomerDuplicateDialog';
import { AddressAutocomplete, type AddressSuggestion } from '@/components/shared/AddressAutocomplete';
import { attachSettingsTags, findSettingsTag, libraryTagSelected, tagMatchKey, toggleLibraryTag } from '@/lib/customerTags';
import { CUSTOMER_REFERRAL_SOURCE, ReferringCustomerPicker } from '@/components/customer/ReferringCustomerPicker';
import { AccountContactsEditor, BusinessAccountSwitch, WhoToCall, type AccountContactDraft, type AccountKind } from '@/components/customer/BusinessContacts';
import { AcquisitionAttributionFields } from '@/components/customer/AcquisitionAttributionFields';
import { EMPLOYEE_ACQUISITION_SOURCE, DOOR_HANGER_SOURCE, sourceLabel } from '@/lib/acquisition';
import { CustomerMethodChoices } from '@/components/customers/CustomerMethodChoices';
import { methodsFromSettings } from '@/lib/customerMethods';

/** A single address suggestion returned by the Photon geocoder (fallback). */
interface PhotonFeature {
  properties: {
    name?: string;
    housenumber?: string;
    street?: string;
    city?: string;
    county?: string;
    state?: string;
    postcode?: string;
    country?: string;
    countrycode?: string;
  };
}

interface GoogleAddressParts { street: string; city: string; state: string; zip: string; }

/** Key is only present when the tenant has configured it. */
const GMAPS_KEY = (import.meta as any).env?.VITE_GOOGLE_MAPS_API_KEY as string | undefined;

/**
 * Attaches Google Places Autocomplete to `inputRef` when VITE_GOOGLE_MAPS_API_KEY
 * is set (calls `onSelect` on selection). Photon remains available until Places
 * actually attaches, so a configured but unavailable Google script never removes
 * address suggestions.
 */
function useAddressAutocomplete(
  query: string,
  inputRef: React.RefObject<HTMLInputElement | null>,
  onGoogleSelect: (parts: GoogleAddressParts) => void,
) {
  const [suggestions, setSuggestions] = useState<PhotonFeature[]>([]);
  const [loading, setLoading] = useState(false);
  const [placesAttached, setPlacesAttached] = useState(false);
  const debounced = useDebounce(query, 350);

  // Keep callback in a ref so the Places listener never goes stale
  const onSelectRef = useRef(onGoogleSelect);
  useEffect(() => { onSelectRef.current = onGoogleSelect; }, [onGoogleSelect]);

  const acRef = useRef<unknown>(null);

  const attachPlaces = useCallback(() => {
    if (!inputRef.current || !(window as any).google?.maps?.places || acRef.current) return;
    let ac: any;
    try {
      ac = new (window as any).google.maps.places.Autocomplete(inputRef.current, {
        types: ['address'],
        componentRestrictions: { country: 'us' },
        fields: ['address_components'],
      });
    } catch {
      return;
    }
    ac.addListener('place_changed', () => {
      const place = ac.getPlace();
      const comps: Array<{ long_name: string; short_name: string; types: string[] }> =
        place.address_components ?? [];
      const get = (t: string) => comps.find(c => c.types.includes(t))?.long_name ?? '';
      const getS = (t: string) => comps.find(c => c.types.includes(t))?.short_name ?? '';
      onSelectRef.current({
        street: [get('street_number'), get('route')].filter(Boolean).join(' '),
        city: get('locality') || get('sublocality_level_1'),
        state: getS('administrative_area_level_1'),
        zip: get('postal_code'),
      });
    });
    acRef.current = ac;
    setPlacesAttached(true);
    setSuggestions([]);
  }, [inputRef]);

  // Load Google Maps script once, then attach
  useEffect(() => {
    if (!GMAPS_KEY) return undefined;
    if ((window as any).google?.maps?.places) { attachPlaces(); return undefined; }
    if (document.querySelector('#gmaps-script')) {
      const iv = setInterval(() => {
        if ((window as any).google?.maps?.places) { attachPlaces(); clearInterval(iv); }
      }, 150);
      return () => clearInterval(iv);
    }
    const script = document.createElement('script');
    script.id = 'gmaps-script';
    script.src = `https://maps.googleapis.com/maps/api/js?key=${GMAPS_KEY}&libraries=places&loading=async`;
    script.async = true;
    script.defer = true;
    script.onload = attachPlaces;
    document.head.appendChild(script);
    return undefined;
  }, [attachPlaces]);

  // Photon fallback remains active until Google Places has successfully attached.
  useEffect(() => {
    if (placesAttached) return;
    if (!debounced || debounced.length < 3) { setSuggestions([]); return; }
    let cancelled = false;
    setLoading(true);
    fetch(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(debounced)}&limit=10&lang=en&layer=house&layer=street`,
      { headers: { 'Accept-Language': 'en' } },
    )
      .then(r => r.json())
      .then((data: { features?: PhotonFeature[] }) => {
        if (cancelled) return;
        const us = (data.features ?? []).filter(
          f => !f.properties.countrycode || f.properties.countrycode.toUpperCase() === 'US',
        );
        setSuggestions(us.slice(0, 6));
      })
      .catch(() => { if (!cancelled) setSuggestions([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [debounced, placesAttached]);

  const resetAc = useCallback(() => { acRef.current = null; setPlacesAttached(false); }, []);
  return { suggestions, loading, clear: () => setSuggestions([]), attachPlaces, resetAc };
}

/** Format a Photon feature's street address portion. */
function photonStreet(p: PhotonFeature['properties']): string {
  const parts = [p.housenumber, p.street ?? p.name].filter(Boolean);
  return parts.join(' ');
}

/** Map full US state names (as returned by Photon) to 2-letter USPS codes. */
const US_STATE_ABBR: Record<string, string> = {
  'Alabama':'AL','Alaska':'AK','Arizona':'AZ','Arkansas':'AR','California':'CA',
  'Colorado':'CO','Connecticut':'CT','Delaware':'DE','Florida':'FL','Georgia':'GA',
  'Hawaii':'HI','Idaho':'ID','Illinois':'IL','Indiana':'IN','Iowa':'IA','Kansas':'KS',
  'Kentucky':'KY','Louisiana':'LA','Maine':'ME','Maryland':'MD','Massachusetts':'MA',
  'Michigan':'MI','Minnesota':'MN','Mississippi':'MS','Missouri':'MO','Montana':'MT',
  'Nebraska':'NE','Nevada':'NV','New Hampshire':'NH','New Jersey':'NJ','New Mexico':'NM',
  'New York':'NY','North Carolina':'NC','North Dakota':'ND','Ohio':'OH','Oklahoma':'OK',
  'Oregon':'OR','Pennsylvania':'PA','Rhode Island':'RI','South Carolina':'SC',
  'South Dakota':'SD','Tennessee':'TN','Texas':'TX','Utah':'UT','Vermont':'VT',
  'Virginia':'VA','Washington':'WA','West Virginia':'WV','Wisconsin':'WI','Wyoming':'WY',
  'District of Columbia':'DC','Puerto Rico':'PR','Guam':'GU',
};

function toStateAbbr(state: string): string {
  const value = state.trim();
  if (value.length <= 2) return value.toUpperCase();
  const match = Object.entries(US_STATE_ABBR).find(([name]) => name.toLowerCase() === value.toLowerCase());
  return match?.[1] ?? value;
}

type FormData = Record<string, string | string[] | boolean>;

function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label className="text-sm font-medium">
        {label}{required && <span className="text-destructive ml-1">*</span>}
      </label>
      {children}
    </div>
  );
}

function Section({ title, icon, children }: { title: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="space-y-3">
      <h3 className="font-semibold text-sm flex items-center gap-2 text-foreground/80">{icon}{title}</h3>
      {children}
    </div>
  );
}

interface CardSetupSectionHandle {
  setupCard: (customerId: number) => Promise<void>;
  cardComplete: boolean;
}

const CardSetupSectionInner = forwardRef<CardSetupSectionHandle, object>(
  (_props, ref) => {
    const stripe = useStripe();
    const elements = useElements();
    const [cardComplete, setCardComplete] = useState(false);
  const [authConfirmed, setAuthConfirmed] = useState(false);

    useImperativeHandle(ref, () => ({
      cardComplete,
      async setupCard(customerId: number) {
        if (!stripe || !elements) throw new Error('Stripe not ready');
        const cardEl = elements.getElement(CardElement);
        if (!cardEl) throw new Error('Card element not found');
        const si = await customFetch<{ clientSecret: string }>(
          `/api/customers/${customerId}/setup-intent`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ saveCard: true, authorizationAccepted: authConfirmed }) },
        );
        const result = await stripe.confirmCardSetup(si.clientSecret, {
          payment_method: { card: cardEl },
        });
        if (result.error) throw new Error(result.error.message ?? 'Card setup failed');
        const pmId = result.setupIntent?.payment_method as string | undefined;
        if (!pmId) throw new Error('No payment method returned');
        await customFetch(`/api/customers/${customerId}/attach-payment-method`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paymentMethodId: pmId, saveCard: true, authorizationAccepted: authConfirmed }),
        });
      },
    }), [stripe, elements, cardComplete, authConfirmed]);

    return (
      <div className="space-y-2">
        <div className="border rounded-md bg-white p-3">
          <CardElement
            onChange={e => setCardComplete(e.complete)}
            options={{ style: { base: { fontSize: '15px', color: '#1a1a1a', '::placeholder': { color: '#a0aec0' } } } }}
          />
        </div>
        <p className="text-xs text-muted-foreground flex items-center gap-1">
          <CreditCard className="w-3 h-3" /> Secured by Stripe — card details are never stored on our servers
        </p>
        <StaffAuthorizationCheckbox checked={authConfirmed} onChange={setAuthConfirmed} />
      </div>
    );
  },
);

const BLANK: FormData = {
  name: '', email: '', phone: '', secondaryPhone: '',
  company: '', customerType: '', referralSource: '', referringCustomerId: '', referringCustomerName: '', acquiredByEmployeeId: '', doorHangerVisitId: '',
  billingAddress: '', billingCity: '', billingState: '', billingZip: '',
  physicalAddress: '', physicalCity: '', physicalState: '', physicalZip: '', physicalLat: '', physicalLng: '', propertyNickname: '',
  notes: '', tags: [],
  receiveTexts: true, receiveEmails: true,
  preferredInvoiceDelivery: '', preferredEstimateDelivery: '', preferredContactMethod: '',
};

export default function CustomersPage() {
  const { canManageOffice } = useAuth();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 300);
  const [location, setLocation] = useLocation();
  const routeSearch = useSearch();
  const directory = location === '/leads' || new URLSearchParams(routeSearch).get('tab') === 'leads' ? 'leads' : 'customers';
  const stageParam = new URLSearchParams(routeSearch).get('stage');
  const stageFilter: 'all' | 'cold' | 'warm' | 'active' =
    stageParam === 'all' || stageParam === 'cold' || stageParam === 'warm' || stageParam === 'active'
      ? stageParam
      : 'active';
  // A typed search has to show customers and leads in every stage. The Active
  // tab is the default, and leaving it on would hide a warm or cold lead.
  const searchingPeople = debouncedSearch.trim().length > 0;
  const effectiveStage = searchingPeople ? 'all' : stageFilter;
  const stageOf = (person: { engagement?: string }) => person.engagement === 'cold' || person.engagement === 'warm' ? person.engagement : 'active';
  const selectStage = (stage: 'all' | 'cold' | 'warm' | 'active') => {
    const params = new URLSearchParams(routeSearch);
    params.delete('tab');
    params.delete('action');
    if (stage === 'active') params.delete('stage');
    else params.set('stage', stage);
    const qs = params.toString();
    const base = directory === 'leads' ? '/leads' : '/customers';
    setLocation(qs ? `${base}?${qs}` : base);
  };
  const [createKind, setCreateKind] = useState<'customer' | 'lead'>('customer');
  const qc = useQueryClient();
  const [reminderFailureFilter, setReminderFailureFilter] = useState(false);
  const [openBalanceFilter, setOpenBalanceFilter] = useState(false);
  const [typeFilter, setTypeFilter] = useState('all');
  const [tagFilter, setTagFilter] = useState('__all__');
  const [archiveView, setArchiveView] = useState<'active' | 'archived' | 'all' | 'hidden'>('active');
  const [sortField, setSortField] = useState<'name' | 'totalSpend' | 'createdAt' | 'lastServiceDate'>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const customerPageSize = 200;
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<Set<number>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleteConfirmation, setBulkDeleteConfirmation] = useState('');
  const [customerToArchive, setCustomerToArchive] = useState<{ id: number; name: string; archived: boolean } | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);

  const [creating, setCreating] = useState(false);
  const [transferCustomer, setTransferCustomer] = useState<{ id: number; name: string } | null>(null);
  const [form, setForm] = useState<FormData>(BLANK);
  const [accountKind, setAccountKind] = useState<AccountKind>('person');
  const [contacts, setContacts] = useState<AccountContactDraft[]>([]);
  const resetAccount = () => { setAccountKind('person'); setContacts([]); };
  const [createCampaignId, setCreateCampaignId] = useState('');
  const [availableCampaigns, setAvailableCampaigns] = useState<{ id: number; name: string }[]>([]);

  useEffect(() => {
    customFetch<{ id: number; name: string }[]>('/api/marketing/campaigns')
      .then(data => setAvailableCampaigns((data ?? []).map((c: any) => ({ id: c.id, name: c.name }))))
      .catch(() => {});
  }, []);
  const [useMailingAsService, setUseMailingAsService] = useState(true);
  const [noCardFilter, setNoCardFilter] = useState(false);
  const [addPaymentMethod, setAddPaymentMethod] = useState(false);
  const [stripePromise, setStripePromise] = useState<Promise<StripeInstance | null> | null>(null);
  const cardSetupRef = useRef<CardSetupSectionHandle>(null);
  const selectMailingAddress = useCallback((item: AddressSuggestion) => {
    setForm(current => {
      const next = {
        ...current,
        billingAddress: item.address,
        billingCity: item.city ?? '',
        billingState: item.state ?? '',
        billingZip: item.zip ?? '',
      };
      if (!useMailingAsService) return next;
      return {
        ...next,
        physicalAddress: item.address,
        physicalCity: item.city ?? '',
        physicalState: item.state ?? '',
        physicalZip: item.zip ?? '',
        physicalLat: item.lat?.toString() ?? '',
        physicalLng: item.lng?.toString() ?? '',
      };
    });
  }, [useMailingAsService]);

  // Load Stripe publishable key when the user opts to add a payment method
  useEffect(() => {
    if (!addPaymentMethod || stripePromise) return;
    customFetch<{ publishableKey: string | null }>('/api/stripe/config')
      .then(({ publishableKey }) => { if (publishableKey) setStripePromise(loadStripe(publishableKey)); })
      .catch(() => {});
  }, [addPaymentMethod, stripePromise]);

  // Open create sheet from ?action=create, and send the old Leads tab to /leads.
  useEffect(() => {
    const params = new URLSearchParams(routeSearch);
    if (params.get('tab') === 'leads' && location !== '/leads') {
      params.delete('tab');
      const qs = params.toString();
      setLocation(`/leads${qs ? `?${qs}` : ''}`, { replace: true });
      return;
    }
    if (params.get('action') === 'create') {
      setCreateKind(location === '/leads' ? 'lead' : 'customer');
      setCreating(true);
      setForm(BLANK);
      setAccountKind('person');
      setContacts([]);
      setUseMailingAsService(true);
      params.delete('action');
      const qs = params.toString();
      const base = location === '/leads' ? '/leads' : '/customers';
      setLocation(qs ? `${base}?${qs}` : base, { replace: true });
    }
  }, [routeSearch, location, setLocation]);

  const queryParams = {
    q: debouncedSearch || undefined,
    limit: customerPageSize,
    hasReminderFailure: reminderFailureFilter ? true : undefined,
    includeArchived: archiveView === 'all' ? true : undefined,
    archivedOnly: archiveView === 'archived' ? true : undefined,
    activeOnly: archiveView === 'active' ? true : undefined,
    includeHidden: archiveView === 'hidden' ? true : undefined,
    hiddenOnly: archiveView === 'hidden' ? true : undefined,
    recordKind: debouncedSearch ? 'all' : directory === 'leads' ? 'lead' : 'customer',
  };

  const customerPages = useInfiniteQuery({
    queryKey: getListCustomersQueryKey(queryParams as Parameters<typeof listCustomers>[0]),
    initialPageParam: 1,
    queryFn: ({ pageParam }) => listCustomers({ ...queryParams, page: pageParam } as Parameters<typeof listCustomers>[0]),
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((sum, page) => sum + (page.items?.length ?? 0), 0);
      if (!lastPage.items?.length || loaded >= (lastPage.total ?? 0)) return undefined;
      return allPages.length + 1;
    },
  });
  useEffect(() => {
    if (customerPages.hasNextPage && !customerPages.isFetchingNextPage) void customerPages.fetchNextPage();
  }, [customerPages.hasNextPage, customerPages.isFetchingNextPage, customerPages.fetchNextPage]);
  const data = customerPages.data ? {
    items: customerPages.data.pages.flatMap(page => page.items),
    total: customerPages.data.pages[0]?.total ?? 0,
    customerLimit: (customerPages.data.pages[0] as { customerLimit?: number | null }).customerLimit ?? null,
    activeCustomerCount: (customerPages.data.pages[0] as { activeCustomerCount?: number }).activeCustomerCount ?? 0,
  } : undefined;
  const isLoading = customerPages.isLoading;
  const loadingMoreCustomers = customerPages.hasNextPage || customerPages.isFetchingNextPage;
  const { data: settings } = useGetTenantSettings({ query: { queryKey: getGetTenantSettingsQueryKey() } });
  useEffect(() => {
    if (!creating || !settings?.businessState) return;
    const defaultState = toStateAbbr(settings.businessState);
    setForm(current => ({ ...current, physicalState: current.physicalState || defaultState, billingState: current.billingState || defaultState }));
  }, [creating, settings?.businessState]);

  const createCustomer = useCreateCustomer();
  const deleteCustomer = useDeleteCustomer();
  const { data: bizTags = [] } = useListTags({ query: { queryKey: getListTagsQueryKey() } });
  const activeFields = getActiveCustomerFields(settings);
  const customerTypeField = activeFields.find(f => f.key === 'customerType');
  const referralSourceField = activeFields.find(f => f.key === 'referralSource');
  const showCustomerType = isCustomerFieldVisible(activeFields, 'customerType');
  const showReferralSource = isCustomerFieldVisible(activeFields, 'referralSource');
  const customerTypeOptions = customerTypeField?.options?.length
    ? customerTypeField.options
    : ['residential', 'commercial', 'hoa', 'government', 'other'];
  const { data: ads = [] } = useAds();
  const referralSourceOptions = Array.from(new Set([
    ...(referralSourceField?.options?.length
      ? referralSourceField.options
      : ['Google', 'Word of Mouth', 'Flyer', 'Repeat Customer', 'Social Media', 'Referral', 'Other']),
    CUSTOMER_REFERRAL_SOURCE,
    EMPLOYEE_ACQUISITION_SOURCE,
    DOOR_HANGER_SOURCE,
    'text', 'email', 'postcard', 'billboard', 'yard_sign',
    ...ads.filter(ad => ad.status === 'active').map(ad => ad.source),
  ]));

  useEffect(() => {
    setSelectedCustomerIds(new Set());
  }, [debouncedSearch, reminderFailureFilter, openBalanceFilter, noCardFilter, typeFilter, tagFilter, archiveView, stageFilter, directory]);

  const visibleCustomers = (data?.items ?? [])
    // Defensive: never show archived or merged rows in the Active view, even from stale cache.
    .filter(c => {
      const hidden = Boolean((c as any).hiddenAt);
      if (archiveView === 'hidden') return hidden;
      if (hidden) return false;
      return archiveView !== 'active' || (!(c as any).archivedAt && !(c as any).mergedIntoCustomerId);
    })
    .filter(c => typeFilter === 'all' || (c as any).customerType === typeFilter)
    .filter(c => !openBalanceFilter || ((c as any).paymentStanding?.overdueAmount ?? 0) > 0)
    .filter(c => tagFilter === '__all__' || ((c as any).tags ?? []).some((tag: string) => tagMatchKey(tag) === tagMatchKey(tagFilter)))
    .filter(c => !noCardFilter || (!(c as any).hasPaymentMethod && !(c as any).noCardAlertSilenced))
    .sort((a, b) => {
      let cmp = 0;
      if (sortField === 'name') cmp = a.name.localeCompare(b.name);
      else if (sortField === 'totalSpend') cmp = ((a as any).totalSpend ?? 0) - ((b as any).totalSpend ?? 0);
      else if (sortField === 'createdAt') cmp = new Date((a as any).createdAt ?? 0).getTime() - new Date((b as any).createdAt ?? 0).getTime();
      else if (sortField === 'lastServiceDate') cmp = new Date((a as any).lastServiceDate ?? 0).getTime() - new Date((b as any).lastServiceDate ?? 0).getTime();
      return sortDir === 'asc' ? cmp : -cmp;
    });
  const viewingArchived = archiveView === 'archived';
  const viewingHidden = archiveView === 'hidden';
  const viewingAll = archiveView === 'all';
  const skipStageFilter = effectiveStage === 'all' || viewingArchived || viewingHidden;
  const listedCustomers = viewingArchived || viewingHidden || (skipStageFilter && !viewingAll)
    ? visibleCustomers
    : visibleCustomers.filter(customer => {
      const archived = Boolean((customer as { archivedAt?: string | null }).archivedAt);
      if (viewingAll) return archived || effectiveStage === 'all' || stageOf(customer as { engagement?: string }) === effectiveStage;
      return !archived && stageOf(customer as { engagement?: string }) === effectiveStage;
    });
  const listCount = skipStageFilter && !viewingAll ? (data?.total ?? listedCustomers.length) : listedCustomers.length;
  const listNoun = viewingArchived
    ? (directory === 'leads' ? 'archived lead' : 'archived customer')
    : viewingHidden
    ? (directory === 'leads' ? 'hidden lead' : 'hidden customer')
    : searchingPeople
    ? 'person'
    : directory === 'leads' ? 'lead' : 'customer';
  const listNounPlural = viewingArchived
    ? (directory === 'leads' ? 'archived leads' : 'archived customers')
    : viewingHidden
    ? (directory === 'leads' ? 'hidden leads' : 'hidden customers')
    : searchingPeople
    ? 'people'
    : directory === 'leads' ? 'leads' : 'customers';
  const countPrefix = skipStageFilter || viewingArchived || viewingHidden || viewingAll ? '' : `${effectiveStage} `;
  const allVisibleSelected = listedCustomers.length > 0 && listedCustomers.every(customer => selectedCustomerIds.has(customer.id));
  const toggleCustomerSelection = (customerId: number, selected: boolean) => {
    setSelectedCustomerIds(current => {
      const next = new Set(current);
      if (selected) next.add(customerId);
      else next.delete(customerId);
      return next;
    });
  };

  const toggleVisibleCustomers = (selected: boolean) => {
    setSelectedCustomerIds(current => {
      const next = new Set(current);
      for (const customer of listedCustomers) {
        if (selected) next.add(customer.id);
        else next.delete(customer.id);
      }
      return next;
    });
  };

  const handleBulkDelete = async () => {
    const ids = [...selectedCustomerIds];
    const failedIds: number[] = [];
    let deletedCount = 0;
    for (const id of ids) {
      try {
        await deleteCustomer.mutateAsync({ id });
        deletedCount++;
      } catch {
        failedIds.push(id);
      }
    }
    await qc.invalidateQueries({ queryKey: ['customers'] });
    setSelectedCustomerIds(new Set(failedIds));
    setBulkDeleteOpen(false);
    setBulkDeleteConfirmation('');
    if (deletedCount > 0) toast.success(`Permanently deleted ${deletedCount} customer${deletedCount === 1 ? '' : 's'}`);
    if (failedIds.length > 0) {
      toast.error(`${failedIds.length} customer${failedIds.length === 1 ? '' : 's'} could not be deleted because related records still exist`);
    }
  };

  const setField = (key: string, val: string | boolean) => setForm(f => ({ ...f, [key]: val }));
  const removeTag = (tag: string) => setForm(f => ({ ...f, tags: toggleLibraryTag((f.tags as string[]) ?? [], tag) }));

  const [creating_busy, setCreatingBusy] = useState(false);
  const [duplicateCustomer, setDuplicateCustomer] = useState<{ existing: DuplicateCustomerDetails; incoming: DuplicateCustomerDetails } | null>(null);
  const [propertyConflict, setPropertyConflict] = useState<{ error?: string; action?: string; property?: { address?: string; customerName?: string | null; isArchived?: boolean } } | null>(null);
  const pendingCreateBody = useRef<Record<string, unknown> | null>(null);

  const handleCreate = async (allowPossibleDuplicate = false, confirmPropertyTransfer = false) => {
    const submitted: FormData = useMailingAsService
      ? {
          ...form,
          physicalAddress: form.billingAddress,
          physicalCity: form.billingCity,
          physicalState: form.billingState,
          physicalZip: form.billingZip,
        }
      : form;
    // Validate required fields according to the tenant's field configuration
    const missing = activeFields
      .filter(f => f.required && !(submitted[f.key] as string | undefined)?.trim())
      .map(f => f.label);
    // Name is always required as a hard minimum
    const creatingLead = createKind === 'lead';
    if (!(submitted.name as string | undefined)?.trim()) {
      toast.error(creatingLead ? 'Lead name is required' : 'Customer name is required');
      return;
    }
    if (creatingLead && !(submitted.email as string | undefined)?.trim() && !(submitted.phone as string | undefined)?.trim()) {
      toast.error('Add a phone number or an email address');
      return;
    }
    if (!creatingLead && !(submitted.billingAddress as string | undefined)?.trim()) {
      toast.error('Mailing address is required');
      return;
    }
    if (!creatingLead && !(submitted.physicalAddress as string | undefined)?.trim()) {
      toast.error('Service property address is required');
      return;
    }
    if (!creatingLead && missing.length > 0) {
      toast.error(`Required: ${missing.join(', ')}`);
      return;
    }
    const customFieldValues: Record<string, string> = {};
    const body: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(submitted)) {
      if (k.startsWith('cf_')) customFieldValues[k.slice(3)] = v as string;
      else body[k] = v;
    }
    body.physicalPropertyType = 'residential';
    body.allowPossibleDuplicate = allowPossibleDuplicate === true;
    if (confirmPropertyTransfer) body.confirmPropertyTransfer = true;
    body.forceCreate = allowPossibleDuplicate === true;
    pendingCreateBody.current = body;
    body.physicalState = toStateAbbr(String(submitted.physicalState || ''));
    body.billingState = toStateAbbr(String(submitted.billingState || ''));
    body.physicalLat = submitted.physicalLat ? Number(submitted.physicalLat) : undefined;
    body.physicalLng = submitted.physicalLng ? Number(submitted.physicalLng) : undefined;
    body.customFieldValues = customFieldValues;
    body.accountKind = accountKind;
    if (accountKind === 'business') body.contacts = contacts;
    body.referringCustomerId = form.referringCustomerId ? Number(form.referringCustomerId) : undefined;
    delete body.referringCustomerName;
    body.acquiredByEmployeeId = form.acquiredByEmployeeId ? Number(form.acquiredByEmployeeId) : undefined;
    body.doorHangerVisitId = form.doorHangerVisitId ? Number(form.doorHangerVisitId) : undefined;
    if (createCampaignId) body.acquiredFromCampaignId = parseInt(createCampaignId, 10);
    if (creatingLead) {
      body.recordKind = 'lead';
      body.engagement = 'warm';
      for (const key of ['billingAddress', 'billingCity', 'billingState', 'billingZip', 'physicalAddress', 'physicalCity', 'physicalState', 'physicalZip']) {
        if (typeof body[key] !== 'string' || !String(body[key]).trim()) delete body[key];
      }
      if (!body.physicalAddress) {
        delete body.physicalLat;
        delete body.physicalLng;
        delete body.physicalPropertyType;
      }
    }

    setCreatingBusy(true);
    try {
      const customer = await createCustomer.mutateAsync(
        { data: body as unknown as Parameters<typeof createCustomer.mutate>[0]['data'] },
      );
      // Optionally attach a payment method right after creation
      if (addPaymentMethod && cardSetupRef.current?.cardComplete) {
        try {
          await cardSetupRef.current.setupCard(customer.id);
          toast.success(`Customer "${customer.name}" created with card saved`);
        } catch (e) {
          toast.warning(`Customer created — card setup failed: ${(e as Error).message}`);
        }
      } else {
        toast.success(`${creatingLead ? 'Lead' : 'Customer'} "${customer.name}" created`);
      }
      qc.invalidateQueries({ queryKey: getListCustomersQueryKey() });
      setCreating(false);
      setDuplicateCustomer(null);
      setForm(BLANK);
      resetAccount();
      setUseMailingAsService(true);
      setCreateCampaignId('');
      if (canManageOffice) setTransferCustomer({ id: customer.id, name: customer.name });
      else setLocation(`/customers/${customer.id}`);
    } catch (error) {
      const detail = (error as { status?: number; data?: { error?: string; code?: string; action?: string; existingCustomerId?: number; existingCustomer?: DuplicateCustomerDetails; property?: { address?: string; customerName?: string | null; isArchived?: boolean } } }).data;
      const status = (error as { status?: number }).status;
      if (status === 409 && detail?.code === 'property_exists') {
        setPropertyConflict({ error: detail.error, action: detail.action, property: detail.property });
      } else if (status === 402) {
        toast.error(detail?.error || 'This plan has reached its customer limit. Upgrade the software plan to add more.');
      } else if (status === 409 && detail?.existingCustomer) {
        const address = [form.physicalAddress, form.physicalCity, form.physicalState, form.physicalZip].filter(Boolean).join(', ');
        setDuplicateCustomer({
          existing: detail.existingCustomer,
          incoming: {
            name: String(form.name ?? ''),
            email: String(form.email ?? ''),
            phone: String(form.phone ?? ''),
            address,
          },
        });
      } else if (status === 409 && detail?.existingCustomerId) {
        try {
          const existing = await customFetch<DuplicateCustomerDetails & { physicalAddress?: string | null; physicalCity?: string | null; physicalState?: string | null; physicalZip?: string | null }>(`/api/customers/${detail.existingCustomerId}`);
          const address = [form.physicalAddress, form.physicalCity, form.physicalState, form.physicalZip].filter(Boolean).join(', ');
          setDuplicateCustomer({
            existing: {
              ...existing,
              address: existing.address || [existing.physicalAddress, existing.physicalCity, existing.physicalState, existing.physicalZip].filter(Boolean).join(', '),
            },
            incoming: { name: String(form.name ?? ''), email: String(form.email ?? ''), phone: String(form.phone ?? ''), address },
          });
        } catch {
          toast.error(detail.error || 'Duplicate customer detected');
        }
      } else {
        toast.error(detail?.error || 'Failed to create customer. Your entries are still here; please try again.');
      }
    } finally {
      setCreatingBusy(false);
    }
  };

  const handleMergeDuplicate = async () => {
    const existingId = duplicateCustomer?.existing.id;
    const body = pendingCreateBody.current;
    if (!existingId || !body) return;
    setCreatingBusy(true);
    try {
      const created = await createCustomer.mutateAsync({
        data: { ...body, allowPossibleDuplicate: true, forceCreate: true } as unknown as Parameters<typeof createCustomer.mutate>[0]['data'],
      });
      await customFetch('/api/customers/merge', {
        method: 'POST',
        body: JSON.stringify({ primaryCustomerId: existingId, duplicateCustomerId: created.id }),
      });
      qc.invalidateQueries({ queryKey: getListCustomersQueryKey() });
      toast.success('Customer records merged successfully');
      setDuplicateCustomer(null);
      setCreating(false);
      setForm(BLANK);
      resetAccount();
      setUseMailingAsService(true);
      setCreateCampaignId('');
      setLocation(`/customers/${existingId}`);
    } catch (error) {
      const detail = (error as { data?: { error?: string } }).data;
      toast.error(detail?.error || 'Could not merge these customers. Your entries are still here.');
    } finally {
      setCreatingBusy(false);
    }
  };

  const moveEngagement = async (id: number, engagement: string) => {
    try {
      await customFetch(`/api/customers/${id}`, { method: 'PATCH', body: JSON.stringify({ engagement }) });
      await qc.invalidateQueries({ queryKey: ['/api/customers'] });
      toast.success(`Moved to ${engagement}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not change this group');
    }
  };
  const promoteLead = async (id: number, name: string) => {
    try {
      await customFetch(`/api/customers/${id}/promote`, { method: 'POST' });
      await qc.invalidateQueries({ queryKey: ['/api/customers'] });
      toast.success(`${name} is now a customer`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not move this lead to customers');
    }
  };
  const stages = [
    { id: 'cold', label: 'Cold', hint: 'Kept on file. Staff can still contact them.' },
    { id: 'warm', label: 'Warm', hint: 'Interested, and not in an active job yet.' },
    { id: 'active', label: 'Active', hint: directory === 'leads' ? 'Being worked now. Accepting an estimate, scheduling or performing a job, or paying an invoice moves them to customers.' : 'Current customers.' },
  ] as const;
  const stagesOnPage = viewingArchived
    ? [{ id: 'archived', label: 'Archived', hint: directory === 'leads' ? 'Archived leads. History stays on the record.' : 'Archived customers. History stays on the record.' }]
    : viewingHidden
    ? [{ id: 'hidden', label: 'Hidden', hint: directory === 'leads' ? 'Hidden leads.' : 'Hidden customers.' }]
    : [
      ...(effectiveStage === 'all' ? stages : stages.filter(stage => stage.id === effectiveStage))
        .filter(stage => !searchingPeople || visibleCustomers.some(customer => !(customer as { archivedAt?: string | null }).archivedAt && stageOf(customer as { engagement?: string }) === stage.id)),
      ...(archiveView === 'all' && visibleCustomers.some(customer => (customer as { archivedAt?: string | null }).archivedAt)
        ? [{ id: 'archived' as const, label: 'Archived', hint: directory === 'leads' ? 'Archived leads. History stays on the record.' : 'Archived customers. History stays on the record.' }]
        : []),
    ];

  return (
    <div className="space-y-6 animate-in fade-in duration-500" data-testid={directory === 'leads' ? 'page-leads' : 'page-customers'}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">{directory === 'leads' ? 'Leads' : 'Customers'}</h1>
          <p className="text-muted-foreground mt-1">{directory === 'leads' ? 'People who contacted the company for work. They become active customers when they accept an estimate, a job is scheduled or performed, or an invoice is paid. Declined work stays a lead.' : 'People who accepted an estimate, have a scheduled or performed job, or paid an invoice, plus customers added directly.'}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {directory === 'customers' && (
          <ImportExportControls
            entity="customers"
            entityLabel="Customers"
            exportQuery={{ q: debouncedSearch || undefined, recordKind: 'customer', hasReminderFailure: reminderFailureFilter ? 'true' : undefined, ...(archiveView === 'all' ? { includeArchived: 'true' } : archiveView === 'archived' ? { archivedOnly: 'true' } : archiveView === 'hidden' ? { includeHidden: 'true', hiddenOnly: 'true' } : { activeOnly: 'true' }), ...(typeFilter !== 'all' ? { customerType: typeFilter } : {}) }}
            onImportComplete={() => qc.invalidateQueries({ queryKey: getListCustomersQueryKey() })}
          />
          )}
          {canManageOffice && (
            <Button variant="outline" title="Assign an existing or archived property to a customer" onClick={() => setTransferCustomer({ id: 0, name: '' })} className="gap-2">
              Transfer Property
            </Button>
          )}
          {directory === 'leads' ? (
            <Button title="Add someone who contacted the company for work" onClick={() => { setCreateKind('lead'); resetAccount(); setForm(f => ({ ...f, name: search.trim() || f.name })); setUseMailingAsService(true); setCreating(true); }} className="gap-2" data-testid="button-add-lead">
              <Plus className="w-4 h-4" /> New lead
            </Button>
          ) : (
            <Button title="Create a new customer" onClick={() => { setCreateKind('customer'); resetAccount(); setForm(f => ({ ...f, name: search.trim() || f.name })); setUseMailingAsService(true); setCreating(true); }} className="gap-2" data-testid="button-add-customer">
              <Plus className="w-4 h-4" /> New customer
            </Button>
          )}
        </div>
      </div>
      {archiveView !== 'archived' && archiveView !== 'hidden' && (
      <div className="flex flex-wrap gap-2" data-testid="stage-filters">
        {([
          { id: 'all', label: 'All' },
          { id: 'cold', label: 'Cold' },
          { id: 'warm', label: 'Warm' },
          { id: 'active', label: 'Active' },
        ] as const).map(stage => (
          <Button
            key={stage.id}
            variant={(searchingPeople ? stage.id === 'all' : stageFilter === stage.id) ? 'default' : 'outline'}
            onClick={() => selectStage(stage.id)}
            aria-pressed={searchingPeople ? stage.id === 'all' : stageFilter === stage.id}
            title={searchingPeople
              ? 'Search includes customers and leads in every stage'
              : stage.id === 'all'
              ? (directory === 'leads' ? 'Show all leads' : 'Show all customers')
              : `Show ${stage.label.toLowerCase()} ${directory === 'leads' ? 'leads' : 'customers'}`}
            data-testid={`stage-${stage.id}`}
          >
            {stage.label}
          </Button>
        ))}
      </div>
      )}

      <Card>
        <CardContent className="p-0">
          <div className="p-4 border-b flex flex-wrap items-center gap-4">
            <div className="relative min-w-64 flex-1 max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="Search by name, phone, email, property address, or call and dispatch notes..."
                title="Search customers and leads by name, company, email, phone, property address, or call and dispatch notes"
                className="pl-9 pr-8"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
              {search && <button title="Clear search" onClick={() => setSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"><X className="w-3.5 h-3.5" /></button>}
            </div>
            {data?.total != null && (
              <span className="text-sm text-muted-foreground whitespace-nowrap" title="People matching current filters">{listCount.toLocaleString()} {countPrefix}{debouncedSearch && !viewingArchived && !viewingHidden ? 'result' : listNoun}{listCount !== 1 ? 's' : ''}</span>
            )}
            {data?.customerLimit != null && data.activeCustomerCount >= data.customerLimit && (
              <span className="text-sm text-amber-700" title="New customers are blocked until the software plan is upgraded">Plan limit reached ({data.customerLimit.toLocaleString()} customers). Upgrade to add more.</span>
            )}
            <Select value={archiveView} onValueChange={value => setArchiveView(value as 'active' | 'archived' | 'all' | 'hidden')}>
              <SelectTrigger className="h-9 w-40 text-sm" title="Choose active, archived, hidden, or all customers" data-testid="select-customer-archive-view">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="archived">Archived</SelectItem>
                <SelectItem value="hidden">Hidden</SelectItem>
                <SelectItem value="all">All customers</SelectItem>
              </SelectContent>
            </Select>
            <Select value={typeFilter} onValueChange={setTypeFilter}>
              <SelectTrigger className="h-9 w-40 text-sm" title="Filter by customer type">
                <SelectValue placeholder="All types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                {customerTypeOptions.map(type => (
                  <SelectItem key={type} value={type} className="capitalize">{type}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant={reminderFailureFilter ? 'default' : 'outline'}
              size="sm"
              className="gap-2 shrink-0"
              title="Filter to customers with failed reminder emails"
              onClick={() => setReminderFailureFilter(v => !v)}
            >
              <AlertTriangle className="w-4 h-4" />
              Reminder Failures
              {reminderFailureFilter && data?.total != null && (
                <Badge variant="secondary" className="ml-1 bg-white/20 text-white border-0">{data.total}</Badge>
              )}
            </Button>
            <Button
              variant={openBalanceFilter ? 'default' : 'outline'}
              size="sm"
              className="gap-2 shrink-0"
              onClick={() => setOpenBalanceFilter(v => !v)}
              title="Show customers with unpaid invoices"
            >
              <DollarSign className="w-4 h-4" />
              Open Balance
            </Button>
            <Button
              variant={noCardFilter ? 'default' : 'outline'}
              size="sm"
              className="gap-2 shrink-0"
              onClick={() => setNoCardFilter(v => !v)}
              title="Show customers with no payment method on file"
            >
              <CreditCard className="w-4 h-4" />
              No Card
            </Button>
            {(() => {
              const libraryNames = (bizTags as Array<{ name: string }>).map(tag => tag.name);
              const allTags = attachSettingsTags((data?.items ?? []).flatMap(c => (c as any).tags ?? []) as string[], libraryNames).sort((a, b) => a.localeCompare(b));
              return allTags.length > 0 ? (
                <Select value={tagFilter} onValueChange={setTagFilter}>
                  <SelectTrigger className="h-9 w-36 text-sm" title="Filter by customer tag">
                    <SelectValue placeholder="All tags" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">All tags</SelectItem>
                    {allTags.map(tag => <SelectItem key={tag} value={tag}>{tag}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : null;
            })()}
            {(search || archiveView !== 'active' || typeFilter !== 'all' || reminderFailureFilter || openBalanceFilter || noCardFilter || tagFilter !== '__all__') && (
              <Button
                variant="ghost"
                size="sm"
                title="Reset all filters"
                className="gap-1.5 text-muted-foreground"
                onClick={() => { setSearch(''); setArchiveView('active'); setTypeFilter('all'); setReminderFailureFilter(false); setOpenBalanceFilter(false); setNoCardFilter(false); setTagFilter('__all__'); }}
              >
                <X className="w-3.5 h-3.5" /> Clear filters
              </Button>
            )}
          </div>
          {selectedCustomerIds.size > 0 && (
            <div className="px-4 py-3 border-b bg-destructive/5 flex items-center justify-between gap-4" data-testid="bulk-customer-actions">
              <div className="text-sm">
                <span className="font-semibold">{selectedCustomerIds.size}</span> customer{selectedCustomerIds.size === 1 ? '' : 's'} selected
              </div>
              <div className="flex items-center gap-2">
                {canManageOffice && <TemplateSendButton label="Send template" audience={{ customerIds: [...selectedCustomerIds], tag: tagFilter !== '__all__' ? tagFilter : undefined }} />}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedCustomerIds(new Set())}
                  data-testid="button-clear-customer-selection"
                >
                  Clear selection
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  className="gap-2"
                  onClick={() => setBulkDeleteOpen(true)}
                  data-testid="button-delete-selected-customers"
                >
                  <Trash2 className="w-4 h-4" />
                  Delete selected
                </Button>
              </div>
            </div>
          )}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">
                  <Checkbox
                    checked={allVisibleSelected ? true : selectedCustomerIds.size > 0 ? 'indeterminate' : false}
                    onCheckedChange={checked => toggleVisibleCustomers(checked === true)}
                    aria-label="Select all loaded customers"
                    data-testid="checkbox-select-page-customers"
                  />
                </TableHead>
                <TableHead className="cursor-pointer select-none hover:text-foreground" onClick={() => { if (sortField === 'name') setSortDir(d => d === 'asc' ? 'desc' : 'asc'); else { setSortField('name'); setSortDir('asc'); } }}>
                  Name {sortField === 'name' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
                </TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>Tags</TableHead>
                <TableHead className="text-right cursor-pointer select-none hover:text-foreground" onClick={() => { if (sortField === 'totalSpend') setSortDir(d => d === 'asc' ? 'desc' : 'asc'); else { setSortField('totalSpend'); setSortDir('desc'); } }}>
                  Total Spend {sortField === 'totalSpend' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
                </TableHead>
                <TableHead className="text-right cursor-pointer select-none hover:text-foreground" onClick={() => { if (sortField === 'lastServiceDate') setSortDir(d => d === 'asc' ? 'desc' : 'asc'); else { setSortField('lastServiceDate'); setSortDir('desc'); } }}>
                  Last Service {sortField === 'lastServiceDate' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
                </TableHead>
                <TableHead className="text-right cursor-pointer select-none hover:text-foreground" onClick={() => { if (sortField === 'createdAt') setSortDir(d => d === 'asc' ? 'desc' : 'asc'); else { setSortField('createdAt'); setSortDir('desc'); } }}>
                  Joined {sortField === 'createdAt' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
                </TableHead>
                <TableHead>Stage</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={9} className="text-center py-8 text-muted-foreground">Loading...</TableCell></TableRow>
              ) : customerPages.isError ? (
                <TableRow><TableCell colSpan={9} className="text-center py-8 text-muted-foreground">
                  The customer list could not be loaded. <button className="text-primary hover:underline" onClick={() => void customerPages.refetch()}>Try again</button>
                </TableCell></TableRow>
              ) : (
                stagesOnPage.map(stage => {
                  const people = stage.id === 'archived'
                    ? visibleCustomers.filter(customer => (customer as { archivedAt?: string | null }).archivedAt)
                    : stage.id === 'hidden'
                    ? visibleCustomers
                    : visibleCustomers.filter(customer => !(customer as { archivedAt?: string | null }).archivedAt && stageOf(customer as { engagement?: string }) === stage.id);
                  return (
                  <React.Fragment key={stage.id}>
                <TableRow data-testid={`section-${stage.id}`}>
                  <TableCell colSpan={9} className="bg-muted/40">
                    <div className="font-medium">{stage.label} <span className="text-muted-foreground font-normal">· {people.length}</span></div>
                    <div className="text-xs text-muted-foreground">{stage.hint}</div>
                  </TableCell>
                </TableRow>
                {people.length === 0 ? (
                  <TableRow><TableCell colSpan={9} className="text-sm text-muted-foreground">No one in {stage.label.toLowerCase()}.</TableCell></TableRow>
                ) : people.map(customer => {
                  const failure = (customer as any).lastReminderFailure as { channel: string; errorNote: string; failedAt: string } | null;
                  return (
                    <TableRow
                      key={customer.id}
                      className="cursor-pointer hover:bg-muted/50 group"
                      onClick={() => setLocation(`/customers/${customer.id}`)}
                    >
                      <TableCell onClick={event => event.stopPropagation()}>
                        <Checkbox
                          checked={selectedCustomerIds.has(customer.id)}
                          onCheckedChange={checked => toggleCustomerSelection(customer.id, checked === true)}
                          aria-label={`Select ${customer.name}`}
                          data-testid={`checkbox-customer-${customer.id}`}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <div className="font-medium truncate max-w-[200px]" title={customer.name}>{customer.name}</div>
                          {debouncedSearch && (
                            <Badge variant="outline" className="text-[10px] px-1.5 py-0 shrink-0" data-testid={`badge-kind-${customer.id}`}>
                              {(customer as { recordKind?: string }).recordKind === 'lead' ? 'Lead' : 'Customer'}
                            </Badge>
                          )}
                          {customer.autoInvoiceOnCompletion && (
                            <Badge variant="outline" className="gap-1 text-emerald-700 border-emerald-300 bg-emerald-50 text-[10px] px-1.5 py-0 shrink-0" title="Auto-invoice on job completion">
                              <Zap className="w-3 h-3" /> Auto-Invoice
                            </Badge>
                          )}
                          {(customer as any).archivedAt && (
                            <Badge variant="secondary" className="text-[10px] px-1.5 py-0 shrink-0" title="This customer is archived">
                              Archived
                            </Badge>
                          )}
                          {(customer as any).hasPaymentMethod ? (
                            <Badge variant="outline" className="gap-1 text-blue-600 border-blue-200 bg-blue-50 text-[10px] px-1.5 py-0 shrink-0 cursor-default" title="Saved payment method on file">
                              <CreditCard className="w-3 h-3" /> Card on file
                            </Badge>
                          ) : !(customer as any).noCardAlertSilenced ? (
                            <Badge variant="outline" className="gap-1 text-amber-600 border-amber-200 bg-amber-50 text-[10px] px-1.5 py-0 shrink-0" title="No payment method on file">
                              <CreditCard className="w-3 h-3" /> No card
                            </Badge>
                          ) : null}
                          {failure && (
                            <Badge variant="outline" className="gap-1 text-red-600 border-red-200 text-[10px] px-1.5 py-0 shrink-0" title={failure.errorNote ?? `Failed via ${failure.channel}`}>
                              <AlertTriangle className="w-3 h-3" /> Reminder failed · {failure.channel}
                            </Badge>
                          )}
                        </div>
                        {customer.company && <div className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5" title={`Company: ${customer.company}`}><Building className="w-3 h-3" />{customer.company}</div>}
                        {customer.listAddress && (
                          <div className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5" title={customer.listAddress} data-testid={`text-customer-address-${customer.id}`}>
                            <MapPin className="w-3 h-3 shrink-0" />
                            <span className="truncate max-w-[240px]">{customer.listAddress}</span>
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="text-sm flex flex-col gap-0.5">
                          {customer.phone && <a href={`tel:${customer.phone}`} title={`Call ${customer.phone}`} className="flex items-center gap-2 text-muted-foreground hover:text-primary" onClick={e => e.stopPropagation()}><Phone className="w-3 h-3" />{customer.phone}</a>}
                          {customer.email && <a href={`mailto:${customer.email}`} title={`Email ${customer.email}`} className="flex items-center gap-2 text-muted-foreground hover:text-primary" onClick={e => e.stopPropagation()}><Mail className="w-3 h-3" />{customer.email}</a>}
                        </div>
                      </TableCell>
                      <TableCell onClick={event => event.stopPropagation()}>
                        {(() => {
                          const rowTags = attachSettingsTags((customer as any).tags ?? [], (bizTags as Array<{ name: string }>).map(tag => tag.name));
                          if (rowTags.length === 0) return <span className="text-muted-foreground">-</span>;
                          return (
                            <div className="flex flex-wrap gap-1" data-testid={`text-customer-tags-${customer.id}`}>
                              {rowTags.map((tag: string) => (
                                <Badge key={tag} variant="outline" className="text-[10px] px-1.5 py-0 bg-violet-50 text-violet-700 border-violet-200 cursor-pointer hover:bg-violet-100" title={`Filter by tag: ${tag}`} onClick={() => setTagFilter(tag)}>{tag}</Badge>
                              ))}
                            </div>
                          );
                        })()}
                      </TableCell>
                      <TableCell className="text-right font-medium" title={`Total spend: $${(customer.totalSpend ?? 0).toLocaleString()}`}>${(customer.totalSpend ?? 0).toLocaleString()}</TableCell>
                      <TableCell className="text-right text-sm text-muted-foreground whitespace-nowrap" title={(customer as any).lastServiceDate ? new Date((customer as any).lastServiceDate).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : undefined}>
                        {(customer as any).lastServiceDate ? new Date((customer as any).lastServiceDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}
                      </TableCell>
                      <TableCell className="text-right text-sm text-muted-foreground whitespace-nowrap" title={customer.createdAt ? `Customer since ${new Date(customer.createdAt).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}` : undefined}>
                        {customer.createdAt ? new Date(customer.createdAt).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : '—'}
                      </TableCell>
                      <TableCell onClick={event => event.stopPropagation()}>
                        <div className="flex flex-col gap-2">
                          {(customer as { archivedAt?: string | null }).archivedAt ? (
                            <span className="text-sm text-muted-foreground" data-testid={`text-archived-stage-${customer.id}`}>Archived</span>
                          ) : (
                          <select
                            className="h-8 rounded-md border bg-background px-2 text-sm"
                            value={stageOf(customer as { engagement?: string })}
                            aria-label={`Move ${customer.name}`}
                            data-testid={`select-engagement-${customer.id}`}
                            onChange={event => void moveEngagement(customer.id, event.target.value)}
                          >
                            <option value="cold">Cold</option>
                            <option value="warm">Warm</option>
                            <option value="active">Active</option>
                          </select>
                          )}
                          {(directory === 'leads' || (customer as { recordKind?: string }).recordKind === 'lead') && canManageOffice && (
                            <Button size="sm" variant="outline" data-testid={`button-promote-${customer.id}`} onClick={() => void promoteLead(customer.id, customer.name)}>Move to customers</Button>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="w-12 p-1">
                        <div className="flex items-center justify-end opacity-0 group-hover:opacity-100 transition-opacity">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <button
                                title="Customer actions"
                                className="p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
                                onClick={e => e.stopPropagation()}
                              >
                                <MoreHorizontal className="w-4 h-4" />
                              </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" onClick={e => e.stopPropagation()}>
                              <DropdownMenuItem onClick={() => setLocation(`/schedule?action=create&customerId=${customer.id}`)}>
                                <Briefcase className="w-4 h-4 mr-2 text-muted-foreground" /> New Job
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => setLocation(`/financials?action=create&customerId=${customer.id}`)}>
                                <FileText className="w-4 h-4 mr-2 text-muted-foreground" /> New Invoice
                              </DropdownMenuItem>
                              {canManageOffice && (
                                <DropdownMenuItem
                                  data-testid={`button-archive-customer-${customer.id}`}
                                  onClick={() => setCustomerToArchive({
                                    id: customer.id,
                                    name: customer.name,
                                    archived: !!(customer as { archivedAt?: string | null }).archivedAt,
                                  })}
                                >
                                  {(customer as { archivedAt?: string | null }).archivedAt
                                    ? <><ArchiveRestore className="w-4 h-4 mr-2 text-muted-foreground" /> Restore</>
                                    : <><Archive className="w-4 h-4 mr-2 text-muted-foreground" /> Archive</>}
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                  </React.Fragment>
                  );
                })
              )}
            </TableBody>
          </Table>
          {data && (skipStageFilter && !viewingAll ? data.total > 0 : listedCustomers.length > 0) && (
            <div className="px-4 py-3 border-t flex items-center justify-between gap-4">
              <div className="text-sm text-muted-foreground" data-testid="text-customer-page-summary">
                Showing {(skipStageFilter && !viewingAll ? Math.min(data.items.length, data.total) : listedCustomers.length).toLocaleString()} of {listCount.toLocaleString()} {countPrefix}{listNounPlural}
                {loadingMoreCustomers ? ' — loading the rest…' : ''}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={bulkDeleteOpen} onOpenChange={open => {
        setBulkDeleteOpen(open);
        if (!open) setBulkDeleteConfirmation('');
      }}>
        <DialogContent data-testid="dialog-bulk-delete-customers">
          <DialogHeader>
            <DialogTitle>Permanently delete {selectedCustomerIds.size} customer{selectedCustomerIds.size === 1 ? '' : 's'}?</DialogTitle>
            <DialogDescription>
              This permanently removes the selected customers and any properties that have no dependent records. Customers with jobs, invoices, estimates, or other protected history will be left in place and reported as blocked. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label htmlFor="bulk-delete-confirmation" className="text-sm font-medium">
              Type DELETE to confirm
            </label>
            <Input
              id="bulk-delete-confirmation"
              value={bulkDeleteConfirmation}
              onChange={event => setBulkDeleteConfirmation(event.target.value)}
              placeholder="DELETE"
              autoComplete="off"
              data-testid="input-confirm-bulk-customer-delete"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBulkDeleteOpen(false)} disabled={deleteCustomer.isPending}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="gap-2"
              disabled={bulkDeleteConfirmation !== 'DELETE' || deleteCustomer.isPending}
              onClick={handleBulkDelete}
              data-testid="button-confirm-bulk-customer-delete"
            >
              <Trash2 className="w-4 h-4" />
              {deleteCustomer.isPending ? 'Deleting…' : 'Permanently delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Create Customer Sheet */}
      <Sheet open={creating} onOpenChange={setCreating}>
        <SheetContent className="w-[100vw] max-w-[100vw] sm:w-[75vw] sm:max-w-[75vw] overflow-y-auto">
      <Dialog open={!!propertyConflict} onOpenChange={open => { if (!open) setPropertyConflict(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{propertyConflict?.action === 'restore' ? 'Bring this property back' : 'This property already exists'}</DialogTitle>
            <DialogDescription>
              {propertyConflict?.property?.address ? `${propertyConflict.property.address}${propertyConflict.property.customerName ? ` is on ${propertyConflict.property.customerName}` : ''}. ` : ''}
              Transfer keeps the existing property and its satellite measurements. A second property is not created.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPropertyConflict(null)}>Cancel</Button>
            <Button data-testid="button-confirm-property-transfer" onClick={() => { setPropertyConflict(null); void handleCreate(false, true); }}>
              {propertyConflict?.action === 'restore' ? 'Restore property' : 'Confirm transfer'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <CustomerDuplicateDialog
        open={!!duplicateCustomer}
        existing={duplicateCustomer?.existing ?? null}
        incoming={duplicateCustomer?.incoming ?? null}
        busy={creating_busy}
        dismissLabel="Keep editing"
        onDismiss={() => setDuplicateCustomer(null)}
        onForceCreate={() => void handleCreate(true)}
        onMerge={() => void handleMergeDuplicate()}
      />
          <SheetHeader className="pb-4">
            <SheetTitle>{createKind === 'lead' ? 'New lead' : 'New customer'}</SheetTitle>
            <SheetDescription>{createKind === 'lead' ? 'Someone who contacted the company for work. A phone number or email is enough. They become an active customer when they accept an estimate, a job is scheduled or performed, or an invoice is paid.' : 'Fill in the customer\'s details below.'}</SheetDescription>
          </SheetHeader>

          <div className="space-y-6 pb-6">
            <Section title="Contact Information" icon={<User className="w-4 h-4" />}>
              <Field label={accountKind === 'business' ? 'Business name' : 'Full Name'} required={activeFields.find(f => f.key === 'name')?.required ?? true}>
                <Input title={accountKind === 'business' ? 'Business name shown on jobs, the schedule, and invoices' : "Customer's full name"} value={form.name as string} onChange={e => setField('name', e.target.value)} placeholder={accountKind === 'business' ? 'Acme Corp' : 'Jane Smith'} data-testid="input-customer-name" />
              </Field>
              <BusinessAccountSwitch business={accountKind === 'business'} onChange={business => setAccountKind(business ? 'business' : 'person')} testId="switch-business-account" />
              {accountKind === 'business' && <AccountContactsEditor contacts={contacts} onChange={setContacts} />}
              <div className="grid grid-cols-2 gap-4">
                <Field label="Email" required={activeFields.find(f => f.key === 'email')?.required ?? true}>
                  <Input type="email" title="Customer's email address for invoices and notifications" value={form.email as string} onChange={e => setField('email', e.target.value)} placeholder="jane@example.com" />
                </Field>
                <Field label="Phone" required={activeFields.find(f => f.key === 'phone')?.required ?? true}>
                  <Input title="Customer's primary phone number" value={form.phone as string} onChange={e => setField('phone', phoneInputValue(e.target.value))} placeholder="555-000-0000" />
                </Field>
              </div>
              <div className="space-y-2 rounded-lg border p-3" data-testid="new-customer-marketing-choices">
                <p className="text-sm font-medium">Marketing messages</p>
                <p className="text-xs text-muted-foreground">Schedule-change notices still use a phone or email on file. These choices are for marketing texts and emails.</p>
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>Receive texts</span>
                  <Switch checked={form.receiveTexts !== false} onCheckedChange={v => setField('receiveTexts', v)} data-testid="switch-receive-texts" />
                </label>
                <label className="flex items-center justify-between gap-3 text-sm">
                  <span>Receive emails</span>
                  <Switch checked={form.receiveEmails !== false} onCheckedChange={v => setField('receiveEmails', v)} data-testid="switch-receive-emails" />
                </label>
              </div>
              <CustomerMethodChoices
                delivery={methodsFromSettings(settings).deliveryMethods}
                contact={methodsFromSettings(settings).contactMethods}
                invoice={String(form.preferredInvoiceDelivery ?? '')}
                estimate={String(form.preferredEstimateDelivery ?? '')}
                contactMethod={String(form.preferredContactMethod ?? '')}
                onChange={(field, value) => setField(field, value)}
                testId="new-customer-methods"
              />
              {activeFields.filter(f => f.isBuiltIn && f.visible && f.key === 'secondaryPhone').map(f => (
                <Field key={f.key} label={f.label} required={f.required}>
                  <Input title="Customer's secondary or alternate phone number" value={form.secondaryPhone as string} onChange={e => setField('secondaryPhone', phoneInputValue(e.target.value))} placeholder="555-000-0001" />
                </Field>
              ))}
              {activeFields.filter(f => f.isBuiltIn && f.visible && f.key === 'company').map(f => (
                <Field key={f.key} label={f.label} required={f.required}>
                  <Input title="Customer's company or organization name" value={form.company as string} onChange={e => setField('company', e.target.value)} placeholder="Acme Corp" />
                </Field>
              ))}
              {showCustomerType && <Field label={customerTypeField?.label ?? 'Customer Type'} required={customerTypeField?.required}>
                  <Select value={form.customerType as string} onValueChange={v => setField('customerType', v)}>
                    <SelectTrigger title="Customer category (Residential, Commercial, HOA, etc.)"><SelectValue placeholder="Select type..." /></SelectTrigger>
                    <SelectContent>
                      {customerTypeOptions.map(type => (
                        <SelectItem key={type} value={type} className="capitalize">{type}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
              </Field>}
              {showReferralSource && <Field label={referralSourceField?.label ?? 'Referral Source'} required={referralSourceField?.required}>
                  <Select value={form.referralSource as string} onValueChange={v => {
                    setField('referralSource', v);
                    if (v !== CUSTOMER_REFERRAL_SOURCE) {
                      setForm(f => ({ ...f, referringCustomerId: '', referringCustomerName: '' }));
                    }
                    if (v !== EMPLOYEE_ACQUISITION_SOURCE && v !== DOOR_HANGER_SOURCE) setForm(f => ({ ...f, acquiredByEmployeeId: '', doorHangerVisitId: '' }));
                    else if (v !== DOOR_HANGER_SOURCE) setForm(f => ({ ...f, doorHangerVisitId: '' }));
                  }}>
                    <SelectTrigger title="How this customer found the business"><SelectValue placeholder="Select source..." /></SelectTrigger>
                    <SelectContent>
                      {referralSourceOptions.map(source => (
                        <SelectItem key={source} value={source}>
                          {source === CUSTOMER_REFERRAL_SOURCE ? 'Customer Referral' : sourceChoiceLabel(source, ads, sourceLabel)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
              </Field>}
              {showReferralSource && form.referralSource === CUSTOMER_REFERRAL_SOURCE && (
                <Field label="Referring Customer" required>
                  <ReferringCustomerPicker
                    value={form.referringCustomerId ? Number(form.referringCustomerId) : null}
                    selectedName={form.referringCustomerName as string}
                    onChange={customer => setForm(f => ({
                      ...f,
                      referringCustomerId: customer ? String(customer.id) : '',
                      referringCustomerName: customer?.name ?? '',
                    }))}
                  />
                </Field>
              )}
              {showReferralSource && (
                <AcquisitionAttributionFields
                  source={form.referralSource as string}
                  employeeId={(form.acquiredByEmployeeId as string) ?? ''}
                  visitId={(form.doorHangerVisitId as string) ?? ''}
                  onChange={p => setForm(f => ({ ...f, ...p }))}
                />
              )}
              {availableCampaigns.length > 0 && (
                <Field label="Acquired from Campaign">
                  <Select value={createCampaignId} onValueChange={setCreateCampaignId}>
                    <SelectTrigger title="Which marketing campaign brought this customer in?">
                      <SelectValue placeholder="None" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="">None</SelectItem>
                      {availableCampaigns.map(c => (
                        <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
            </Section>

            <Section title="Mailing / Billing Address" icon={<Home className="w-4 h-4" />}>
              <Field label="Street Address" required>
                <AddressAutocomplete title="Customer mailing or billing street address" value={form.billingAddress as string} onChange={value => setForm(current => {
                  const next = { ...current, billingAddress: value };
                  return useMailingAsService ? { ...next, physicalAddress: value, physicalLat: '', physicalLng: '' } : next;
                })} onSelect={selectMailingAddress} placeholder="123 Main St" />
              </Field>
              <div className="grid grid-cols-3 gap-4">
                <Field label="City">
                  <Input title="City" value={form.billingCity as string} onChange={e => { const value = e.target.value; setForm(current => useMailingAsService ? { ...current, billingCity: value, physicalCity: value } : { ...current, billingCity: value }); }} placeholder="Los Angeles" />
                </Field>
                <Field label="State">
                  <Input title="State name or abbreviation" value={form.billingState as string} onChange={e => { const value = e.target.value; setForm(current => useMailingAsService ? { ...current, billingState: value, physicalState: value } : { ...current, billingState: value }); }} placeholder="California or CA" maxLength={80} />
                </Field>
                <Field label="ZIP">
                  <Input title="ZIP/postal code" value={form.billingZip as string} onChange={e => { const value = e.target.value; setForm(current => useMailingAsService ? { ...current, billingZip: value, physicalZip: value } : { ...current, billingZip: value }); }} placeholder="90210" />
                </Field>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={useMailingAsService}
                  onChange={e => {
                    const checked = e.target.checked;
                    setUseMailingAsService(checked);
                    if (checked) setForm(current => ({ ...current, physicalAddress: current.billingAddress, physicalCity: current.billingCity, physicalState: current.billingState, physicalZip: current.billingZip, physicalLat: '', physicalLng: '' }));
                  }}
                />
                Use mailing address as service property
              </label>
              <Field label="Property nickname">
                <Input data-testid="input-property-nickname" title="Optional short name for the service property" maxLength={80} value={(form.propertyNickname as string) ?? ''} onChange={e => setField('propertyNickname', e.target.value)} placeholder="Optional name, such as North pasture" />
              </Field>
            </Section>
            {!useMailingAsService && (
              <Section title="Service Property Address" icon={<Home className="w-4 h-4" />}>
                <p className="text-xs text-muted-foreground">Use this when the billing address is a P.O. Box or office and the work happens somewhere else.</p>
                <Field label="Street Address" required>
                  <AddressAutocomplete title="Service property street address" value={form.physicalAddress as string} onChange={value => setForm(current => ({ ...current, physicalAddress: value, physicalLat: '', physicalLng: '' }))} onSelect={item => setForm(current => ({ ...current, physicalAddress: item.address, physicalCity: item.city ?? '', physicalState: item.state ?? '', physicalZip: item.zip ?? '', physicalLat: item.lat?.toString() ?? '', physicalLng: item.lng?.toString() ?? '' }))} placeholder="123 Main St" />
                </Field>
                <div className="grid grid-cols-3 gap-4">
                  <Field label="City"><Input value={form.physicalCity as string} onChange={e => setField('physicalCity', e.target.value)} /></Field>
                  <Field label="State"><Input maxLength={80} placeholder="State name or abbreviation" value={form.physicalState as string} onChange={e => setField('physicalState', e.target.value)} /></Field>
                  <Field label="ZIP"><Input value={form.physicalZip as string} onChange={e => setField('physicalZip', e.target.value)} /></Field>
                </div>
              </Section>
            )}

            {activeFields.some(f => f.key === 'notes' && f.visible) && (
              <Section title="Notes" icon={<FileText className="w-4 h-4" />}>
                <Textarea title="Internal notes about this customer (not visible to them)" value={form.notes as string} onChange={e => setField('notes', e.target.value)} placeholder="Internal notes about this customer..." className="min-h-[80px]" />
              </Section>
            )}

            {activeFields.some(f => f.key === 'tags' && f.visible) && (
              <Section title="Tags" icon={<Tag className="w-4 h-4" />}>
                {(bizTags as Array<{ id: number; name: string; color: string }>).length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {(bizTags as Array<{ id: number; name: string; color: string }>).map(bt => {
                      const selected = libraryTagSelected((form.tags as string[]) ?? [], bt.name);
                      return (
                        <button
                          key={bt.id}
                          type="button"
                          title={selected ? `Remove tag "${bt.name}"` : `Add tag "${bt.name}"`}
                          onClick={() => setForm(f => ({ ...f, tags: toggleLibraryTag((f.tags as string[]) ?? [], bt.name) }))}
                          className={`px-2.5 py-0.5 rounded-full text-xs font-medium border transition-all ${selected ? 'text-white border-transparent shadow-sm' : 'bg-transparent text-muted-foreground border-border hover:border-primary/50'}`}
                          style={selected ? { backgroundColor: bt.color, borderColor: bt.color } : {}}
                        >
                          {bt.name}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">Add tags in Settings, under Tags, then pick them here.</p>
                )}
                {((form.tags as string[]) ?? []).length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {((form.tags as string[]) ?? []).map(tag => {
                      const canonical = findSettingsTag(bizTags as Array<{ id: number; name: string; color: string }>, tag);
                      const label = canonical?.name ?? tag;
                      return (
                        <Badge key={label} variant="secondary" className="gap-1 pr-1 text-white" style={canonical ? { backgroundColor: canonical.color } : {}}>
                          {label}
                          <button onClick={() => removeTag(label)} title={`Remove tag "${label}"`} className="ml-1 hover:opacity-70"><X className="w-3 h-3" /></button>
                        </Badge>
                      );
                    })}
                  </div>
                )}
              </Section>
            )}

            {/* Custom fields */}
            {(() => {
              const customFields = activeFields.filter(f => !f.isBuiltIn && f.visible);
              if (!customFields.length) return null;
              return (
                <Section title="Additional Information">
                  {customFields.map(f => (
                    <Field key={f.key} label={f.label} required={f.required}>
                      {f.type === 'select' && f.options ? (
                        <Select value={form[`cf_${f.key}`] as string ?? ''} onValueChange={v => setField(`cf_${f.key}`, v)}>
                          <SelectTrigger><SelectValue placeholder={`Select ${f.label}...`} /></SelectTrigger>
                          <SelectContent>{f.options.map(o => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
                        </Select>
                      ) : f.type === 'textarea' ? (
                        <Textarea value={form[`cf_${f.key}`] as string ?? ''} onChange={e => setField(`cf_${f.key}`, e.target.value)} />
                      ) : (
                        <Input type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'} value={form[`cf_${f.key}`] as string ?? ''} onChange={e => setField(`cf_${f.key}`, e.target.value)} />
                      )}
                    </Field>
                  ))}
                </Section>
              );
            })()}

            {/* Payment Method — optional card capture at creation time */}
            <Section title="Payment Method" icon={<CreditCard className="w-4 h-4" />}>
              <div className="flex items-center gap-3 py-1">
                <input
                  id="add-pm-toggle"
                  type="checkbox"
                  checked={addPaymentMethod}
                  onChange={e => setAddPaymentMethod(e.target.checked)}
                  className="h-4 w-4 rounded border-input"
                />
                <label htmlFor="add-pm-toggle" className="text-sm cursor-pointer select-none">
                  Save a card on file for this customer
                </label>
              </div>
              {addPaymentMethod && (
                stripePromise ? (
                  <Elements stripe={stripePromise}>
                    <CardSetupSectionInner ref={cardSetupRef} />
                  </Elements>
                ) : (
                  <div className="text-xs text-muted-foreground py-2 flex items-center gap-2">
                    <span className="animate-spin inline-block w-3 h-3 border border-current border-t-transparent rounded-full" />
                    Loading payment form…
                  </div>
                )
              )}
            </Section>

            <Separator />
            <div className="flex gap-3 justify-end pt-2">
              <Button variant="outline" onClick={() => setCreating(false)}>Cancel</Button>
              <Button onClick={() => void handleCreate()} disabled={creating_busy} className="gap-2">
                <Save className="w-4 h-4" />
                {creating_busy ? 'Creating...' : createKind === 'lead' ? 'Create lead' : 'Create Customer'}
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
      <Dialog open={!!customerToArchive} onOpenChange={open => { if (!open) setCustomerToArchive(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{customerToArchive?.archived ? 'Restore customer?' : 'Archive customer?'}</DialogTitle>
            <DialogDescription>
              {customerToArchive?.archived
                ? `Restore ${customerToArchive.name}? Estimates, invoices, and jobs archived with this customer will also return to active lists.`
                : `Archive ${customerToArchive?.name}? Their estimates, invoices, and jobs will also be archived. All history will be retained.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={archiveBusy} onClick={() => setCustomerToArchive(null)}>Cancel</Button>
            <Button
              data-testid="button-confirm-archive-customer"
              disabled={archiveBusy}
              onClick={() => void (async () => {
                if (!customerToArchive) return;
                setArchiveBusy(true);
                try {
                  await customFetch(`/api/customers/${customerToArchive.id}`, {
                    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ archivedAt: customerToArchive.archived ? null : new Date().toISOString() }),
                  });
                  toast.success(customerToArchive.archived ? 'Customer restored' : 'Customer archived');
                  setCustomerToArchive(null);
                  qc.invalidateQueries({ queryKey: getListCustomersQueryKey() });
                } catch (error) {
                  toast.error(error instanceof Error ? error.message : 'Unable to update customer archive status');
                } finally {
                  setArchiveBusy(false);
                }
              })()}
            >
              {archiveBusy ? 'Saving…' : customerToArchive?.archived ? 'Restore customer' : 'Archive customer'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <PropertyTransferDialog
        open={transferCustomer != null}
        onOpenChange={open => {
          if (open) return;
          const customerId = transferCustomer && transferCustomer.id > 0 ? transferCustomer.id : null;
          setTransferCustomer(null);
          if (customerId) setLocation(`/customers/${customerId}`);
        }}
        presetCustomerId={transferCustomer && transferCustomer.id > 0 ? transferCustomer.id : undefined}
        presetCustomerName={transferCustomer && transferCustomer.id > 0 ? transferCustomer.name : undefined}
      />
    </div>
  );
}
