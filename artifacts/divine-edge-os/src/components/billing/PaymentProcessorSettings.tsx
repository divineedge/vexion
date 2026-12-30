import { useEffect, useState } from 'react';
import { customFetch } from '@workspace/api-client-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';

type ProcessorView = {
  processor: 'stripe' | 'helcim' | 'square' | 'custom';
  enabled: boolean;
  bankDiscountType: string;
  bankDiscountAmount: number;
  preferredMethod: string;
  customName: string | null;
  customApiBase: string | null;
  riskAcknowledgedAt: string | null;
  apiTokenMasked: string | null;
  accessTokenMasked: string | null;
  locationId: string | null;
  environment: string;
  webhookConfigured: boolean;
  apiKeyMasked: string | null;
};

export function PaymentProcessorSettings({ isOwner }: { isOwner: boolean }) {
  const [processors, setProcessors] = useState<ProcessorView[]>([]);
  const [riskText, setRiskText] = useState('');
  const [helcimToken, setHelcimToken] = useState('');
  const [helcimVerifier, setHelcimVerifier] = useState('');
  const [squareToken, setSquareToken] = useState('');
  const [squareLocation, setSquareLocation] = useState('');
  const [squareWebhook, setSquareWebhook] = useState('');
  const [squareEnv, setSquareEnv] = useState('production');
  const [customName, setCustomName] = useState('');
  const [customBase, setCustomBase] = useState('');
  const [customKey, setCustomKey] = useState('');
  const [riskAck, setRiskAck] = useState(false);
  const [discountType, setDiscountType] = useState('percent');
  const [discountAmount, setDiscountAmount] = useState('0');

  const reload = async () => {
    const data = await customFetch<{ processors: ProcessorView[]; customRiskText: string }>('/api/payment-processors');
    setProcessors(data.processors);
    setRiskText(data.customRiskText);
    const hosted = data.processors.find(p => p.processor === 'helcim') ?? data.processors.find(p => p.processor === 'square');
    if (hosted) {
      setDiscountType(hosted.bankDiscountType === 'flat' ? 'flat' : hosted.bankDiscountType === 'none' ? 'none' : 'percent');
      setDiscountAmount(String(hosted.bankDiscountAmount ?? 0));
    }
  };

  useEffect(() => { void reload().catch(() => toast.error('Could not load payment processors')); }, []);

  const save = async (processor: ProcessorView['processor'], enabled: boolean, extra: Record<string, unknown> = {}) => {
    try {
      await customFetch(`/api/payment-processors/${processor}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled,
          bankDiscountType: discountType,
          bankDiscountAmount: Number(discountAmount) || 0,
          preferredMethod: 'bank',
          ...extra,
        }),
      });
      toast.success('Payment processor saved');
      await reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message.replace(/^HTTP \d+ [^:]+:\s*/, '') : 'Could not save processor');
    }
  };

  const helcim = processors.find(p => p.processor === 'helcim');
  const square = processors.find(p => p.processor === 'square');
  const custom = processors.find(p => p.processor === 'custom');

  return (
    <Card data-testid="payment-processor-settings">
      <CardHeader>
        <CardTitle>Helcim, Square, and other processors</CardTitle>
        <CardDescription>
          Stripe stays available above. Helcim and Square use each business's own credentials, stored encrypted on the server.
          Customers enter card or bank details on the processor page. Bank account is the preferred, discounted option.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <Label>Bank discount type</Label>
            <select className="mt-1 w-full rounded-md border px-2 py-2 text-sm" value={discountType} onChange={e => setDiscountType(e.target.value)} data-testid="select-bank-discount-type">
              <option value="none">No discount</option>
              <option value="percent">Percent</option>
              <option value="flat">Dollar amount</option>
            </select>
          </div>
          <div>
            <Label>Bank discount amount</Label>
            <Input value={discountAmount} onChange={e => setDiscountAmount(e.target.value)} data-testid="input-bank-discount-amount" />
          </div>
        </div>

        <div className="rounded-lg border p-4 space-y-3" data-testid="helcim-processor">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-semibold">Helcim</h3>
              <p className="text-sm text-muted-foreground">HelcimPay.js checkout. Webhook URL: /api/public/payments/card-events/&lt;business id&gt; (Helcim rejects URLs that contain the word Helcim).</p>
              {helcim?.apiTokenMasked && <p className="text-xs text-muted-foreground">Saved token {helcim.apiTokenMasked}</p>}
            </div>
            <Switch checked={helcim?.enabled === true} onCheckedChange={v => { void save('helcim', v, { apiToken: helcimToken, verifierToken: helcimVerifier }); }} data-testid="switch-helcim" />
          </div>
          <Input placeholder="Helcim API token" value={helcimToken} onChange={e => setHelcimToken(e.target.value)} data-testid="input-helcim-token" />
          <Input placeholder="Helcim webhook verifier token" value={helcimVerifier} onChange={e => setHelcimVerifier(e.target.value)} />
          <Button type="button" variant="outline" onClick={() => { void save('helcim', true, { apiToken: helcimToken, verifierToken: helcimVerifier }); }}>Save Helcim</Button>
        </div>

        <div className="rounded-lg border p-4 space-y-3" data-testid="square-processor">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-semibold">Square</h3>
              <p className="text-sm text-muted-foreground">Square payment links. Webhook URL: /api/public/payments/square-webhook/&lt;business id&gt;</p>
              {square?.accessTokenMasked && <p className="text-xs text-muted-foreground">Saved token {square.accessTokenMasked}</p>}
            </div>
            <Switch checked={square?.enabled === true} onCheckedChange={v => { void save('square', v, { accessToken: squareToken, locationId: squareLocation, webhookSignatureKey: squareWebhook, environment: squareEnv }); }} data-testid="switch-square" />
          </div>
          <Input placeholder="Square access token" value={squareToken} onChange={e => setSquareToken(e.target.value)} data-testid="input-square-token" />
          <Input placeholder="Square location id" value={squareLocation} onChange={e => setSquareLocation(e.target.value)} />
          <Input placeholder="Square webhook signature key" value={squareWebhook} onChange={e => setSquareWebhook(e.target.value)} />
          <select className="w-full rounded-md border px-2 py-2 text-sm" value={squareEnv} onChange={e => setSquareEnv(e.target.value)}>
            <option value="production">Production</option>
            <option value="sandbox">Sandbox</option>
          </select>
          <Button type="button" variant="outline" onClick={() => { void save('square', true, { accessToken: squareToken, locationId: squareLocation, webhookSignatureKey: squareWebhook, environment: squareEnv }); }}>Save Square</Button>
        </div>

        {isOwner && (
          <div className="rounded-lg border p-4 space-y-3" data-testid="custom-processor">
            <h3 className="font-semibold">Other processor by API</h3>
            <p className="text-sm text-muted-foreground">{riskText}</p>
            {custom?.riskAcknowledgedAt && <p className="text-xs">Risk acknowledgment recorded {new Date(custom.riskAcknowledgedAt).toLocaleString()}</p>}
            <Input placeholder="Processor name" value={customName} onChange={e => setCustomName(e.target.value)} />
            <Input placeholder="API base URL" value={customBase} onChange={e => setCustomBase(e.target.value)} data-testid="input-custom-api-base" />
            <Input placeholder="API key" value={customKey} onChange={e => setCustomKey(e.target.value)} />
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={riskAck} onChange={e => setRiskAck(e.target.checked)} data-testid="checkbox-custom-risk" />
              <span>I acknowledge this custom processor is connected at this company's own risk.</span>
            </label>
            <Button type="button" variant="outline" disabled={!riskAck} onClick={() => { void save('custom', true, { customName, apiBase: customBase, apiKey: customKey, riskAcknowledged: true }); }}>Save custom processor</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
