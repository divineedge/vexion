import { feeText, type ContactMethodOption, type DeliveryMethodOption } from '@/lib/customerMethods';

export function CustomerMethodChoices({
  delivery,
  contact,
  invoice,
  estimate,
  contactMethod,
  onChange,
  testId,
}: {
  delivery: DeliveryMethodOption[];
  contact: ContactMethodOption[];
  invoice: string;
  estimate: string;
  contactMethod: string;
  onChange: (field: 'preferredInvoiceDelivery' | 'preferredEstimateDelivery' | 'preferredContactMethod', value: string) => void;
  testId: string;
}) {
  const deliveryChoices = delivery.filter(method => method.enabled);
  const contactChoices = contact.filter(method => method.enabled);
  if (!deliveryChoices.length && !contactChoices.length) return null;
  return (
    <div className="space-y-3 rounded-lg border p-3" data-testid={testId}>
      <p className="text-sm font-medium">How to reach them</p>
      <p className="text-xs text-muted-foreground">A delivery method with a fee adds that fee when an invoice or estimate is sent that way.</p>
      {deliveryChoices.length > 0 && (
        <>
          <label className="block space-y-1 text-sm">
            <span>Preferred invoice delivery</span>
            <select className="w-full rounded-md border bg-background px-2 py-1.5" value={invoice} onChange={e => onChange('preferredInvoiceDelivery', e.target.value)} data-testid={`${testId}-invoice`}>
              <option value="">No preference</option>
              {deliveryChoices.map(method => <option key={method.id} value={method.id}>{method.label} · {feeText(method)}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span>Preferred estimate delivery</span>
            <select className="w-full rounded-md border bg-background px-2 py-1.5" value={estimate} onChange={e => onChange('preferredEstimateDelivery', e.target.value)} data-testid={`${testId}-estimate`}>
              <option value="">No preference</option>
              {deliveryChoices.map(method => <option key={method.id} value={method.id}>{method.label} · {feeText(method)}</option>)}
            </select>
          </label>
        </>
      )}
      {contactChoices.length > 0 && (
        <label className="block space-y-1 text-sm">
          <span>Preferred contact method</span>
          <select className="w-full rounded-md border bg-background px-2 py-1.5" value={contactMethod} onChange={e => onChange('preferredContactMethod', e.target.value)} data-testid={`${testId}-contact`}>
            <option value="">No preference</option>
            {contactChoices.map(method => <option key={method.id} value={method.id}>{method.label}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}
