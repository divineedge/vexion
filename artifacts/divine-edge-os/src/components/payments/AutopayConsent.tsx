export function AutopayConsent({
  wording,
  checked,
  onChange,
  methodPreference,
  onMethodPreference,
  disabled,
}: {
  wording: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  methodPreference: 'bank' | 'card';
  onMethodPreference: (value: 'bank' | 'card') => void;
  disabled?: boolean;
}) {
  return (
    <div className="rounded-md border bg-muted/30 p-3 space-y-3" data-testid="autopay-authorization">
      <p className="text-sm font-medium">Autopay authorization</p>
      <p className="text-xs leading-relaxed text-muted-foreground" data-testid="text-autopay-wording">{wording}</p>
      <div className="flex gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="radio" name="autopay-method" checked={methodPreference === 'bank'} onChange={() => onMethodPreference('bank')} disabled={disabled} data-testid="radio-autopay-bank" />
          Bank account (preferred)
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="autopay-method" checked={methodPreference === 'card'} onChange={() => onMethodPreference('card')} disabled={disabled} data-testid="radio-autopay-card" />
          Card
        </label>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={checked}
          disabled={disabled}
          onChange={e => onChange(e.target.checked)}
          data-testid="checkbox-autopay-authorization"
        />
        <span>I have read and agree to this autopay authorization. I will enter my own payment details on the next page.</span>
      </label>
    </div>
  );
}
