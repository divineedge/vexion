import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { phoneInputValue } from '@/lib/phoneInput';

export type AccountKind = 'person' | 'business';

export type AccountContactDraft = {
  name: string;
  phone: string;
  email: string;
  role: string;
  isCallContact: boolean;
};

export function emptyContact(isCallContact = false): AccountContactDraft {
  return { name: '', phone: '', email: '', role: '', isCallContact };
}

export function contactsFromCustomer(customer: { contacts?: Array<Partial<AccountContactDraft>> } | null | undefined): AccountContactDraft[] {
  const rows = customer?.contacts;
  if (!Array.isArray(rows)) return [];
  return rows.map(contact => ({
    name: contact.name ?? '',
    phone: contact.phone ?? '',
    email: contact.email ?? '',
    role: contact.role ?? '',
    isCallContact: contact.isCallContact === true,
  }));
}

/** Who to call, shown beside the customer name. Renders nothing when no contact is marked. */
export function WhoToCall({
  name,
  phone,
  email,
  className,
}: {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  className?: string;
}) {
  if (!name) return null;
  return (
    <span className={className ?? 'inline-flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground'} data-testid="who-to-call" title={`Call ${name}`}>
      <span>Call {name}</span>
      {phone ? <a href={`tel:${phone}`} className="ml-2 hover:text-primary" title={`Call ${name} at ${phone}`}>{phone}</a> : null}
      {email ? <a href={`mailto:${email}`} className="ml-2 hover:text-primary" title={`Email ${name}`}>{email}</a> : null}
    </span>
  );
}

export function BusinessAccountSwitch({
  business,
  onChange,
  testId,
}: {
  business: boolean;
  onChange: (business: boolean) => void;
  testId: string;
}) {
  return (
    <label className="flex items-center justify-between gap-3 text-sm">
      <span>Business</span>
      <Switch checked={business} onCheckedChange={onChange} data-testid={testId} title="Store this account as a business name" />
    </label>
  );
}

export function AccountContactsEditor({
  contacts,
  onChange,
}: {
  contacts: AccountContactDraft[];
  onChange: (contacts: AccountContactDraft[]) => void;
}) {
  const update = (index: number, patch: Partial<AccountContactDraft>) => {
    onChange(contacts.map((contact, contactIndex) => contactIndex === index ? { ...contact, ...patch } : contact));
  };
  const markCall = (index: number) => {
    onChange(contacts.map((contact, contactIndex) => ({ ...contact, isCallContact: contactIndex === index })));
  };
  return (
    <div className="space-y-3 rounded-lg border p-3" data-testid="business-contacts">
      <div>
        <p className="text-sm font-medium">People</p>
        <p className="text-xs text-muted-foreground">The business name stays the customer. Mark one person as who to call.</p>
      </div>
      {contacts.map((contact, index) => (
        <div key={index} className="space-y-2 rounded-md border p-3" data-testid={`business-contact-${index}`}>
          <div className="grid grid-cols-2 gap-3">
            <Input title="Contact name" placeholder="Name" value={contact.name} onChange={event => update(index, { name: event.target.value })} />
            <Input title="Contact role" placeholder="Role" value={contact.role} onChange={event => update(index, { role: event.target.value })} />
            <Input title="Contact phone" placeholder="555-000-0000" value={contact.phone} onChange={event => update(index, { phone: phoneInputValue(event.target.value) })} />
            <Input title="Contact email" placeholder="Email" value={contact.email} onChange={event => update(index, { email: event.target.value })} />
          </div>
          <div className="flex items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="who-to-call"
                checked={contact.isCallContact}
                onChange={() => markCall(index)}
                title={`Call ${contact.name || 'this person'}`}
              />
              Who to call
            </label>
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange(contacts.filter((_, contactIndex) => contactIndex !== index))}>
              Remove
            </Button>
          </div>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="button-add-contact"
        onClick={() => onChange([...contacts, emptyContact(contacts.every(contact => !contact.isCallContact))])}
      >
        Add person
      </Button>
    </div>
  );
}
