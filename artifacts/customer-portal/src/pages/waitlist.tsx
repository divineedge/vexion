import { useState } from "react";
import {
  usePortalListWaitlist, getPortalListWaitlistQueryKey,
  usePortalCreateWaitlistJob,
  usePortalListProperties,
  usePortalListServices, getPortalListServicesQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { ListEnd } from "lucide-react";

export default function Waitlist() {
  const qc = useQueryClient();
  const { data: jobs = [], isLoading } = usePortalListWaitlist({
    query: { queryKey: getPortalListWaitlistQueryKey() },
  });
  const { data: properties = [] } = usePortalListProperties();
  const { data: services = [] } = usePortalListServices({
    query: { queryKey: getPortalListServicesQueryKey() },
  });
  const createWaitlist = usePortalCreateWaitlistJob();
  const [propertyId, setPropertyId] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [deadline, setDeadline] = useState("");
  const [completeAfter, setCompleteAfter] = useState("");
  const [recursYearly, setRecursYearly] = useState(false);
  const [windowStart, setWindowStart] = useState("");
  const [windowEnd, setWindowEnd] = useState("");

  function monthDayFromCalendarDate(value: string) {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.slice(5) : "";
  }

  function copyDatesToYearlyWindow(nextCompleteAfter: string, nextDeadline: string) {
    const start = monthDayFromCalendarDate(nextCompleteAfter);
    const end = monthDayFromCalendarDate(nextDeadline);
    if (start) setWindowStart(start);
    if (end) setWindowEnd(end);
  }

  function submit() {
    if (!propertyId || !title.trim()) {
      toast.error("Choose a property and enter a title.");
      return;
    }
    const yearlyStart = windowStart || monthDayFromCalendarDate(completeAfter);
    const yearlyEnd = windowEnd || monthDayFromCalendarDate(deadline);
    if (recursYearly && (!yearlyStart || !yearlyEnd)) {
      toast.error("A yearly waitlist job needs a window start and window end.");
      return;
    }
    createWaitlist.mutate({
      data: {
        propertyId: Number(propertyId),
        title: title.trim(),
        description: description.trim() || undefined,
        serviceId: serviceId ? Number(serviceId) : undefined,
        waitlistDeadline: deadline || undefined,
        waitlistCompleteAfter: completeAfter || undefined,
        waitlistRemindDaysBefore: deadline || recursYearly ? 1 : undefined,
        waitlistRecursYearly: recursYearly || undefined,
        waitlistWindowStart: recursYearly ? yearlyStart : undefined,
        waitlistWindowEnd: recursYearly ? yearlyEnd : undefined,
      },
    }, {
      onSuccess: () => {
        toast.success("Added to the waitlist. We will schedule it when a time is available.");
        setTitle("");
        setDescription("");
        setDeadline("");
        setCompleteAfter("");
        setRecursYearly(false);
        setWindowStart("");
        setWindowEnd("");
        qc.invalidateQueries({ queryKey: getPortalListWaitlistQueryKey() });
      },
      onError: () => toast.error("Could not add this waitlist job."),
    });
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6 animate-in fade-in duration-500">
      <div>
        <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
          <ListEnd className="w-7 h-7" /> Waitlist
        </h1>
        <p className="text-muted-foreground mt-2" data-testid="text-waitlist-explanation">
          The waitlist is for work that is not on the calendar yet. Use it when you want a service done
          but do not have a visit date. We keep the job here until we can schedule it. A deadline tells
          us when you need it finished. Complete-after is the first day the work can happen. For work
          that comes back every year, such as winterizing and starting a sprinkler system, choose a
          yearly window. The exact day can wait for weather, and the job returns to the waitlist next year.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Add a waitlist job</CardTitle>
          <CardDescription>This creates a job on the waitlist. It is not a scheduled visit.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Property</label>
            <Select value={propertyId} onValueChange={setPropertyId}>
              <SelectTrigger data-testid="select-portal-waitlist-property"><SelectValue placeholder="Select a property" /></SelectTrigger>
              <SelectContent>
                {properties.map(property => (
                  <SelectItem key={property.id} value={String(property.id)}>{property.address}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Service</label>
            <Select value={serviceId || "none"} onValueChange={value => {
              if (value === "none") { setServiceId(""); return; }
              setServiceId(value);
              const service = services.find(item => String(item.id) === value);
              if (service && !title) setTitle(service.name);
            }}>
              <SelectTrigger data-testid="select-portal-waitlist-service"><SelectValue placeholder="Optional service" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No catalog service</SelectItem>
                {services.map(service => (
                  <SelectItem key={service.id} value={String(service.id)}>{service.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Title</label>
            <Input value={title} onChange={e => setTitle(e.target.value)} data-testid="input-portal-waitlist-title" />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Details</label>
            <Textarea value={description} onChange={e => setDescription(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Need it done by</label>
              <Input type="date" value={deadline} onChange={e => {
                const next = e.target.value;
                setDeadline(next);
                if (recursYearly) copyDatesToYearlyWindow(completeAfter, next);
              }} data-testid="input-portal-waitlist-deadline" />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Complete after</label>
              <Input type="date" value={completeAfter} onChange={e => {
                const next = e.target.value;
                setCompleteAfter(next);
                if (recursYearly) copyDatesToYearlyWindow(next, deadline);
              }} data-testid="input-portal-waitlist-complete-after" />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={recursYearly}
              onChange={e => {
                const checked = e.target.checked;
                setRecursYearly(checked);
                if (checked) copyDatesToYearlyWindow(completeAfter, deadline);
              }}
              data-testid="checkbox-portal-waitlist-yearly"
            />
            Repeats every year
          </label>
          {recursYearly && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Window start</label>
                <Input placeholder="10-01" value={windowStart} onChange={e => setWindowStart(e.target.value)} data-testid="input-portal-waitlist-window-start" />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Window end</label>
                <Input placeholder="11-30" value={windowEnd} onChange={e => setWindowEnd(e.target.value)} data-testid="input-portal-waitlist-window-end" />
              </div>
              <p className="col-span-2 text-xs text-muted-foreground">Use MM-DD. We keep this on the waitlist each year until it is scheduled.</p>
            </div>
          )}
          <Button onClick={submit} disabled={createWaitlist.isPending} data-testid="button-portal-add-waitlist">
            {createWaitlist.isPending ? "Saving…" : "Add to waitlist"}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Your waitlist jobs</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : jobs.length === 0 ? (
            <p className="text-sm text-muted-foreground">You have no jobs on the waitlist.</p>
          ) : jobs.map(job => (
            <div key={job.id} className="rounded-lg border p-3" data-testid={`portal-waitlist-job-${job.id}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-medium">{job.title}</p>
                  <p className="text-xs text-muted-foreground">{job.serviceName ?? "No service selected"}{job.propertyAddress ? ` · ${job.propertyAddress}` : ""}</p>
                </div>
                <div className="flex items-center gap-1">
                  {job.waitlistRecursYearly && <Badge variant="outline">Yearly</Badge>}
                  <Badge variant="outline">Waitlist</Badge>
                </div>
              </div>
              {(job.waitlistDeadline || job.waitlistCompleteAfter || job.waitlistRecursYearly) && (
                <p className="text-xs text-muted-foreground mt-2">
                  {job.waitlistRecursYearly && job.waitlistWindowStart && job.waitlistWindowEnd ? `Every year ${job.waitlistWindowStart} to ${job.waitlistWindowEnd}` : ""}
                  {job.waitlistRecursYearly && (job.waitlistDeadline || job.waitlistCompleteAfter) ? " · " : ""}
                  {job.waitlistDeadline ? `Deadline ${job.waitlistDeadline}` : ""}
                  {job.waitlistDeadline && job.waitlistCompleteAfter ? " · " : ""}
                  {job.waitlistCompleteAfter ? `Complete after ${job.waitlistCompleteAfter}` : ""}
                </p>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
