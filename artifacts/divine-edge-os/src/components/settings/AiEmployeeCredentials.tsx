import { useState } from 'react';
import { customFetch } from '@workspace/api-client-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { aiEmployeeApiBase } from '@/lib/publicApiOrigin';

export type AiEmployeeCredentialPublic = {
  apiCodePrefix: string;
  accessCodePrefix: string;
  active: boolean;
};

export type RevealedCodes = {
  employeeName: string;
  apiCode?: string;
  accessCode?: string;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^HTTP \d+ [^:]+:\s*/, '') : 'Something went wrong';
}

export function AiEmployeeCodesDialog({
  revealed,
  onClose,
}: {
  revealed: RevealedCodes | null;
  onClose: () => void;
}) {
  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error('Could not copy');
    }
  };

  return (
    <Dialog open={!!revealed} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-xl" data-testid="ai-employee-codes-dialog">
        <DialogHeader>
          <DialogTitle>{revealed?.employeeName ?? 'AI employee'} codes</DialogTitle>
          <DialogDescription>
            Copy these now. They are shown once and are not stored in the browser after you close this.
            The API code and access code work only as this employee, within this employee's page grants.
          </DialogDescription>
        </DialogHeader>
        <BotAddress />
        {revealed?.apiCode && (
          <div className="space-y-1">
            <Label htmlFor="ai-employee-api-code">API code</Label>
            <div className="flex gap-2">
              <Input id="ai-employee-api-code" readOnly value={revealed.apiCode} className="font-mono text-sm" data-testid="ai-employee-api-code" />
              <Button type="button" variant="outline" onClick={() => { void copy(revealed.apiCode!, 'API code'); }}>Copy</Button>
            </div>
          </div>
        )}
        {revealed?.accessCode && (
          <div className="space-y-1">
            <Label htmlFor="ai-employee-access-code">Access code</Label>
            <div className="flex gap-2">
              <Input id="ai-employee-access-code" readOnly value={revealed.accessCode} className="font-mono text-sm" data-testid="ai-employee-access-code" />
              <Button type="button" variant="outline" onClick={() => { void copy(revealed.accessCode!, 'Access code'); }}>Copy</Button>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button type="button" onClick={onClose} data-testid="ai-employee-codes-done">I saved these codes</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BotAddress() {
  const address = aiEmployeeApiBase();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      toast.success('Bot address copied');
    } catch {
      toast.error('Could not copy');
    }
  };
  return (
    <div className="space-y-1">
      <Label htmlFor="ai-employee-bot-address">Bot address</Label>
      <div className="flex gap-2">
        <Input id="ai-employee-bot-address" readOnly value={address} className="font-mono text-xs" data-testid="ai-employee-bot-address" />
        <Button type="button" variant="outline" onClick={() => { void copy(); }}>Copy</Button>
      </div>
      <p className="text-xs text-muted-foreground">Give this address to the bot with the API code and access code. Use {address}/me and {address}/work.</p>
      <StaffMessageExamples address={address} />
      <BroadcastExamples address={address} />
    </div>
  );
}

function StaffMessageExamples({ address }: { address: string }) {
  const examples = [
    {
      label: 'List staff',
      body: '{"area":"staffMessages","mode":"view"}',
    },
    {
      label: 'List messages',
      body: '{"area":"staffMessages","mode":"view"}',
    },
    {
      label: 'Open one conversation',
      body: '{"area":"staffMessages","mode":"view","recordId":4}',
    },
    {
      label: 'Send a message',
      body: '{"area":"staffMessages","mode":"edit","change":{"body":"Hello","threadUserId":12}}',
    },
  ];
  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error('Could not copy');
    }
  };
  return (
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-api-examples">
      <p className="text-xs text-muted-foreground">
        Staff Messages needs Read, Draft write, or Write. POST {address}/work with Authorization Bearer API code and header x-access-code.
        List staff and list messages use the same view request. recipients has each staff member id and name. records has conversation id and title. Message bodies stay off on Read.
        Replace threadUserId with the staff id from that list.
      </p>
      {examples.map((example) => (
        <div key={example.label} className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-xs">{example.label}</Label>
            <Button type="button" variant="outline" size="sm" onClick={() => { void copy(example.body, example.label); }}>Copy</Button>
          </div>
          <pre className="overflow-x-auto rounded bg-muted p-2 font-mono text-[11px] leading-4">{example.body}</pre>
        </div>
      ))}
    </div>
  );
}

function BroadcastExamples({ address }: { address: string }) {
  const examples = [
    {
      label: 'List marketing campaigns and broadcasts',
      body: '{"area":"campaigns","mode":"view"}',
    },
    {
      label: 'List broadcasts',
      body: '{"area":"broadcast","mode":"view"}',
    },
    {
      label: 'Draft a campaign for active customers',
      body: '{"area":"broadcast","mode":"edit","change":{"action":"create_broadcast","channel":"sms","body":"Spring cleanup this week.","audience":"active_customers"}}',
    },
    {
      label: 'Draft a campaign for past customers',
      body: '{"area":"broadcast","mode":"edit","change":{"action":"create_broadcast","channel":"email","subject":"We miss you","body":"Come back this spring.","audience":"past_customers"}}',
    },
    {
      label: 'Draft a campaign for leads',
      body: '{"area":"broadcast","mode":"edit","change":{"action":"create_broadcast","channel":"sms","body":"Thanks for asking about service.","audience":"leads"}}',
    },
  ];
  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error('Could not copy');
    }
  };
  return (
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-broadcast-examples">
      <p className="text-xs text-muted-foreground">
        Broadcast needs Read, Draft write, or Write. An older Campaigns grant still includes Broadcast until that row is set.
        POST {address}/work with Authorization Bearer API code and header x-access-code.
        Campaigns view also returns broadcasts when Broadcast Read is allowed. Draft write waits for approval and does not send.
        audience can be active_customers, past_customers, leads, customers, customers_and_leads, or prospective.
        Marketing sends skip people who unsubscribed from texts or emails.
      </p>
      {examples.map((example) => (
        <div key={example.label} className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-xs">{example.label}</Label>
            <Button type="button" variant="outline" size="sm" onClick={() => { void copy(example.body, example.label); }}>Copy</Button>
          </div>
          <pre className="overflow-x-auto rounded bg-muted p-2 font-mono text-[11px] leading-4">{example.body}</pre>
        </div>
      ))}
    </div>
  );
}

export function AiEmployeeCredentialPanel({
  employeeId,
  employeeName,
  credentials,
  basePath,
  onChanged,
  onRevealed,
  hideTitle = false,
}: {
  employeeId: number;
  employeeName: string;
  credentials: AiEmployeeCredentialPublic | null | undefined;
  basePath: string;
  onChanged: () => void;
  onRevealed: (codes: RevealedCodes) => void;
  hideTitle?: boolean;
}) {
  const [pending, setPending] = useState(false);

  const run = async (path: string, body?: object) => {
    setPending(true);
    try {
      const result = await customFetch<{ apiCode?: string; accessCode?: string }>(path, {
        method: 'POST',
        body: body ? JSON.stringify(body) : undefined,
      });
      if (result.apiCode || result.accessCode) {
        onRevealed({ employeeName, apiCode: result.apiCode, accessCode: result.accessCode });
      }
      onChanged();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className={hideTitle ? 'space-y-3' : 'rounded-lg border p-3 space-y-3'} data-testid={`ai-employee-credentials-${employeeId}`}>
      <div>
        {!hideTitle && <p className="font-medium">API code and access code</p>}
        <p className="text-sm text-muted-foreground">
          An outside bot uses both codes to act as this employee only. Read, Draft write, and Write still follow this employee's page grants.
          Draft write waits for an employee to approve. These codes are not the company AI provider key, and this employee still cannot sign in.
        </p>
      </div>
      <BotAddress />
      {credentials ? (
        <p className="text-sm text-muted-foreground" data-testid={`ai-employee-code-prefixes-${employeeId}`}>
          {credentials.active ? 'Active' : 'Revoked'} · API {credentials.apiCodePrefix} · Access {credentials.accessCodePrefix}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">No codes yet. Create them to connect a bot as this employee.</p>
      )}
      <div className="flex flex-wrap gap-2">
        {(!credentials || !credentials.active) && (
          <Button type="button" disabled={pending} onClick={() => { void run(`${basePath}/${employeeId}/credentials`); }} data-testid={`ai-employee-create-codes-${employeeId}`}>
            Create codes
          </Button>
        )}
        {credentials?.active && (
          <>
            <Button type="button" variant="outline" disabled={pending} onClick={() => { void run(`${basePath}/${employeeId}/credentials/rotate`, { target: 'api' }); }} data-testid={`ai-employee-rotate-api-${employeeId}`}>
              Change API code
            </Button>
            <Button type="button" variant="outline" disabled={pending} onClick={() => { void run(`${basePath}/${employeeId}/credentials/rotate`, { target: 'access' }); }} data-testid={`ai-employee-rotate-access-${employeeId}`}>
              Change access code
            </Button>
            <Button type="button" variant="outline" disabled={pending} onClick={() => { void run(`${basePath}/${employeeId}/credentials/rotate`, { target: 'both' }); }} data-testid={`ai-employee-rotate-both-${employeeId}`}>
              Change both codes
            </Button>
            <Button type="button" variant="outline" disabled={pending} onClick={() => { void run(`${basePath}/${employeeId}/credentials/revoke`); }} data-testid={`ai-employee-revoke-codes-${employeeId}`}>
              Revoke codes
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
