import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import {
  useListJobs, getListJobsQueryKey,
  useCreateJob, useUpdateJob,
  useListCustomers, getListCustomersQueryKey,
  useGetCustomer, getGetCustomerQueryKey,
  useListProperties, getListPropertiesQueryKey,
  useListServices, getListServicesQueryKey,
} from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { ListEnd, Plus, Search, Calendar, MapPin, Check, ChevronsUpDown } from 'lucide-react';
import { toast } from 'sonner';
import { useDebounce } from '@/hooks/use-debounce';
import { useAuth } from '@/contexts/AuthContext';
import { personPickerLabel } from '@/lib/personPickerLabel';
import { cn } from '@/lib/utils';

type WaitlistJob = {
  id: number;
  title: string;
  description?: string | null;
  customerId?: number | null;
  customerName?: string | null;
  propertyAddress?: string | null;
  serviceId?: number | null;
  serviceName?: string | null;
  waitlistDeadline?: string | null;
  waitlistCompleteAfter?: string | null;
  waitlistRemindDaysBefore?: number | null;
  waitlistReminderSentOn?: string | null;
  waitlistRecursYearly?: boolean | null;
  waitlistWindowStart?: string | null;
  waitlistWindowEnd?: string | null;
  createdAt?: string;
};

const EMPTY_FORM = {
  title: '',
  description: '',
  customerId: '',
  propertyId: '',
  serviceId: '',
  waitlistDeadline: '',
  waitlistCompleteAfter: '',
  waitlistRemindDaysBefore: '1',
  waitlistRecursYearly: false,
  waitlistWindowStart: '',
  waitlistWindowEnd: '',
};

function formatWindow(start?: string | null, end?: string | null) {
  if (!start || !end) return null;
  return `${start} to ${end}`;
}

function formatDay(value?: string | null) {
  if (!value) return null;
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return value;
  return new Date(year, month - 1, day).toLocaleDateString();
}

function monthDayFromCalendarDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.slice(5) : '';
}

function yearlyWindowFromDates(completeAfter: string, deadline: string, currentStart: string, currentEnd: string) {
  return {
    waitlistWindowStart: monthDayFromCalendarDate(completeAfter) || currentStart,
    waitlistWindowEnd: monthDayFromCalendarDate(deadline) || currentEnd,
  };
}

export default function WaitlistPage() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const qc = useQueryClient();
  const { canManageJobs } = useAuth();
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<WaitlistJob | null>(null);
  const [serviceFilter, setServiceFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const debouncedCustomerSearch = useDebounce(customerSearch, 250);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [selectedCustomerName, setSelectedCustomerName] = useState('');
  const [form, setForm] = useState(EMPTY_FORM);
  const [scheduleAt, setScheduleAt] = useState('');

  const listParams = {
    status: 'waitlist',
    ...(serviceFilter !== 'all' ? { serviceId: Number(serviceFilter) } : {}),
  };
  const { data: jobs = [], isLoading } = useListJobs(listParams, {
    query: { queryKey: getListJobsQueryKey(listParams) },
  });
  const { data: services = [] } = useListServices(
    { activeOnly: true },
    { query: { queryKey: getListServicesQueryKey({ activeOnly: true }) } },
  );
  const customerQuery = { q: debouncedCustomerSearch || undefined, limit: 50, recordKind: 'all' as const };
  const { data: customers } = useListCustomers(customerQuery, {
    query: { enabled: createOpen, queryKey: getListCustomersQueryKey(customerQuery) },
  });
  const selectedCustomerId = form.customerId ? Number(form.customerId) : undefined;
  const { data: selectedCustomer } = useGetCustomer(selectedCustomerId ?? 0, {
    query: { enabled: !!selectedCustomerId, queryKey: getGetCustomerQueryKey(selectedCustomerId ?? 0) },
  });
  const { data: properties = [] } = useListProperties(
    selectedCustomerId ? { customerId: selectedCustomerId } : undefined,
    { query: { enabled: createOpen && !!selectedCustomerId, queryKey: getListPropertiesQueryKey(selectedCustomerId ? { customerId: selectedCustomerId } : undefined) } },
  );
  const createJob = useCreateJob();
  const updateJob = useUpdateJob();

  useEffect(() => {
    const params = new URLSearchParams(search);
    if (params.get('action') === 'create') {
      setCreateOpen(true);
      const customerId = params.get('customerId');
      if (customerId) setForm(current => ({ ...current, customerId }));
      setLocation('/waitlist', { replace: true });
      return;
    }
    const jobId = params.get('jobId');
    if (!jobId || isLoading) return;
    const match = (jobs as WaitlistJob[]).find(job => String(job.id) === jobId);
    if (match) setSelected(match);
    setLocation('/waitlist', { replace: true });
  }, [search, setLocation, jobs, isLoading]);

  const visibleJobs = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (jobs as WaitlistJob[]).filter(job => {
      if (!needle) return true;
      return [job.title, job.customerName, job.serviceName, job.propertyAddress, job.description]
        .some(value => (value ?? '').toLowerCase().includes(needle));
    });
  }, [jobs, query]);

  function refresh() {
    qc.invalidateQueries({ queryKey: getListJobsQueryKey() });
  }

  function handleCreate() {
    if (!form.title.trim()) {
      toast.error('Title is required');
      return;
    }
    const yearlyWindow = form.waitlistRecursYearly
      ? yearlyWindowFromDates(form.waitlistCompleteAfter, form.waitlistDeadline, form.waitlistWindowStart, form.waitlistWindowEnd)
      : { waitlistWindowStart: '', waitlistWindowEnd: '' };
    if (form.waitlistRecursYearly && (!yearlyWindow.waitlistWindowStart || !yearlyWindow.waitlistWindowEnd)) {
      toast.error('A yearly waitlist job needs a window start and window end');
      return;
    }
    createJob.mutate({
      data: {
        title: form.title.trim(),
        description: form.description.trim() || undefined,
        status: 'waitlist',
        scheduledAt: new Date().toISOString(),
        customerId: form.customerId ? Number(form.customerId) : undefined,
        propertyId: form.propertyId ? Number(form.propertyId) : undefined,
        serviceId: form.serviceId ? Number(form.serviceId) : undefined,
        waitlistDeadline: form.waitlistDeadline || null,
        waitlistCompleteAfter: form.waitlistCompleteAfter || null,
        waitlistRemindDaysBefore: form.waitlistDeadline || form.waitlistRecursYearly ? Number(form.waitlistRemindDaysBefore || 1) : null,
        waitlistRecursYearly: form.waitlistRecursYearly,
        waitlistWindowStart: form.waitlistRecursYearly ? yearlyWindow.waitlistWindowStart : null,
        waitlistWindowEnd: form.waitlistRecursYearly ? yearlyWindow.waitlistWindowEnd : null,
      } as any,
    }, {
      onSuccess: () => {
        toast.success('Waitlist job added');
        setCreateOpen(false);
        setForm(EMPTY_FORM);
        setCustomerSearch('');
        setSelectedCustomerName('');
        refresh();
      },
      onError: () => toast.error('Could not add the waitlist job'),
    });
  }

  function handleSchedule() {
    if (!selected || !scheduleAt) {
      toast.error('Choose a date and time to schedule this job');
      return;
    }
    updateJob.mutate({
      id: selected.id,
      data: { status: 'scheduled', scheduledAt: new Date(scheduleAt).toISOString() } as any,
    }, {
      onSuccess: () => {
        toast.success('Job moved to the schedule');
        setSelected(null);
        setScheduleAt('');
        refresh();
      },
      onError: (error: any) => toast.error(error?.data?.error ?? error?.message ?? 'Could not schedule this job'),
    });
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2">
            <ListEnd className="w-6 h-6 text-amber-500" /> Waitlist
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Jobs waiting for a schedule date. Add a deadline, a complete-after date, a catalog service, or a yearly window.
          </p>
        </div>
        {canManageJobs && (
          <Button className="gap-1.5" onClick={() => setCreateOpen(true)} data-testid="button-add-waitlist-job">
            <Plus className="w-4 h-4" /> Add waitlist job
          </Button>
        )}
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Waiting jobs</CardTitle>
          <CardDescription>Search by customer, title, or service. Filter the list by catalog service.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-muted-foreground" />
              <Input
                className="pl-8"
                placeholder="Search waitlist by service, customer, or title"
                value={query}
                onChange={e => setQuery(e.target.value)}
                data-testid="input-waitlist-search"
              />
            </div>
            <Select value={serviceFilter} onValueChange={setServiceFilter}>
              <SelectTrigger className="sm:w-56" data-testid="select-waitlist-service" title="Filter waitlist jobs by service">
                <SelectValue placeholder="All services" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All services</SelectItem>
                {services.map(service => (
                  <SelectItem key={service.id} value={String(service.id)}>{service.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {isLoading ? (
            <p className="text-sm text-muted-foreground py-8 text-center">Loading waitlist…</p>
          ) : visibleJobs.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <ListEnd className="w-10 h-10 mx-auto mb-3 opacity-30" />
              <p className="text-sm font-medium">Waitlist is empty</p>
              <p className="text-xs mt-1">Add a job here when it should wait for a schedule date.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleJobs.map(job => (
                <button
                  key={job.id}
                  type="button"
                  className="w-full rounded-lg border p-4 text-left hover:border-primary/40 transition-colors bg-card"
                  onClick={() => { setSelected(job); setScheduleAt(''); }}
                  data-testid={`waitlist-job-${job.id}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-sm truncate">{job.title}</p>
                      <p className="text-xs text-muted-foreground truncate">{job.customerName ?? 'No customer'}</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {job.waitlistRecursYearly && <Badge variant="outline" className="text-[10px]">Yearly</Badge>}
                      <Badge variant="outline" className="text-[10px] border-amber-400 text-amber-600">Waitlist</Badge>
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-muted-foreground">
                    {job.serviceName && <span>Service: {job.serviceName}</span>}
                    {job.waitlistRecursYearly && formatWindow(job.waitlistWindowStart, job.waitlistWindowEnd) && (
                      <span>Every year: {formatWindow(job.waitlistWindowStart, job.waitlistWindowEnd)}</span>
                    )}
                    {job.waitlistDeadline && <span>Deadline: {formatDay(job.waitlistDeadline)}</span>}
                    {job.waitlistCompleteAfter && <span>Complete after: {formatDay(job.waitlistCompleteAfter)}</span>}
                    {job.waitlistReminderSentOn && <span>Reminder sent {formatDay(job.waitlistReminderSentOn)}</span>}
                  </div>
                  {job.propertyAddress && (
                    <p className="text-xs text-muted-foreground flex items-center gap-1 mt-1">
                      <MapPin className="w-3 h-3" /> {job.propertyAddress}
                    </p>
                  )}
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Sheet open={createOpen} onOpenChange={open => {
        setCreateOpen(open);
        if (!open) {
          setForm(EMPTY_FORM);
          setCustomerSearch('');
          setSelectedCustomerName('');
          setCustomerPickerOpen(false);
        }
      }}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          <SheetHeader>
            <SheetTitle>Add waitlist job</SheetTitle>
            <SheetDescription>This creates a regular job with waitlist status. It stays off the calendar until you schedule it.</SheetDescription>
          </SheetHeader>
          <div className="space-y-4 mt-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Service</label>
              <Select value={form.serviceId || 'none'} onValueChange={value => {
                if (value === 'none') { setForm(f => ({ ...f, serviceId: '' })); return; }
                const service = services.find(item => String(item.id) === value);
                setForm(f => ({ ...f, serviceId: value, title: f.title || service?.name || f.title }));
              }}>
                <SelectTrigger data-testid="select-waitlist-create-service"><SelectValue placeholder="Optional service" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No catalog service</SelectItem>
                  {services.map(service => <SelectItem key={service.id} value={String(service.id)}>{service.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Title</label>
              <Input value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} data-testid="input-waitlist-title" />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Customer</label>
              <Popover open={customerPickerOpen} onOpenChange={open => {
                setCustomerPickerOpen(open);
                if (!open) setCustomerSearch('');
              }}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    role="combobox"
                    aria-expanded={customerPickerOpen}
                    className="w-full justify-between font-normal"
                    data-testid="button-waitlist-customer-picker"
                  >
                    <span className={cn('truncate', !form.customerId && 'text-muted-foreground')}>
                      {form.customerId
                        ? selectedCustomerName || (selectedCustomer ? personPickerLabel(selectedCustomer) : `Person #${form.customerId}`)
                        : 'Search customers'}
                    </span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0 z-[1300]" align="start">
                  <Command shouldFilter={false}>
                    <CommandInput
                      placeholder="Type a customer name..."
                      value={customerSearch}
                      onValueChange={setCustomerSearch}
                      data-testid="input-waitlist-customer-search"
                    />
                    <CommandList>
                      <CommandEmpty>{customerSearch !== debouncedCustomerSearch ? 'Searching...' : 'No customers found.'}</CommandEmpty>
                      <CommandGroup>
                        <CommandItem
                          value="no-customer"
                          onSelect={() => {
                            setForm(current => ({ ...current, customerId: '', propertyId: '' }));
                            setSelectedCustomerName('');
                            setCustomerSearch('');
                            setCustomerPickerOpen(false);
                          }}
                        >
                          No customer
                        </CommandItem>
                        {(customers?.items ?? []).map(customer => (
                          <CommandItem
                            key={customer.id}
                            value={`${customer.name} ${customer.id}`}
                            onSelect={() => {
                              setSelectedCustomerName(personPickerLabel(customer));
                              setForm(current => ({ ...current, customerId: String(customer.id), propertyId: '' }));
                              setCustomerSearch('');
                              setCustomerPickerOpen(false);
                            }}
                            data-testid={`option-waitlist-customer-${customer.id}`}
                          >
                            <Check className={cn('mr-2 h-4 w-4', form.customerId === String(customer.id) ? 'opacity-100' : 'opacity-0')} />
                            <span className="min-w-0">
                              <span className="block truncate">{personPickerLabel(customer)}</span>
                              {(customer.company || customer.email || customer.phone) && (
                                <span className="block truncate text-xs text-muted-foreground">
                                  {[customer.company, customer.email, customer.phone].filter(Boolean).join(' · ')}
                                </span>
                              )}
                            </span>
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>
            {form.customerId && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Property</label>
                <Select value={form.propertyId || 'none'} onValueChange={value => setForm(f => ({ ...f, propertyId: value === 'none' ? '' : value }))}>
                  <SelectTrigger><SelectValue placeholder="Optional property" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No property</SelectItem>
                    {(properties ?? []).map((property: { id: number; address: string }) => (
                      <SelectItem key={property.id} value={String(property.id)}>{property.address}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Notes</label>
              <Textarea value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Deadline</label>
                <Input
                  type="date"
                  value={form.waitlistDeadline}
                  onChange={e => setForm(f => {
                    const waitlistDeadline = e.target.value;
                    return f.waitlistRecursYearly
                      ? { ...f, waitlistDeadline, ...yearlyWindowFromDates(f.waitlistCompleteAfter, waitlistDeadline, f.waitlistWindowStart, f.waitlistWindowEnd) }
                      : { ...f, waitlistDeadline };
                  })}
                  data-testid="input-waitlist-deadline"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Remind days before</label>
                <Input type="number" min={0} max={365} value={form.waitlistRemindDaysBefore} onChange={e => setForm(f => ({ ...f, waitlistRemindDaysBefore: e.target.value }))} data-testid="input-waitlist-remind-days" />
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Complete after</label>
              <Input
                type="date"
                value={form.waitlistCompleteAfter}
                onChange={e => setForm(f => {
                  const waitlistCompleteAfter = e.target.value;
                  return f.waitlistRecursYearly
                    ? { ...f, waitlistCompleteAfter, ...yearlyWindowFromDates(waitlistCompleteAfter, f.waitlistDeadline, f.waitlistWindowStart, f.waitlistWindowEnd) }
                    : { ...f, waitlistCompleteAfter };
                })}
                data-testid="input-waitlist-complete-after"
              />
              <p className="text-xs text-muted-foreground">The job stays on the waitlist until this date. Leave blank if it can be scheduled anytime.</p>
            </div>
            <label className="flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={form.waitlistRecursYearly}
                onChange={e => setForm(f => e.target.checked
                  ? { ...f, waitlistRecursYearly: true, ...yearlyWindowFromDates(f.waitlistCompleteAfter, f.waitlistDeadline, f.waitlistWindowStart, f.waitlistWindowEnd) }
                  : { ...f, waitlistRecursYearly: false })}
                data-testid="checkbox-waitlist-yearly"
              />
              Repeats every year
            </label>
            {form.waitlistRecursYearly && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Window start</label>
                  <Input placeholder="10-01" value={form.waitlistWindowStart} onChange={e => setForm(f => ({ ...f, waitlistWindowStart: e.target.value }))} data-testid="input-waitlist-window-start" />
                </div>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Window end</label>
                  <Input placeholder="11-30" value={form.waitlistWindowEnd} onChange={e => setForm(f => ({ ...f, waitlistWindowEnd: e.target.value }))} data-testid="input-waitlist-window-end" />
                </div>
                <p className="col-span-2 text-xs text-muted-foreground">Use MM-DD. The exact visit date can wait for weather. After this season is finished, the job returns to the waitlist for next year.</p>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
              <Button onClick={handleCreate} disabled={createJob.isPending} data-testid="button-save-waitlist-job">
                {createJob.isPending ? 'Saving…' : 'Add to waitlist'}
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <Sheet open={selected != null} onOpenChange={open => { if (!open) setSelected(null); }}>
        <SheetContent className="w-full sm:max-w-lg overflow-y-auto">
          {selected && (
            <>
              <SheetHeader>
                <SheetTitle>{selected.title}</SheetTitle>
                <SheetDescription>{selected.customerName ?? 'No customer'}{selected.serviceName ? ` · ${selected.serviceName}` : ''}</SheetDescription>
              </SheetHeader>
              <div className="space-y-3 mt-4 text-sm">
                {selected.description && <p className="text-muted-foreground">{selected.description}</p>}
                <p>Deadline: {formatDay(selected.waitlistDeadline) ?? 'None'}</p>
                <p>Complete after: {formatDay(selected.waitlistCompleteAfter) ?? 'Anytime'}</p>
                {selected.waitlistRecursYearly && (
                  <p>Every year: {formatWindow(selected.waitlistWindowStart, selected.waitlistWindowEnd) ?? 'Window not set'}</p>
                )}
                <p>Reminder: {selected.waitlistRemindDaysBefore != null ? `${selected.waitlistRemindDaysBefore} day(s) before deadline` : 'None'}</p>
                {selected.waitlistReminderSentOn && <p>Reminder sent on {formatDay(selected.waitlistReminderSentOn)}</p>}
                {canManageJobs && (
                  <div className="space-y-2 pt-2">
                    <label className="text-sm font-medium">Schedule this job</label>
                    <Input type="datetime-local" value={scheduleAt} onChange={e => setScheduleAt(e.target.value)} data-testid="input-waitlist-schedule-at" />
                    <Button className="gap-1.5" onClick={handleSchedule} disabled={updateJob.isPending}>
                      <Calendar className="w-4 h-4" /> Move to schedule
                    </Button>
                  </div>
                )}
                <Button variant="outline" onClick={() => setLocation(`/schedule?jobId=${selected.id}`)}>Open job detail</Button>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
