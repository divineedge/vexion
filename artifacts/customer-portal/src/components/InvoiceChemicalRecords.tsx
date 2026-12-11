import { formatDateTime } from "@/lib/format";

export type InvoiceChemicalRecord = {
  id: number;
  chemical?: string | null;
  productName?: string | null;
  mixtureName?: string | null;
  appliedAt?: string | null;
  reentryUntil?: string | null;
  rainfastUntil?: string | null;
};

function when(value: string | null | undefined) {
  return value ? formatDateTime(value) || "Not recorded" : "Not recorded";
}

function chemicalName(record: InvoiceChemicalRecord) {
  return record.chemical?.trim() || record.productName?.trim() || record.mixtureName?.trim() || "Recorded chemical";
}

/** Existing applications for this invoice. Nothing is shown when the job has none. */
export function InvoiceChemicalRecords({ records }: { records?: InvoiceChemicalRecord[] | null }) {
  if (!records?.length) return null;
  return (
    <section className="space-y-3" data-testid="invoice-chemical-applications">
      <h2 className="text-base font-semibold text-foreground">Chemical applications</h2>
      {records.map(record => (
        <div key={record.id} className="rounded-lg border bg-muted/20 p-4 text-sm space-y-1" data-testid={`invoice-chemical-${record.id}`}>
          <p data-testid="invoice-chemical-name"><span className="text-muted-foreground">Chemical: </span><span className="font-medium text-foreground">{chemicalName(record)}</span></p>
          <p data-testid="invoice-chemical-applied"><span className="text-muted-foreground">Applied: </span>{when(record.appliedAt)}</p>
          <p data-testid="invoice-chemical-reentry"><span className="text-muted-foreground">Re-entry: </span>{when(record.reentryUntil)}</p>
          <p data-testid="invoice-chemical-water-timer"><span className="text-muted-foreground">Water timer: </span>{when(record.rainfastUntil)}</p>
        </div>
      ))}
    </section>
  );
}
