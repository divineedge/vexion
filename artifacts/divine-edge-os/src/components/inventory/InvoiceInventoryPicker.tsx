import { useEffect, useMemo, useState } from 'react';
import { Boxes, Check, ChevronsUpDown } from 'lucide-react';
import { customFetch } from '@workspace/api-client-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { cn } from '@/lib/utils';

export type InvoiceInventoryHit = {
  id: number;
  name: string;
  sku: string;
  quantity: number;
  unit: string;
  category?: string | null;
  description?: string | null;
  typeName?: string | null;
  sizeName?: string | null;
  material?: string | null;
  scheduleRating?: string | null;
  supplierName?: string | null;
  vendorName?: string | null;
  unitPrice?: number;
};

type SearchResult = {
  records: InvoiceInventoryHit[];
  suggestions?: InvoiceInventoryHit[];
  total: number;
  query: string;
  page: number;
  nextPage: number | null;
};

interface Props {
  value?: number | null;
  selectedName?: string | null;
  selectedSku?: string | null;
  suggestName?: string;
  suggestSku?: string;
  onSelect: (item: InvoiceInventoryHit) => void;
  onCreateNew?: () => void;
  placeholder?: string;
  disabled?: boolean;
  testId?: string;
  className?: string;
}

function hitLabel(item: InvoiceInventoryHit): string {
  return item.sku ? `${item.name} (${item.sku})` : item.name;
}

function hitSub(item: InvoiceInventoryHit): string {
  return [item.sku && `SKU ${item.sku}`, item.category, item.typeName, item.sizeName, item.material, item.scheduleRating, item.supplierName || item.vendorName, `${item.quantity} ${item.unit}`.trim()]
    .filter(Boolean)
    .join(' · ');
}

function skuHint(value?: string): string {
  if (!value) return '';
  for (const token of value.split(/[^A-Za-z0-9-]+/)) {
    if (token.length >= 3 && /[0-9]/.test(token) && /[A-Za-z]/.test(token)) return token;
  }
  return '';
}

function searchUrl(query: string, page: number, value: number | null | undefined, suggestName?: string, suggestSku?: string): string {
  const params = new URLSearchParams();
  if (query.trim()) params.set('q', query.trim());
  params.set('page', String(page));
  params.set('limit', '50');
  if (value) params.set('id', String(value));
  if (suggestName?.trim()) params.set('suggestName', suggestName.trim());
  const sku = suggestSku?.trim() || skuHint(suggestName);
  if (sku) params.set('suggestSku', sku);
  return `/api/vendor-documents/inventory-search?${params}`;
}

/** Tenant-wide inventory picker. Staff can search or page through every existing part. */
export function InvoiceInventoryPicker({
  value, selectedName, selectedSku, suggestName, suggestSku, onSelect, onCreateNew,
  placeholder = 'Search inventory by name, SKU, size, material, or schedule', disabled, testId, className,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<InvoiceInventoryHit[]>([]);
  const [suggestions, setSuggestions] = useState<InvoiceInventoryHit[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = (nextQuery: string, nextPageNumber: number, append: boolean) => {
    setLoading(true);
    setError('');
    return customFetch<SearchResult>(searchUrl(nextQuery, nextPageNumber, value, suggestName, suggestSku))
      .then((data: SearchResult) => {
        setHits(current => append ? [...current, ...(data.records ?? []).filter(row => !current.some(item => item.id === row.id))] : (data.records ?? []));
        setSuggestions(data.suggestions ?? []);
        setTotal(Number(data.total ?? 0));
        setPage(Number(data.page ?? nextPageNumber));
        setNextPage(data.nextPage ?? null);
      })
      .catch((cause: unknown) => {
        if (!append) setHits([]);
        setSuggestions([]);
        setTotal(0);
        setNextPage(null);
        setError(cause instanceof Error ? cause.message : 'Could not search inventory.');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!open) return;
    const handle = window.setTimeout(() => { void load(query, 1, false); }, 200);
    return () => window.clearTimeout(handle);
  }, [open, query, value, suggestName, suggestSku]);

  const selected = useMemo(() => hits.find(item => item.id === value) ?? suggestions.find(item => item.id === value) ?? null, [hits, suggestions, value]);
  const triggerLabel = selected
    ? hitLabel(selected)
    : value && selectedName
      ? (selectedSku ? `${selectedName} (${selectedSku})` : selectedName)
      : placeholder;
  const suggestionIds = new Set(suggestions.map(item => item.id));
  const browseHits = hits.filter(item => query.trim() || !suggestionIds.has(item.id));

  const renderHit = (item: InvoiceInventoryHit) => (
    <CommandItem
      key={item.id}
      value={`${item.id}-${item.sku}`}
      onSelect={() => { onSelect(item); setOpen(false); setQuery(''); }}
      className="text-xs"
    >
      <Check className={cn('mr-2 h-3.5 w-3.5 shrink-0', value === item.id ? 'opacity-100' : 'opacity-0')} />
      <div className="flex-1 min-w-0">
        <div className="truncate">{item.name}</div>
        <div className="text-[10px] text-muted-foreground truncate">{hitSub(item)}</div>
      </div>
      {item.unitPrice != null && <span className="ml-2 text-muted-foreground shrink-0 tabular-nums">${Number(item.unitPrice).toFixed(2)}</span>}
    </CommandItem>
  );

  return (
    <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setQuery(''); }} modal>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label="Search inventory parts"
          data-testid={testId}
          disabled={disabled}
          className={cn(
            'flex h-8 w-full items-center gap-1 rounded-md border border-input bg-background px-2.5 text-xs text-left',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed',
            className,
          )}
        >
          <Boxes className="w-3 h-3 text-muted-foreground" />
          <span className={cn('flex-1 truncate', !value && 'text-muted-foreground')}>{triggerLabel}</span>
          <ChevronsUpDown className="h-3.5 w-3.5 opacity-50 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent data-picker-portal="" className="p-0 w-[min(380px,90vw)]" align="start">
        <Command shouldFilter={false}>
          <CommandInput
            placeholder="Search name, SKU, category, type, size, or vendor..."
            className="text-xs"
            value={query}
            onValueChange={setQuery}
            data-testid={testId ? `${testId}-search` : undefined}
          />
          <CommandList className="max-h-72">
            <CommandEmpty className="py-4 text-center text-xs text-muted-foreground">
              {loading ? 'Loading inventory…' : error || (query.trim() ? 'No parts match that search.' : 'No inventory items yet.')}
            </CommandEmpty>
            {!query.trim() && suggestions.length > 0 && (
              <CommandGroup heading="Likely matches">
                {suggestions.map(renderHit)}
              </CommandGroup>
            )}
            <CommandGroup heading={query.trim() ? 'Search results' : 'All inventory'}>
              {browseHits.map(renderHit)}
            </CommandGroup>
          </CommandList>
          <div className="border-t px-3 py-2 space-y-2">
            <p className="text-[10px] text-muted-foreground">
              {total ? `Showing ${Math.min(hits.length, total)} of ${total} parts.` : 'Browse or search the full inventory list.'}
            </p>
            {nextPage && (
              <button
                type="button"
                className="w-full rounded border px-2 py-1 text-xs"
                data-testid={testId ? `${testId}-more` : undefined}
                disabled={loading}
                onClick={() => void load(query, nextPage, true)}
              >
                {loading ? 'Loading…' : 'Show more inventory'}
              </button>
            )}
            {onCreateNew && (
              <button
                type="button"
                className="w-full rounded border px-2 py-1 text-xs"
                data-testid={testId ? `${testId}-create` : undefined}
                onClick={() => { setOpen(false); onCreateNew(); }}
              >
                Create a new inventory part
              </button>
            )}
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
