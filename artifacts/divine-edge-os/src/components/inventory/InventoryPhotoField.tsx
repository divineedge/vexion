import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { InventoryPhotoThumb, uploadInventoryPhoto } from '@/components/inventory/InventoryPhotoThumb';

export function InventoryPhotoField({
  photoUrl,
  previewUrl,
  disabled,
  testId = 'inventory-photo',
  onChange,
}: {
  photoUrl: string | null;
  previewUrl?: string | null;
  disabled?: boolean;
  testId?: string;
  onChange: (next: { photoUrl: string | null; previewUrl: string | null }) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const objectPath = await uploadInventoryPhoto(file);
      onChange({ photoUrl: objectPath, previewUrl: URL.createObjectURL(file) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not upload that photo');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-2" data-testid={`${testId}-field`}>
      <p className="text-sm font-medium">Photo</p>
      <div className="flex items-center gap-3">
        {previewUrl ? (
          <img src={previewUrl} alt="Inventory photo" className="h-16 w-16 rounded border object-cover" data-testid={`${testId}-preview`} />
        ) : (
          <InventoryPhotoThumb photoUrl={photoUrl} alt="Inventory photo" className="h-16 w-16 rounded border object-cover bg-muted" testId={`${testId}-preview`} />
        )}
        <div className="flex flex-wrap gap-2">
          <input
            ref={inputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            data-testid={`${testId}-input`}
            disabled={disabled || busy}
            onChange={(event) => { void choose(event.target.files?.[0]); }}
          />
          <Button type="button" variant="outline" size="sm" disabled={disabled || busy} data-testid={`${testId}-add`} onClick={() => inputRef.current?.click()}>
            {photoUrl || previewUrl ? 'Replace photo' : 'Add photo'}
          </Button>
          {(photoUrl || previewUrl) && (
            <Button type="button" variant="outline" size="sm" disabled={disabled || busy} data-testid={`${testId}-remove`} onClick={() => onChange({ photoUrl: null, previewUrl: null })}>
              Remove photo
            </Button>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">PNG, JPEG, or WebP up to 5 MB.</p>
      {error && <p className="text-sm text-red-700">{error}</p>}
    </div>
  );
}
