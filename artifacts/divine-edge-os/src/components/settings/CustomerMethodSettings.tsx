import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { ContactMethodOption, CustomerMethodOptions, DeliveryMethodOption, FeeKind } from '@/lib/customerMethods';

function feeKindOf(value: string): FeeKind {
  return value === 'percent' || value === 'flat' ? value : 'none';
}

export function CustomerMethodSettings({ value, onChange }: { value: CustomerMethodOptions; onChange: (next: CustomerMethodOptions) => void }) {
  const setDelivery = (index: number, patch: Partial<DeliveryMethodOption>) => {
    const deliveryMethods = value.deliveryMethods.map((method, i) => i === index ? { ...method, ...patch } : method);
    onChange({ ...value, deliveryMethods });
  };
  const setContact = (index: number, patch: Partial<ContactMethodOption>) => {
    const contactMethods = value.contactMethods.map((method, i) => i === index ? { ...method, ...patch } : method);
    onChange({ ...value, contactMethods });
  };
  return (
    <Card data-testid="card-customer-methods">
      <CardHeader>
        <CardTitle>Delivery and contact methods</CardTitle>
        <CardDescription>These are the choices offered when a customer is added. A delivery fee is a percentage or a flat amount, and it is added when that method is used to send an invoice or estimate.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <p className="text-sm font-medium">Invoice and estimate delivery</p>
          {value.deliveryMethods.map((method, index) => (
            <div key={method.id} className="grid gap-2 rounded-lg border p-3 md:grid-cols-[1fr_140px_120px_auto]" data-testid={`delivery-method-${method.id}`}>
              <Input value={method.label} onChange={e => setDelivery(index, { label: e.target.value })} aria-label="Delivery method name" />
              <select className="rounded-md border bg-background px-2" value={method.feeKind} onChange={e => setDelivery(index, { feeKind: feeKindOf(e.target.value), feeAmount: e.target.value === 'none' ? 0 : method.feeAmount })} aria-label="Fee type" data-testid={`delivery-fee-kind-${method.id}`}>
                <option value="none">No fee</option>
                <option value="percent">Percent</option>
                <option value="flat">Flat amount</option>
              </select>
              <Input type="number" min={0} step="0.01" disabled={method.feeKind === 'none'} value={method.feeAmount} onChange={e => setDelivery(index, { feeAmount: Number(e.target.value) || 0 })} aria-label="Fee amount" data-testid={`delivery-fee-amount-${method.id}`} />
              <label className="flex items-center gap-2 text-sm"><Switch checked={method.enabled} onCheckedChange={checked => setDelivery(index, { enabled: checked })} data-testid={`delivery-enabled-${method.id}`} /> Offered</label>
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" onClick={() => onChange({ ...value, deliveryMethods: [...value.deliveryMethods, { id: `delivery-${value.deliveryMethods.length + 1}`, label: 'New delivery', enabled: true, feeKind: 'none', feeAmount: 0, channel: 'email' }] })}>Add delivery method</Button>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium">Preferred contact</p>
          {value.contactMethods.map((method, index) => (
            <div key={method.id} className="flex items-center gap-3 rounded-lg border p-3" data-testid={`contact-method-${method.id}`}>
              <Input value={method.label} onChange={e => setContact(index, { label: e.target.value })} aria-label="Contact method name" />
              <label className="flex items-center gap-2 text-sm shrink-0"><Switch checked={method.enabled} onCheckedChange={checked => setContact(index, { enabled: checked })} /> Offered</label>
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" onClick={() => onChange({ ...value, contactMethods: [...value.contactMethods, { id: `contact-${value.contactMethods.length + 1}`, label: 'New contact', enabled: true }] })}>Add contact method</Button>
        </div>
      </CardContent>
    </Card>
  );
}
