import { useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import { format } from 'date-fns';
import { Briefcase, Search } from 'lucide-react';
import { useListJobs, getListJobsQueryKey } from '@workspace/api-client-react';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { exclusiveScheduleRangeEnd } from '@/lib/scheduleCalendar';

const JOB_STATUSES = [
  { value: 'all', label: 'All statuses' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'waitlist', label: 'Waitlist' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'on_hold', label: 'On Hold' },
  { value: 'cancelled', label: 'Cancelled' },
] as const;

const STATUS_COLORS: Record<string, string> = {
  scheduled: 'bg-blue-100 text-blue-800 border-blue-200',
  in_progress: 'bg-amber-100 text-amber-800 border-amber-200',
  completed: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  cancelled: 'bg-red-100 text-red-800 border-red-200',
  on_hold: 'bg-gray-100 text-gray-800 border-gray-200',
  waitlist: 'bg-amber-100 text-amber-800 border-amber-200',
};

function localDayStart(day: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date);
}

export default function JobsPage() {
  const [, setLocation] = useLocation();
  const [status, setStatus] = useState<(typeof JOB_STATUSES)[number]['value']>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [completedStart, setCompletedStart] = useState('');
  const [completedEnd, setCompletedEnd] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [billingKind, setBillingKind] = useState('all');
  const [invoiced, setInvoiced] = useState('all');
  const [search, setSearch] = useState('');

  const params = useMemo(() => ({
    status: status === 'all' ? undefined : status,
    startDate: startDate ? localDayStart(startDate).toISOString() : undefined,
    endDate: endDate ? exclusiveScheduleRangeEnd(localDayStart(endDate)).toISOString() : undefined,
    completedStartDate: completedStart ? localDayStart(completedStart).toISOString() : undefined,
    completedEndDate: completedEnd ? exclusiveScheduleRangeEnd(localDayStart(completedEnd)).toISOString() : undefined,
    customerId: customerId.trim() ? Number(customerId) : undefined,
    billingKind: billingKind === 'all' ? undefined : billingKind,
    invoiced: invoiced === 'all' ? undefined : invoiced,
  }), [status, startDate, endDate, completedStart, completedEnd, customerId, billingKind, invoiced]);

  const { data: jobs, isLoading } = useListJobs(params as any, { query: { queryKey: getListJobsQueryKey(params as any) } });

  const visible = (jobs ?? []).filter((job: { title?: string | null; customerName?: string | null; propertyAddress?: string | null }) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (job.title ?? '').toLowerCase().includes(q)
      || (job.customerName ?? '').toLowerCase().includes(q)
      || (job.propertyAddress ?? '').toLowerCase().includes(q);
  });

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Jobs</h1>
        <p className="text-muted-foreground mt-1">
          Every job for this business. Filter by status, scheduled date, completed date, customer, one-time or recurring, and invoiced.
          {jobs ? ` ${visible.length} shown.` : ''}
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="relative max-w-sm flex-1 min-w-[12rem]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
          <Input
            title="Search jobs by title, customer, or address"
            placeholder="Search jobs…"
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="input-jobs-search"
          />
        </div>
        <Select value={status} onValueChange={(value) => setStatus(value as typeof status)}>
          <SelectTrigger className="w-40 h-9 text-sm" title="Filter jobs by status" data-testid="select-jobs-status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {JOB_STATUSES.map((item) => (
              <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="text-xs text-muted-foreground space-y-1">
          <span>From</span>
          <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} data-testid="input-jobs-start" />
        </label>
        <label className="text-xs text-muted-foreground space-y-1">
          <span>To</span>
          <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} data-testid="input-jobs-end" />
        </label>
        <label className="text-xs text-muted-foreground space-y-1">
          <span>Completed from</span>
          <Input type="date" value={completedStart} onChange={(e) => setCompletedStart(e.target.value)} data-testid="input-jobs-completed-start" />
        </label>
        <label className="text-xs text-muted-foreground space-y-1">
          <span>Completed to</span>
          <Input type="date" value={completedEnd} onChange={(e) => setCompletedEnd(e.target.value)} data-testid="input-jobs-completed-end" />
        </label>
        <label className="text-xs text-muted-foreground space-y-1">
          <span>Customer ID</span>
          <Input value={customerId} onChange={(e) => setCustomerId(e.target.value)} data-testid="input-jobs-customer" className="w-28" />
        </label>
        <Select value={billingKind} onValueChange={setBillingKind}>
          <SelectTrigger className="w-36 h-9 text-sm" data-testid="select-jobs-kind"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">One-time or recurring</SelectItem>
            <SelectItem value="one_time">One-time</SelectItem>
            <SelectItem value="recurring">Recurring</SelectItem>
          </SelectContent>
        </Select>
        <Select value={invoiced} onValueChange={setInvoiced}>
          <SelectTrigger className="w-32 h-9 text-sm" data-testid="select-jobs-invoiced"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Invoiced or not</SelectItem>
            <SelectItem value="true">Invoiced</SelectItem>
            <SelectItem value="false">Not invoiced</SelectItem>
          </SelectContent>
        </Select>
        {(search || status !== 'all' || startDate || endDate || completedStart || completedEnd || customerId || billingKind !== 'all' || invoiced !== 'all') && (
          <button
            className="text-xs text-muted-foreground hover:text-foreground h-9"
            onClick={() => { setSearch(''); setStatus('all'); setStartDate(''); setEndDate(''); setCompletedStart(''); setCompletedEnd(''); setCustomerId(''); setBillingKind('all'); setInvoiced('all'); }}
          >
            Clear
          </button>
        )}
      </div>

      {isLoading ? (
        <div className="py-12 text-center text-muted-foreground">Loading jobs...</div>
      ) : visible.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-muted-foreground">
            <Briefcase className="w-8 h-8 mx-auto mb-2 opacity-30" />
            <p>No jobs match these filters.</p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="divide-y">
              {visible.map((job: { id: number; title: string; status: string; customerName?: string | null; customerId?: number | null; propertyAddress?: string | null; scheduledAt?: string | null; completedAt?: string | null; totalAmount?: number | null; serviceId?: number | null; planId?: number | null; invoiceId?: number | null; recurrenceRule?: unknown; recurrenceParentId?: number | null }) => (
                <button
                  key={job.id}
                  type="button"
                  className="w-full flex items-center gap-4 px-5 py-4 hover:bg-muted/40 text-left"
                  onClick={() => setLocation(`/schedule?jobId=${job.id}`)}
                  data-testid={`jobs-row-${job.id}`}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium truncate">{job.title}</span>
                      <Badge variant="outline" className={`text-xs capitalize ${STATUS_COLORS[job.status] ?? ''}`}>
                        {job.status.replace(/_/g, ' ')}
                      </Badge>
                    </div>
                    <div className="text-sm text-muted-foreground mt-1 flex flex-wrap gap-x-4 gap-y-0.5">
                      {job.customerName && <span>{job.customerName}</span>}
                      {job.customerId != null && <span>Customer {job.customerId}</span>}
                      {job.propertyAddress && <span>{job.propertyAddress}</span>}
                      {job.scheduledAt && job.status !== 'waitlist' && (
                        <span>{format(new Date(job.scheduledAt), 'MMM d, yyyy h:mm a')}</span>
                      )}
                      {job.completedAt && <span>Completed {format(new Date(job.completedAt), 'MMM d, yyyy')}</span>}
                      {job.serviceId != null && <span>Service {job.serviceId}</span>}
                      {job.planId != null && <span>Plan {job.planId}</span>}
                      <span>{job.recurrenceRule || job.recurrenceParentId || job.planId ? 'Recurring' : 'One-time'}</span>
                      <span>{job.invoiceId ? `Invoice ${job.invoiceId}` : 'Not invoiced'}</span>
                    </div>
                  </div>
                  {job.totalAmount != null && (
                    <span className="text-sm font-medium">${Number(job.totalAmount).toFixed(2)}</span>
                  )}
                </button>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
