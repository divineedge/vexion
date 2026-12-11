import { matrixPricingNote, type MeasuredProperty, type MeasuredService } from "@/lib/pricingMatrix";

export function MatrixPriceNote({
  service,
  property,
  testId,
}: {
  service?: MeasuredService | null;
  property?: MeasuredProperty | null;
  testId: string;
}) {
  if (!service) return null;
  const note = matrixPricingNote(service, property);
  if (!note) return null;
  return <p className="text-xs text-violet-700" data-testid={testId}>{note}</p>;
}
