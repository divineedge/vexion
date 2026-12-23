import { useEffect, useState } from 'react';
import { useParams } from 'wouter';
import { BASE_URL } from '@/lib/apiBaseUrl';
import { Button } from '@/components/ui/button';

export default function QuoteLinkRedirectPage() {
  const { code } = useParams<{ code: string }>();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!code) { setError('This link is not available.'); return; }
    fetch(`${BASE_URL}/api/public/quote-links/${encodeURIComponent(code)}`)
      .then(async response => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error ?? 'This link is not available.');
        const destination = typeof data.destination === 'string' ? data.destination : '';
        if (!destination.startsWith('/')) throw new Error('This link is not available.');
        const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '');
        window.location.replace(`${base}${destination}`);
      })
      .catch(reason => setError(reason instanceof Error ? reason.message : 'This link is not available.'));
  }, [code]);
  return (
    <main className="min-h-[100dvh] flex items-center justify-center p-6">
      <div className="max-w-md text-center space-y-3">
        {error ? (
          <>
            <h1 className="text-lg font-semibold">This link is not available</h1>
            <p className="text-sm text-muted-foreground">{error}</p>
            <Button variant="outline" onClick={() => window.location.reload()}>Try again</Button>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Opening the quote form…</p>
        )}
      </div>
    </main>
  );
}
