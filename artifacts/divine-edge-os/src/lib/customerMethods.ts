export type FeeKind = 'none' | 'percent' | 'flat';
export type DeliveryMethodOption = { id: string; label: string; enabled: boolean; feeKind: FeeKind; feeAmount: number; channel: 'email' | 'sms' | 'mail' | 'portal' };
export type ContactMethodOption = { id: string; label: string; enabled: boolean };
export type CustomerMethodOptions = { deliveryMethods: DeliveryMethodOption[]; contactMethods: ContactMethodOption[] };

export const DEFAULT_CUSTOMER_METHODS: CustomerMethodOptions = {
  deliveryMethods: [
    { id: 'email', label: 'Email', enabled: true, feeKind: 'none', feeAmount: 0, channel: 'email' },
    { id: 'text', label: 'Text message', enabled: true, feeKind: 'none', feeAmount: 0, channel: 'sms' },
    { id: 'mail', label: 'Printed mail', enabled: true, feeKind: 'none', feeAmount: 0, channel: 'mail' },
    { id: 'portal', label: 'Customer portal link', enabled: true, feeKind: 'none', feeAmount: 0, channel: 'portal' },
  ],
  contactMethods: [
    { id: 'phone', label: 'Phone call', enabled: true },
    { id: 'text', label: 'Text message', enabled: true },
    { id: 'email', label: 'Email', enabled: true },
  ],
};

export function methodsFromSettings(settings: unknown): CustomerMethodOptions {
  const raw = (settings as { customerMethodOptions?: CustomerMethodOptions } | null | undefined)?.customerMethodOptions;
  if (!raw?.deliveryMethods?.length || !raw.contactMethods?.length) return DEFAULT_CUSTOMER_METHODS;
  return raw;
}

export function feeText(method: { feeKind?: string; feeAmount?: number }): string {
  if (method.feeKind === 'percent' && method.feeAmount) return `${method.feeAmount}% fee`;
  if (method.feeKind === 'flat' && method.feeAmount) return `$${Number(method.feeAmount).toFixed(2)} fee`;
  return 'No fee';
}

export function methodName(methods: { id: string; label: string }[], id: string | null | undefined): string {
  if (!id) return 'No preference';
  return methods.find(method => method.id === id)?.label ?? id;
}
