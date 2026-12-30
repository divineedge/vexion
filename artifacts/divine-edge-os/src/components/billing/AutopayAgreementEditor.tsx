import { useEffect, useState } from 'react';
import { customFetch } from '@workspace/api-client-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { toast } from 'sonner';

type AgreementView = {
  template: string;
  defaultTemplate: string;
  placeholders: string[];
  version: string;
  isDefault: boolean;
  preview: string;
};

export function AutopayAgreementEditor() {
  const [agreement, setAgreement] = useState<AgreementView | null>(null);
  const [template, setTemplate] = useState('');
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);

  const apply = (next: AgreementView) => {
    setAgreement(next);
    setTemplate(next.template);
    setPreview(next.preview);
  };

  useEffect(() => {
    void customFetch<AgreementView>('/api/autopay-agreement').then(apply).catch(() => toast.error('Could not load the autopay authorization'));
  }, []);

  const refreshPreview = async (nextTemplate: string) => {
    const result = await customFetch<{ preview: string }>('/api/autopay-agreement/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template: nextTemplate }),
    });
    setPreview(result.preview);
  };

  return (
    <Card data-testid="autopay-agreement-editor">
      <CardHeader>
        <CardTitle>Autopay authorization</CardTitle>
        <CardDescription>
          Each company edits this wording. Customers see the filled text before they can choose autopay or prepay.
          Saving a change starts a new agreement version. Earlier consent records keep the exact wording the customer accepted.
          {agreement ? ` Current version ${agreement.version}.` : ''}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          Placeholders: {(agreement?.placeholders ?? ['{{plan}}', '{{amount}}', '{{frequency}}', '{{method}}', '{{bankDiscount}}', '{{company}}']).join(', ')}
        </p>
        <Textarea
          value={template}
          onChange={e => setTemplate(e.target.value)}
          rows={8}
          data-testid="textarea-autopay-agreement"
        />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={busy} data-testid="button-preview-autopay-agreement" onClick={() => { void refreshPreview(template).catch(() => toast.error('Could not preview')); }}>
            Preview
          </Button>
          <Button type="button" disabled={busy} data-testid="button-save-autopay-agreement" onClick={async () => {
            setBusy(true);
            try {
              apply(await customFetch<AgreementView>('/api/autopay-agreement', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ template }),
              }));
              toast.success('Autopay authorization saved');
            } catch (error) {
              toast.error(error instanceof Error ? error.message.replace(/^HTTP \d+ [^:]+:\s*/, '') : 'Could not save');
            } finally {
              setBusy(false);
            }
          }}>Save wording</Button>
          <Button type="button" variant="outline" disabled={busy} data-testid="button-reset-autopay-agreement" onClick={async () => {
            setBusy(true);
            try {
              apply(await customFetch<AgreementView>('/api/autopay-agreement/reset', { method: 'POST' }));
              toast.success('Default authorization restored');
            } catch {
              toast.error('Could not reset');
            } finally {
              setBusy(false);
            }
          }}>Reset to default</Button>
        </div>
        <div className="rounded-md border bg-muted/30 p-3">
          <p className="text-sm font-medium">Preview</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground" data-testid="text-autopay-agreement-preview">{preview}</p>
        </div>
      </CardContent>
    </Card>
  );
}
