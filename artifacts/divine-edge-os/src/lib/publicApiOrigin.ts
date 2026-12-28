import { BASE_URL } from '@/lib/apiBaseUrl';

/** Host the API actually answers on. Production splits the office page from the API. */
export function publicApiOrigin(): string {
  const configured = (BASE_URL || import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
  if (configured) return configured;
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin;
  return '';
}

export function aiEmployeeApiBase(): string {
  return `${publicApiOrigin()}/api/ai-employee-api/v1`;
}

export function externalMcpUrl(): string {
  return `${publicApiOrigin()}/api/external/mcp`;
}

export function externalRestUrl(path = '/api/external/v1/customers'): string {
  return `${publicApiOrigin()}${path}`;
}
