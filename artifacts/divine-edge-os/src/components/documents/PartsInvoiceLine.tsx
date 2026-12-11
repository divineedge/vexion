import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { formatPartQuantity, type UsedPartCost } from "@/lib/jobPartsInvoice";

export function partsOnInvoiceLine(line: { kind?: string | null; parts?: unknown } | null | undefined): UsedPartCost[] | null {
  if (!line || line.kind !== "job_parts" || !Array.isArray(line.parts) || line.parts.length === 0) return null;
  return line.parts as UsedPartCost[];
}

/** One parts line. Expanding it shows the sell cost recorded for each part used on the job. */
export function PartsInvoiceLine({
  description,
  parts,
  testId = "button-expand-invoice-parts",
}: {
  description: string;
  parts: UsedPartCost[];
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0">
      <button
        type="button"
        className="inline-flex items-center gap-1 text-left text-sm font-medium"
        aria-expanded={open}
        data-testid={testId}
        onClick={() => setOpen(value => !value)}
      >
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
        <span>{description || "Parts"}</span>
      </button>
      <p className="text-[10px] text-muted-foreground">
        On-hand counts changed when these parts were added to the job. Invoicing does not deduct them again.
      </p>
      {open && (
        <ul className="mt-1 space-y-1 border-l pl-3" data-testid="invoice-parts-breakdown">
          {parts.map((part, index) => (
            <li key={`${part.inventoryItemId ?? "part"}-${index}`} className="flex items-start justify-between gap-3 text-xs">
              <span className="text-muted-foreground">
                <span className="text-foreground">{part.name}</span>
                {" "}· {formatPartQuantity(part.quantity)}{part.unit ? ` ${part.unit}` : ""}
                {part.kitComponents && part.kitComponents.length > 0 && (
                  <span className="block">
                    Also used {part.kitComponents.map(component => `${formatPartQuantity(component.quantity)}${component.unit ? ` ${component.unit}` : ""} ${component.name}`).join(", ")}
                  </span>
                )}
              </span>
              <span className="shrink-0 tabular-nums font-medium" data-testid={`invoice-part-cost-${part.inventoryItemId ?? index}`}>
                ${part.total.toFixed(2)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
