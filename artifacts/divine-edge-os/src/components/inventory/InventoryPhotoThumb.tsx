import { useEffect, useState } from 'react';
import { Package } from 'lucide-react';
import { customFetch } from '@workspace/api-client-react';

export function InventoryPhotoThumb({
  photoUrl,
  alt,
  className = 'h-9 w-9 rounded border object-cover bg-muted',
  testId,
}: {
  photoUrl?: string | null;
  alt: string;
  className?: string;
  testId?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!photoUrl) {
      setSrc(null);
      return;
    }
    let cancelled = false;
    customFetch<{ signedUrl: string }>(`/api/storage/read-url?objectPath=${encodeURIComponent(photoUrl)}`)
      .then((result: { signedUrl: string }) => { if (!cancelled) setSrc(result.signedUrl); })
      .catch(() => {
        if (cancelled) return;
        const base = import.meta.env.BASE_URL.replace(/\/$/, '');
        setSrc(`${base}/api/storage${photoUrl}`);
      });
    return () => { cancelled = true; };
  }, [photoUrl]);

  if (!photoUrl) {
    return (
      <span className={`inline-flex items-center justify-center text-muted-foreground ${className}`} data-testid={testId} aria-hidden>
        <Package className="h-4 w-4" />
      </span>
    );
  }
  if (!src) return <span className={`inline-block ${className}`} data-testid={testId} />;
  return <img src={src} alt={alt} className={className} data-testid={testId} />;
}

export async function uploadInventoryPhoto(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('Photo must be a PNG, JPEG, or WebP image');
  }
  if (file.size > 5 * 1024 * 1024) throw new Error('Photo must be 5 MB or smaller');
  const { uploadURL, objectPath } = await customFetch<{ uploadURL: string; objectPath: string }>(
    '/api/storage/uploads/request-url',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: file.name, size: file.size, contentType: file.type }),
    },
  );
  const uploaded = await fetch(uploadURL, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } });
  if (!uploaded.ok) throw new Error('Could not upload that photo');
  return objectPath;
}
