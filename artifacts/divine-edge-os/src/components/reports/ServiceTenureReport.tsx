import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { customFetch } from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RefreshCw } from "lucide-react";
import {
  prettyTenureDate,
  readTenureSelection,
  tenureColumns,
  tenurePageSearch,
  tenureReportPath,
  type TenureGrain,
  type TenureReportView,
} from "@/lib/serviceTenureView";

export default function ServiceTenureReport() {
  const initial = readTenureSelection(typeof window === "undefined" ? "" : window.location.search);
  const [grain, setGrain] = useState<TenureGrain>(initial.grain);
  const [period, setPeriod] = useState<string | null>(initial.period);
  const [draft, setDraft] = useState(initial.period ?? "");

  useEffect(() => {
    const next = tenurePageSearch(window.location.search, grain, period);
    const target = `${window.location.pathname}?${next}${window.location.hash}`;
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== target) {
      window.history.replaceState(null, "", target);
    }
  }, [grain, period]);

  const query = useQuery({
    queryKey: ["service-tenure-report", grain, period],
    queryFn: () => customFetch<TenureReportView>(tenureReportPath(grain, period)),
  });
  const report = query.data;
  const columns = report ? tenureColumns(report) : null;
  const newest = report?.periods[0]?.id ?? "";

  const chooseGrain = (next: TenureGrain) => {
    setGrain(next);
    setPeriod(null);
    setDraft("");
  };
  const choosePeriod = (id: string) => {
    setPeriod(id);
    setDraft(id);
  };

  return (
    <div className="space-y-4" data-testid="section-service-tenure">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex gap-2" role="group" aria-label="Report length">
          <Button size="sm" variant={grain === "month" ? "default" : "outline"} onClick={() => chooseGrain("month")} data-testid="tenure-grain-month">Monthly</Button>
          <Button size="sm" variant={grain === "year" ? "default" : "outline"} onClick={() => chooseGrain("year")} data-testid="tenure-grain-year">Yearly</Button>
        </div>
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor="tenure-open-period">{grain === "month" ? "Open a month" : "Open a year"}</label>
          <Input
            id="tenure-open-period"
            type={grain === "month" ? "month" : "number"}
            min={grain === "year" ? 1990 : undefined}
            max={newest || undefined}
            value={draft}
            onChange={event => {
              const value = event.target.value;
              setDraft(value);
              if (grain === "month" && /^\d{4}-\d{2}$/.test(value)) choosePeriod(value);
              if (grain === "year" && /^\d{4}$/.test(value)) choosePeriod(value);
            }}
            className="h-8 w-40"
            data-testid={grain === "month" ? "tenure-open-month" : "tenure-open-year"}
          />
        </div>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => query.refetch()} disabled={query.isFetching}>
          <RefreshCw className={`w-4 h-4 ${query.isFetching ? "animate-spin" : ""}`} />Refresh
        </Button>
      </div>

      {report && (
        <div className="space-y-2">
          <p className="text-sm font-medium" data-testid="tenure-period-label">{report.period.label} · through {prettyTenureDate(report.period.through)}</p>
          <div className="flex gap-2 overflow-x-auto pb-1" aria-label="Past reports">
            {report.periods.map(item => (
              <Button key={item.id} size="sm" variant={item.id === report.period.id ? "default" : "outline"} className="shrink-0" onClick={() => choosePeriod(item.id)} data-testid={`tenure-period-${item.id}`}>
                {item.label}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Past months and years stay in this list. Each one opens from the same customers, jobs, invoices, and service plans.</p>
        </div>
      )}

      {query.isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map(item => <div key={item} className="h-16 rounded-md bg-muted animate-pulse" />)}</div>
      ) : query.isError ? (
        <Card><CardContent className="py-8 text-center space-y-3">
          <p className="text-sm text-muted-foreground">Could not load this report.</p>
          <Button size="sm" onClick={() => query.refetch()}>Try again</Button>
        </CardContent></Card>
      ) : columns && (
        <>
          <p className="text-sm text-muted-foreground">Recurring means a repeating service or plan. One-time means a single job that is not on a repeating plan. These figures are kept separate.</p>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {(["recurring", "oneTime"] as const).map(key => {
              const column = columns[key];
              return (
                <Card key={key} data-testid={`tenure-column-${column.testId}`}>
                  <CardHeader>
                    <CardTitle>{column.title}</CardTitle>
                    <CardDescription>{column.title === "Recurring" ? "Service plans and repeating jobs." : "Single jobs that are not on a repeating plan."}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {column.metrics.map(metric => (
                      <section key={metric.key} className="rounded-lg border p-3 space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="text-sm font-medium">{metric.label}</p>
                            <p className="text-xs text-muted-foreground">{metric.detail}</p>
                          </div>
                          <p className="text-xl font-semibold tabular-nums" data-testid={`tenure-${column.testId}-${metric.key}`}>{metric.value}</p>
                        </div>
                        <p className="text-xs text-muted-foreground">{metric.formula}</p>
                        {metric.lines.length > 0 && (
                          <ul className="divide-y rounded-md border">
                            {metric.lines.map(line => (
                              <li key={line.href + line.label}>
                                <Link href={line.href} className="block px-3 py-2 text-sm hover:bg-muted/40">{line.label}</Link>
                              </li>
                            ))}
                          </ul>
                        )}
                        {metric.more && <p className="text-xs text-muted-foreground">{metric.more}</p>}
                      </section>
                    ))}
                  </CardContent>
                </Card>
              );
            })}
          </div>
          {report?.excludedAcquisitionNote && <p className="text-xs text-muted-foreground" data-testid="tenure-acquisition-note">{report.excludedAcquisitionNote}</p>}
        </>
      )}
    </div>
  );
}
