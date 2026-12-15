import { AddressAutocomplete } from '@/components/shared/AddressAutocomplete';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatMailingLine, type MailingDraft, type MailingPropertyChoice } from '@/lib/mailingAddress';

export function MailingAddressChoice({
  idPrefix,
  draft,
  properties,
  onChange,
  streetRequired = false,
}: {
  idPrefix: string;
  draft: MailingDraft;
  properties: MailingPropertyChoice[];
  onChange: (draft: MailingDraft) => void;
  streetRequired?: boolean;
}) {
  const chosen = properties.find(property => property.id === draft.propertyId) ?? null;
  const setDraft = (patch: Partial<MailingDraft>) => onChange({ ...draft, ...patch });

  return (
    <div className="space-y-3" data-testid={`${idPrefix}-choice`}>
      <label className="flex items-start gap-2 rounded-md border p-2" htmlFor={`${idPrefix}-same-as-property`}>
        <Checkbox
          id={`${idPrefix}-same-as-property`}
          data-testid={`${idPrefix}-same-as-property`}
          className="mt-0.5"
          checked={draft.sameAsProperty}
          disabled={properties.length === 0}
          title="Use one of this customer's properties as the mailing address"
          onCheckedChange={checked => {
            const sameAsProperty = checked === true;
            const propertyId = sameAsProperty
              ? (properties.some(property => property.id === draft.propertyId) ? draft.propertyId : properties[0]?.id ?? null)
              : draft.propertyId;
            setDraft({ sameAsProperty, propertyId });
          }}
        />
        <span>
          <span className="text-sm font-medium">Mailing address is the same as a property</span>
          <span className="block text-xs text-muted-foreground">
            {properties.length === 0
              ? 'Add a property before checking this. A typed address stays the billing address and is not added as a property.'
              : 'Check this and choose the property. Leave it off to type a billing address that is not added as a property.'}
          </span>
        </span>
      </label>

      {draft.sameAsProperty ? (
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor={`${idPrefix}-property`}>Property</label>
          <Select
            value={draft.propertyId ? String(draft.propertyId) : ''}
            onValueChange={value => setDraft({ propertyId: Number(value), sameAsProperty: true })}
          >
            <SelectTrigger id={`${idPrefix}-property`} data-testid={`${idPrefix}-property`} title="Property to use as the mailing address">
              <SelectValue placeholder="Choose a property" />
            </SelectTrigger>
            <SelectContent>
              {properties.map(property => (
                <SelectItem key={property.id} value={String(property.id)}>
                  {formatMailingLine(property.address, property.city, property.state, property.zip)}{property.archived ? ' (archived)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {chosen && (
            <p className="text-xs text-muted-foreground">
              Uses {formatMailingLine(chosen.address, chosen.city, chosen.state, chosen.zip)}. This does not add another property.
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <label className="text-sm font-medium" htmlFor={`${idPrefix}-street`}>
              Street address{streetRequired && <span className="text-destructive ml-1">*</span>}
            </label>
            <AddressAutocomplete
              id={`${idPrefix}-street`}
              data-testid={`${idPrefix}-street`}
              title="Billing street address. This is not saved as a property."
              value={draft.billingAddress}
              onChange={value => setDraft({ billingAddress: value })}
              onSelect={item => setDraft({
                billingAddress: item.address,
                billingCity: item.city ?? '',
                billingState: item.state ?? '',
                billingZip: item.zip ?? '',
              })}
              placeholder="PO Box or street outside the service area"
            />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor={`${idPrefix}-city`}>City</label>
              <Input id={`${idPrefix}-city`} data-testid={`${idPrefix}-city`} title="Billing city" value={draft.billingCity} onChange={event => setDraft({ billingCity: event.target.value })} />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor={`${idPrefix}-state`}>State</label>
              <Input id={`${idPrefix}-state`} data-testid={`${idPrefix}-state`} title="Billing state" maxLength={80} value={draft.billingState} onChange={event => setDraft({ billingState: event.target.value })} />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor={`${idPrefix}-zip`}>ZIP</label>
              <Input id={`${idPrefix}-zip`} data-testid={`${idPrefix}-zip`} title="Billing ZIP" value={draft.billingZip} onChange={event => setDraft({ billingZip: event.target.value })} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">Saved as the billing address only. It is not added as a property, including when it is outside the service area.</p>
        </div>
      )}
    </div>
  );
}
