import { useQuery } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';

export interface TrackedAd {
  id: number;
  platform: string;
  name: string;
  externalId: string | null;
  status: string;
  spend: number;
  notes: string | null;
  source: string;
  customerCount: number;
  totalRevenue: number;
  uploadCount: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdUpload {
  id: number;
  fileName: string;
  contentType: string;
  size: number;
  note: string | null;
  createdAt: string;
}

export interface TrackedAdDetail extends TrackedAd {
  uploads: AdUpload[];
}

export const adsKey = ['marketing-ads'] as const;

export function useAds(enabled = true) {
  return useQuery({
    queryKey: adsKey,
    enabled,
    queryFn: () => customFetch<{ ads: TrackedAd[] }>('/api/marketing/ads').then(r => r.ads ?? []),
  });
}

export function adChoiceLabel(ad: { platform: string; name: string; status?: string }): string {
  const platform = ad.platform === 'facebook' ? 'Facebook' : 'Google';
  return ad.status === 'archived' ? `${platform} ad · ${ad.name} (archived)` : `${platform} ad · ${ad.name}`;
}

export function sourceChoiceLabel(source: string, ads: TrackedAd[], fallback: (source: string) => string): string {
  const ad = ads.find(item => item.source === source);
  return ad ? adChoiceLabel(ad) : fallback(source);
}
