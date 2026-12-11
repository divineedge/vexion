import { format } from 'date-fns';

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
  if (!value) return 'Not recorded';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not recorded';
  return format(date, 'MMM d, yyyy h:mm a');
}

function chemicalName(record: InvoiceChemicalRecord) {
  return record.chemical?.trim() || record.productName?.trim() || record.mixtureName?.trim() || 'Recorded chemical';
}

/** Recorded applications for an authenticated invoice. Hidden when the job has none. */
export function InvoiceChemicalRecords({ records }: { records?: InvoiceChemicalRecord[] | null }) {
  if (!records?.length) return null;
  return (
    <div className="space-y-2" data-testid="invoice-chemical-applications">
      <p className="text-sm font-medium">Chemical applications</p>
      {records.map(record => (
        <div key={record.id} className="rounded-lg border bg-muted/20 p-3 text-sm space-y-1" data-testid={`invoice-chemical-${record.id}`}>
          <p data-testid="invoice-chemical-name"><span className="text-muted-foreground">Chemical: </span>{chemicalName(record)}</p>
          <p data-testid="invoice-chemical-applied"><span className="text-muted-foreground">Applied: </span>{when(record.appliedAt)}</p>
          <p data-testid="invoice-chemical-reentry"><span className="text-muted-foreground">Re-entry: </span>{when(record.reentryUntil)}</p>
          <p data-testid="invoice-chemical-water-timer"><span className="text-muted-foreground">Water timer: </span>{when(record.rainfastUntil)}</p>
        </div>
      ))}
    </div>
  );
}
