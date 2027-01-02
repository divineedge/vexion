import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { Search } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { Input } from '@/components/ui/input';
import { useDebounce } from '@/hooks/use-debounce';

type CustomerHit = { id: number; name: string; recordKind?: string | null; company?: string | null };
type PropertyHit = { id: number; address: string; nickname?: string | null; customerName?: string | null };

/** Office header search. Call and dispatch note text finds the customer or property. */
export function OfficeHeaderSearch() {
  const [, setLocation] = useLocation();
  const rootRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const debounced = useDebounce(query.trim(), 250);
  const searching = debounced.length > 0;

  const customers = useQuery({
    queryKey: ['office-header-search-customers', debounced],
    queryFn: () => customFetch<{ items: CustomerHit[] }>(
      `/api/customers?q=${encodeURIComponent(debounced)}&recordKind=all`,
    ),
    enabled: searching,
  });
  const properties = useQuery({
    queryKey: ['office-header-search-properties', debounced],
    queryFn: () => customFetch<PropertyHit[]>(`/api/properties?q=${encodeURIComponent(debounced)}`),
    enabled: searching,
  });

  useEffect(() => {
    function onPointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  const customerHits = customers.data?.items ?? [];
  const propertyHits = Array.isArray(properties.data) ? properties.data : [];
  const waiting = searching && (query.trim() !== debounced || customers.isFetching || properties.isFetching);
  const empty = searching && !waiting && customerHits.length === 0 && propertyHits.length === 0;

  function go(path: string) {
    setOpen(false);
    setQuery('');
    setLocation(path);
  }

  return (
    <div ref={rootRef} className="relative w-full max-w-md" data-testid="office-header-search">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
      <Input
        value={query}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        placeholder="Search customers, properties, or call and dispatch notes..."
        title="Search customers and properties by name, address, or call and dispatch notes"
        aria-label="Search customers and properties"
        className="pl-9 h-9"
        data-testid="input-office-header-search"
      />
      {open && searching && (
        <div className="absolute z-50 mt-1 w-full rounded-md border bg-popover text-popover-foreground shadow-md max-h-80 overflow-y-auto">
          {waiting && <p className="px-3 py-2 text-sm text-muted-foreground">Searching…</p>}
          {empty && <p className="px-3 py-2 text-sm text-muted-foreground">No customers or properties match.</p>}
          {!waiting && customerHits.length > 0 && (
            <div className="py-1">
              <p className="px-3 py-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Customers and leads</p>
              {customerHits.map((customer) => (
                <button
                  key={`customer-${customer.id}`}
                  type="button"
                  className="w-full text-left px-3 py-2 text-sm hover:bg-accent"
                  data-testid={`header-search-customer-${customer.id}`}
                  onClick={() => go(`/customers/${customer.id}`)}
                >
                  <span className="font-medium">{customer.recordKind === 'lead' ? `${customer.name} (Lead)` : customer.name}</span>
                  {customer.company && <span className="block text-xs text-muted-foreground">{customer.company}</span>}
                </button>
              ))}
            </div>
          )}
          {!waiting && propertyHits.length > 0 && (
            <div className="py-1 border-t">
              <p className="px-3 py-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Properties</p>
              {propertyHits.map((property) => (
                <button
                  key={`property-${property.id}`}
                  type="button"
                  className="w-full text-left px-3 py-2 text-sm hover:bg-accent"
                  data-testid={`header-search-property-${property.id}`}
                  onClick={() => go(`/properties/${property.id}`)}
                >
                  <span className="font-medium">{property.nickname ? `${property.nickname} · ${property.address}` : property.address}</span>
                  {property.customerName && <span className="block text-xs text-muted-foreground">{property.customerName}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
