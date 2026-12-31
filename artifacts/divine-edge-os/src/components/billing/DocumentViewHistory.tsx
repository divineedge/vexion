import { useQuery } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { format } from 'date-fns';
import { Eye } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';

type ViewRow = { id: number; source: string; viewedAt: string };
type ClickRow = {
  destinationUrl: string;
  clickCount: number;
  firstClickedAt: string | null;
  lastClickedAt: string | null;
  clickHistory: string[];
};
type ViewPage = {
  viewCount: number;
  firstViewedAt: string | null;
  lastViewedAt: string | null;
  views: ViewRow[];
  linkClicks: ClickRow[];
};

const SOURCE_LABEL: Record<string, string> = {
  public_link: 'Invoice or estimate link',
  portal: 'Customer portal',
  guest_portal: 'Shared document page',
  portal_pdf: 'Portal PDF',
  autopay: 'Autopay page',
};

const dt = (value: string | null) => (value ? format(new Date(value), 'MMM d, yyyy h:mm a') : null);

export function DocumentViewHistory({ type, id }: { type: 'invoice' | 'estimate'; id: number }) {
  const query = useQuery({
    queryKey: ['document-views', type, id],
    queryFn: () => customFetch<ViewPage>(`/api/document-views?type=${type}&id=${id}`),
  });
  if (query.isLoading) return <Skeleton className="h-20 w-full" />;
  if (query.isError) return <p className="text-sm text-muted-foreground">View history could not be loaded.</p>;
  const data = query.data;
  if (!data) return null;
  return (
    <div className="space-y-3" data-testid={`document-views-${type}-${id}`}>
      <div className="flex items-center gap-2">
        <Eye className="w-4 h-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">Customer views</h3>
        <Badge variant="outline" className="text-xs">{data.viewCount} {data.viewCount === 1 ? 'view' : 'views'}</Badge>
      </div>
      {data.viewCount === 0 ? (
        <p className="text-sm text-muted-foreground">No customer has opened this {type} link yet.</p>
      ) : (
        <div className="text-sm space-y-1">
          <p>First viewed {dt(data.firstViewedAt)}. Last viewed {dt(data.lastViewedAt)}.</p>
          <ul className="max-h-40 overflow-y-auto rounded-md border divide-y">
            {data.views.map((view: ViewRow) => (
              <li key={view.id} className="px-3 py-1.5 text-xs flex justify-between gap-3">
                <span>{SOURCE_LABEL[view.source] ?? view.source}</span>
                <span className="text-muted-foreground">{dt(view.viewedAt)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.linkClicks.some(click => click.clickCount > 0) && (
        <div className="space-y-1">
          <p className="text-sm font-medium">Link clicks from email or text</p>
          <ul className="max-h-32 overflow-y-auto rounded-md border divide-y">
            {data.linkClicks.filter((click: ClickRow) => click.clickCount > 0).map((click: ClickRow, index: number) => (
              <li key={`${click.destinationUrl}-${index}`} className="px-3 py-1.5 text-xs">
                <div className="flex justify-between gap-3">
                  <span>{click.clickCount} {click.clickCount === 1 ? 'click' : 'clicks'}</span>
                  <span className="text-muted-foreground">{click.lastClickedAt ? `Last ${dt(click.lastClickedAt)}` : ''}</span>
                </div>
                {click.clickHistory.length > 0 && (
                  <ul className="mt-1 text-muted-foreground">
                    {click.clickHistory.map((at, historyIndex) => <li key={`${at}-${historyIndex}`}>{dt(String(at))}</li>)}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-[11px] text-muted-foreground">Staff previews and obvious scanners are not counted. A view means the {type} page was opened.</p>
    </div>
  );
}

export function viewedLabel(viewCount?: number | null, lastViewedAt?: string | null) {
  if (!viewCount) return 'Not viewed';
  return lastViewedAt ? `Viewed ${viewCount}× · ${format(new Date(lastViewedAt), 'MMM d, h:mm a')}` : `Viewed ${viewCount}×`;
}
