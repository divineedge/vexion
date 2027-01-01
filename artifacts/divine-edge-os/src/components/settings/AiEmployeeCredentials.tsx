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
      <ApiFieldNotes address={address} />
      <DraftExamples address={address} />
      <StaffMessageExamples address={address} />
      <CustomerReviewExamples address={address} />
      <CustomerRecordExamples address={address} />
      <PhoneAccessExamples address={address} />
      <JobsVisitsExamples address={address} />
      <AutopayExamples address={address} />
      <InvoiceIntakeExamples address={address} />
      <PropertyListExamples address={address} />
      <PropertyMeasurementExamples address={address} />
      <InventoryCoverageExamples address={address} />
    </div>
  );
}

function InventoryCoverageExamples({ address }: { address: string }) {
  const examples = [
    { label: 'List every inventory item', body: '{"area":"inventory","mode":"view"}' },
    { label: 'List every chemical product', body: '{"area":"chemicals","mode":"view"}' },
    { label: 'Page the inventory list', body: '{"area":"inventory","mode":"view","change":{"page":1,"limit":50}}' },
    { label: 'Create a fertilizer item', body: '{"area":"inventory","mode":"edit","change":{"name":"Spring fertilizer","sku":"FERT-50","category":"Fertilizer","vendor":"SiteOne","taxInclusiveUnitCost":42.5,"purchaseSize":50,"purchaseUnit":"lb","usageUnit":"lb","coverageAmount":5000,"coverageUnit":"sqft"}}' },
    { label: 'Create a fitting item', body: '{"area":"inventory","mode":"edit","change":{"name":"Male Adapter","sku":"MA-34","category":"Irrigation","size":"3/4\\"","material":"PVC","scheduleRating":"Sch 40"}}' },
    { label: 'Edit an inventory description', body: '{"area":"inventory","mode":"edit","recordId":12,"change":{"description":"Brass ball valve"}}' },
    { label: 'Add several inventory items in one draft', body: '{"area":"inventory","mode":"edit","changes":[{"name":"Male Adapter","sku":"MA-34","category":"Irrigation","size":"3/4\\""},{"name":"Female Adapter","sku":"FA-34","category":"Irrigation","size":"3/4\\""}]}' },
    { label: 'Apply one inventory change to many items', body: '{"area":"inventory","mode":"edit","recordIds":[12,15,18],"change":{"quantity":4}}' },
    { label: 'Create a chemical product', body: '{"area":"chemicals","mode":"edit","change":{"name":"Broadleaf weed control","category":"Chemical","vendor":"SiteOne","taxInclusiveUnitCost":68,"purchaseSize":2.5,"purchaseUnit":"gal","usageUnit":"fl oz","applicationRate":4,"applicationRateUnit":"fl oz","applicationRateArea":1000,"applicationRateAreaUnit":"sqft","epaRegNumber":"524-343","activeIngredients":"Glyphosate 41%","labelSdsUrl":"https://example.com/broadleaf-label-sds"}}' },
    { label: 'View one chemical product', body: '{"area":"chemicals","mode":"view","recordId":12}' },
    { label: 'Estimate product for a property lawn', body: '{"area":"inventory","mode":"view","change":{"action":"estimate","propertyId":12}}' },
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
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-inventory-coverage-examples">
      <p className="text-xs text-muted-foreground">
        Inventory needs Read, Draft write, or Write. Chemicals needs its own grant. POST {address}/work with Authorization Bearer API code and header x-access-code.
        Create can set category, size, material, scheduleRating, vendor, tax-inclusive unit cost, purchase size and unit, usage unit, coverage, application rate, epaRegNumber, activeIngredients, and labelSdsUrl.
        View returns those label fields plus documents already stored for the product (id, documentType, fileName). PDF upload stays in the office Safety Sheets.
        1 gal = 128 fl oz. 16 wt oz = 1 lb. Stored oz stays a fluid ounce. Weight is not converted to volume. Draft write waits for approval.
        A plain inventory or chemicals list returns every item for this business. Send page or limit only when you want one page; the reply then includes total and nextPage.
        Estimate uses the property lawn size from quoting measurements.         Tax-inclusive unit cost stays off unless Include dollar amounts is on.
        One request can add or change many items. Send changes as a list, or recordIds with one shared change. That waits as one draft. A later inventory field, including a photo, is kept on the draft and shown in review.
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

function DraftExamples({ address }: { address: string }) {
  const examples = [
    { label: 'List own drafts', body: '{"area":"drafts","mode":"view"}' },
    { label: 'List pending drafts', body: '{"area":"drafts","mode":"view","change":{"status":"pending"}}' },
    { label: 'List approved drafts', body: '{"area":"drafts","mode":"view","change":{"status":"approved"}}' },
    { label: 'List rejected drafts', body: '{"area":"drafts","mode":"view","change":{"status":"rejected"}}' },
    { label: 'Look up one draft status', body: '{"area":"drafts","mode":"view","recordId":12}' },
    { label: 'Withdraw a pending draft', body: '{"area":"drafts","mode":"edit","recordId":12,"change":{"action":"withdraw"}}' },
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
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-draft-examples">
      <p className="text-xs text-muted-foreground">
        Drafts need this employee's API code and access code. No extra page grant. POST {address}/work with Authorization Bearer API code and header x-access-code.
        The employee sees only its own drafts. Status can be pending, approved, rejected, or withdrawn.
        GET {address}/drafts?status=pending and GET {address}/drafts/12 look up the same status.
        Withdraw or delete only while pending. That never applies the change. Replace recordId with the draft id.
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

function ApiFieldNotes({ address }: { address: string }) {
  const areas = [
    { area: 'Customers', view: 'name, email, phone, secondary phone, company, addresses, notes, tags, smsOptOut, emailOptOut, receiveTexts, receiveEmails, reviews', create: 'name, email, phone, secondaryPhone, company, notes, addresses, tags', edit: 'the same customer fields, including opt-out and review fields' },
    { area: 'Customer reviews', view: 'googleReviewLeft, facebookReviewLeft, dates, lastReviewRequestSentAt, lastReviewRequestChannel', create: 'none — record the review on the customer', edit: 'googleReviewLeft, googleReviewLeftAt, facebookReviewLeft, facebookReviewLeftAt, lastReviewRequestSentAt, lastReviewRequestChannel' },
    { area: 'Reviews', view: 'customer, rating, status, note, feedback, sent and responded dates, Google and Facebook left', create: 'name — stays a draft; approval does not send the request', edit: 'name on the draft path; Google and Facebook left are recorded on Customer reviews' },
    { area: 'Templates', view: 'name, channel, subject, body, category', create: 'name, channel, subject, body, optional category', edit: 'none — staff edit a saved template in the office app' },
    { area: 'Broadcast', view: 'channel, subject, body, audience, photos, status, opens, clicks, replies, unsubscribes', create: 'channel, subject, body, audience, photos — stays unsent until approved', edit: 'none on a live send' },
    { area: 'Jobs', view: 'title, status, customer, employee, crew, dates, completion photos', create: 'title, scheduledAt, customerId, description', edit: 'title' },
  ];
  return (
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-api-notes">
      <p className="text-xs text-muted-foreground">
        Field notes for bots. GET {address}/notes lists every area. POST {address}/work with the fields below.
        Customer lists return 50 at a time. Broadcast drafts stay unsent until an employee approves and sends them.
      </p>
      {areas.map((item) => (
        <div key={item.area} className="space-y-0.5 text-xs">
          <p className="font-medium">{item.area}</p>
          <p className="text-muted-foreground">Owner sees: {item.view}</p>
          <p className="text-muted-foreground">Create: {item.create}</p>
          <p className="text-muted-foreground">Edit: {item.edit}</p>
        </div>
      ))}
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
        List staff and list messages use the same view request. recipients has each staff member id and name. records has conversation id, title, and message bodies.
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

function CustomerReviewExamples({ address }: { address: string }) {
  const examples = [
    {
      label: 'Read customer reviews',
      body: '{"area":"customerReviews","mode":"view","recordId":2}',
    },
    {
      label: 'Edit customer reviews',
      body: '{"area":"customerReviews","mode":"edit","recordId":2,"change":{"googleReviewLeft":true,"googleReviewLeftAt":"2026-12-22","facebookReviewLeft":true,"facebookReviewLeftAt":"2026-12-23","lastReviewRequestSentAt":"2026-12-19","lastReviewRequestChannel":"sms"}}',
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
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-review-examples">
      <p className="text-xs text-muted-foreground">
        Customer reviews needs Read, Draft write, or Write. Customers can stay Read. POST {address}/work with Authorization Bearer API code and header x-access-code.
        This path changes only Google review left, Facebook review left, and the last review request date and channel. Draft write waits for approval.
        Replace recordId with the customer id.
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

function CustomerRecordExamples({ address }: { address: string }) {
  const examples = [
    { label: 'List customers with full contact fields', body: '{"area":"customers","mode":"view","change":{"page":1,"limit":50}}' },
    { label: 'Open one customer record', body: '{"area":"customers","mode":"view","recordId":2}' },
    { label: 'Edit customer contact details', body: '{"area":"customers","mode":"edit","recordId":2,"change":{"phone":"555-0142","secondaryPhone":"555-0199","notes":"Gate on the left","tags":["VIP"]}}' },
    { label: 'Change several customers in one draft', body: '{"area":"customers","mode":"edit","changes":[{"recordId":2,"change":{"phone":"555-0142"}},{"recordId":8,"change":{"notes":"Gate on the left"}}]}' },
    { label: 'Add several customers in one draft', body: '{"area":"customers","mode":"edit","changes":[{"action":"create","name":"Pat Rivera","email":"pat@example.com","phone":"555-0100"},{"action":"create","name":"Lee Nguyen","email":"lee@example.com","phone":"555-0120"}]}' },
    { label: 'Add a staff note', body: '{"area":"customers","mode":"edit","recordId":2,"change":{"staffNote":"Call before arrival"}}' },
    { label: 'List call and dispatch notes', body: '{"area":"callDispatchNotes","mode":"view"}' },
    { label: 'Add a call note', body: '{"area":"callDispatchNotes","mode":"edit","change":{"kind":"call","customerId":2,"body":"Customer asked about Thursday"}}' },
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
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-customer-record-examples">
      <p className="text-xs text-muted-foreground">
        Customers needs Read, Draft write, or Write. POST {address}/work with Authorization Bearer API code and header x-access-code.
        View returns the customer fields staff see on the record: phone, secondary phone, email, addresses, notes, tags, contacts, preferences, and reviews.
        Related tabs appear when those grants are on: Properties, Schedule, Visits, Billing, Estimates, Plans, and Blueprints.
        Include dollar amounts shows spend, balances, job prices, invoice totals, and plan prices.
        Portal passwords, tokens, and payment credentials stay off. Draft write waits for approval.
        Replace recordId with the customer id.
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

function PhoneAccessExamples({ address }: { address: string }) {
  const examples = [
    { label: 'List customers with phone numbers', body: '{"area":"customers","mode":"view","change":{"page":1,"limit":50}}' },
    { label: 'List leads with phone numbers', body: '{"area":"leads","mode":"view"}' },
    { label: 'Open one lead record', body: '{"area":"leads","mode":"view","recordId":2}' },
    { label: 'Edit a lead phone number', body: '{"area":"leads","mode":"edit","recordId":2,"change":{"phone":"555-0142","secondaryPhone":"555-0199"}}' },
    { label: 'Create a customer with phone numbers', body: '{"area":"customers","mode":"edit","change":{"action":"create","name":"Pat Rivera","email":"pat@example.com","phone":"555-0100","secondaryPhone":"555-0101"}}' },
    { label: 'Create a lead with phone numbers', body: '{"area":"leads","mode":"edit","change":{"action":"create","name":"Lee Nguyen","email":"lee@example.com","phone":"555-0120","secondaryPhone":"555-0121"}}' },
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
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-phone-access-examples">
      <p className="text-xs text-muted-foreground">
        Customers and Leads need Read, Draft write, or Write. POST {address}/work with Authorization Bearer API code and header x-access-code.
        Customer and lead lists and records include phone and secondaryPhone. Create needs name, email, and phone. secondaryPhone is optional.
        Draft write waits for approval. Replace recordId with the lead id.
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

function AutopayExamples({ address }: { address: string }) {
  const examples = [
    { label: 'Read customer autopay', body: '{"area":"customers","mode":"view","recordId":1}' },
    { label: 'List customers with autopay fields', body: '{"area":"customers","mode":"view","change":{"page":1,"limit":50}}' },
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
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-autopay-examples">
      <p className="text-xs text-muted-foreground">
        Customers View shows autopay on file, method type, last 4, consent date, and failed-charge flag. Tokens are never returned.
        Charging, refunds, and sending invoices stay blocked. POST {address}/work with Authorization Bearer API code and header x-access-code.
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

function JobsVisitsExamples({ address }: { address: string }) {
  const examples = [
    {
      label: 'List jobs',
      body: '{"area":"jobs","mode":"view"}',
    },
    {
      label: 'List completed jobs in a date range',
      body: '{"area":"jobs","mode":"view","change":{"status":"completed","startDate":"2026-12-01","endDate":"2026-12-31"}}',
    },
    {
      label: 'List visits',
      body: '{"area":"visits","mode":"view"}',
    },
    {
      label: 'List completed visits in a date range',
      body: '{"area":"visits","mode":"view","change":{"status":"completed","startDate":"2026-12-01","endDate":"2026-12-31"}}',
    },
    {
      label: 'List completed jobs that are not invoiced',
      body: '{"area":"jobs","mode":"view","change":{"status":"completed","invoiced":false,"page":1,"limit":50}}',
    },
    {
      label: 'List overdue invoices for one customer',
      body: '{"area":"billing","mode":"view","change":{"status":"overdue","customerId":12,"page":1,"limit":50}}',
    },
    {
      label: 'List customers with billing fields',
      body: '{"area":"customers","mode":"view","change":{"page":1,"limit":50,"filter":"active"}}',
    },
    {
      label: 'List Stripe payments and payouts',
      body: '{"area":"billing","mode":"view","change":{"kind":"payments","page":1,"limit":50}}',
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
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-jobs-visits-examples">
      <p className="text-xs text-muted-foreground">
        Jobs needs the Schedule grant. Visits needs the Visits grant. POST {address}/work with Authorization Bearer API code and header x-access-code.
        Job status can be scheduled, waitlist, in_progress, completed, on_hold, or cancelled.
        Visit status can be upcoming or completed. startDate and endDate are YYYY-MM-DD and include both days.
        Job prices stay off unless Include dollar amounts is on.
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

function InvoiceIntakeExamples({ address }: { address: string }) {
  const examples = [
    { label: 'List uploaded invoices', body: '{"area":"invoiceIntake","mode":"view"}' },
    { label: 'Page invoice intake', body: '{"area":"invoiceIntake","mode":"view","change":{"page":1,"limit":50}}' },
    { label: 'Open one invoice', body: '{"area":"invoiceIntake","mode":"view","change":{"invoiceId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}}' },
    { label: 'Edit an invoice', body: '{"area":"invoiceIntake","mode":"edit","change":{"invoiceId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","invoiceNumber":"480584","totalAmount":40,"paymentStatus":"paid"}}' },
    { label: 'Set invoice terms', body: '{"area":"invoiceIntake","mode":"edit","change":{"invoiceId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","terms":"Net 30"}}' },
    { label: 'List overdue invoices', body: '{"area":"invoiceIntake","mode":"view","change":{"overdue":true}}' },
    { label: 'List invoices due in a range', body: '{"area":"invoiceIntake","mode":"view","change":{"dueFrom":"2026-12-01","dueTo":"2026-12-31"}}' },
    { label: 'Archive an invoice', body: '{"area":"invoiceIntake","mode":"edit","recordId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","change":{"action":"archive"}}' },
    { label: 'Delete an invoice', body: '{"area":"invoiceIntake","mode":"edit","change":{"invoiceId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","action":"delete","confirm":true}}' },
    { label: 'Create a draft inventory receipt', body: '{"area":"invoiceIntake","mode":"edit","change":{"invoiceId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","action":"create_receipt"}}' },
    { label: 'Add an unmatched line as a new inventory part', body: '{"area":"invoiceIntake","mode":"edit","change":{"invoiceId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","action":"create_inventory_part","lineId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"}}' },
    { label: 'List inventory receipts', body: '{"area":"invoiceIntake","mode":"view","change":{"kind":"receipts"}}' },
    { label: 'Search inventory to link a line', body: '{"area":"invoiceIntake","mode":"view","change":{"kind":"inventory","q":"BLD-1"}}' },
    { label: 'Page the full inventory list', body: '{"area":"invoiceIntake","mode":"view","change":{"kind":"inventory","page":2,"limit":50}}' },
    { label: 'Create a part with inventory fields', body: '{"area":"invoiceIntake","mode":"edit","change":{"invoiceId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","action":"create_inventory_part","lineId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","category":"Fertilizer","type":"Bagged product","size":"50 lb","purchaseSize":50,"purchaseUnit":"lb","coverageAmount":5000}}' },
    { label: 'Link a line to an inventory part', body: '{"area":"invoiceIntake","mode":"edit","change":{"invoiceId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","action":"link_inventory","lineId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","inventoryItemId":12}}' },
    { label: 'Find invoices linked to an inventory part', body: '{"area":"invoiceIntake","mode":"view","change":{"inventory":"Mower blade"}}' },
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
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-invoice-intake-examples">
      <p className="text-xs text-muted-foreground">
        Invoice intake needs Read, Draft write, or Write. POST {address}/work with Authorization Bearer API code and header x-access-code.
        List shows date uploaded, vendor, invoice number, payment status, terms, due date, overdue, inventory import, duplicate flags, and line items with item, SKU, quantity, and inventory part.
        Filter with overdue true, or dueFrom and dueTo. Terms such as Net 30 set the due date from the invoice date when a due date is not given.
        Page and limit return a shorter bookkeeper list and hide archived invoices.
        Archive by UUID needs Write or Draft write. Amounts stay off unless Include dollar amounts is on. Draft write waits for approval.
        Replace invoiceId with the id from the list. Open the original file at {address}/invoice-intake/invoiceId/file.
        A delete of an invoice whose costs were already pulled into inventory also needs confirmInventory true.
        Create a draft inventory receipt from an invoice. The receipt stays pending and does not change stock until office staff mark it received.
        If a line does not match an existing part, add it as a new inventory part. A matching SKU or name reuses the existing part. Quantity stays 0 until the receipt is received.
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

function PropertyListExamples({ address }: { address: string }) {
  const examples = [
    { label: 'List properties', body: '{"area":"properties","mode":"view","change":{"page":1,"limit":50}}' },
    { label: 'Next property page', body: '{"area":"properties","mode":"view","change":{"page":2,"limit":50}}' },
    { label: 'Find a property by address', body: '{"area":"properties","mode":"view","change":{"q":"Broadway","page":1,"limit":50}}' },
    { label: 'List one customer\'s properties', body: '{"area":"properties","mode":"view","change":{"customerId":12,"page":1,"limit":50}}' },
    { label: 'Open one property', body: '{"area":"properties","mode":"view","recordId":12}' },
    { label: 'Move the property location pin', body: '{"area":"properties","mode":"edit","recordId":12,"change":{"lat":39.7394,"lng":-104.9901}}' },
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
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-property-examples">
      <p className="text-xs text-muted-foreground">
        Properties needs Read, Draft write, or Write. POST {address}/work with Authorization Bearer API code and header x-access-code.
        The list is paged. page and limit default to 1 and 50, and limit can be up to 200. The response includes records, page, limit, total, and nextPage.
        q searches address, nickname, and city. customerId keeps one customer's properties. Open a property by recordId even when it is not on the first page.
        Each property includes lat, lng, geofence, measurement polygons, and mapPins for the location pin, geofence, and every measurement dot.
        Move the location pin with change lat and lng. Draft write waits for approval.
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

function PropertyMeasurementExamples({ address }: { address: string }) {
  const examples = [
    { label: 'List properties to measure', body: '{"area":"propertyMeasurements","mode":"view","change":{"page":1,"limit":50}}' },
    { label: 'Open one property location', body: '{"area":"propertyMeasurements","mode":"view","recordId":12}' },
    { label: 'Save an area measurement', body: '{"area":"propertyMeasurements","mode":"edit","recordId":12,"change":{"measurements":[{"label":"Front Lawn","zoneTypeId":"1","mode":"area","vertices":[[39.7392,-104.9903],[39.7392,-104.9901],[39.7394,-104.9901],[39.7394,-104.9903]]}]}}' },
    { label: 'Save a linear measurement', body: '{"area":"propertyMeasurements","mode":"edit","recordId":12,"change":{"measurements":[{"label":"Fence Line","zoneTypeId":"6","mode":"linear","vertices":[[39.7392,-104.9903],[39.7394,-104.9903]]}]}}' },
    { label: 'Move the property location pin', body: '{"area":"propertyMeasurements","mode":"edit","recordId":12,"change":{"lat":39.7394,"lng":-104.9901}}' },
    { label: 'Move one measurement pin', body: '{"area":"propertyMeasurements","mode":"edit","recordId":12,"change":{"measurementId":"front","vertexIndex":0,"lat":39.7393,"lng":-104.9902}}' },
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
    <div className="space-y-2 rounded-md border p-2" data-testid="ai-employee-measurement-examples">
      <p className="text-xs text-muted-foreground">
        Property measurements needs Read, Draft write, or Write. POST {address}/work with Authorization Bearer API code and header x-access-code.
        The property list is paged the same way as Properties: page, limit, q, and customerId. nextPage is the next page, or null on the last page.
        View with a property id returns the address, every map pin, saved measurements, zone types, and an imagery path.
        Open satellite imagery at {address}/properties/propertyId/imagery. Area and length are computed from the submitted points.
        Move the location pin with change lat and lng. Move one measurement dot with measurementId, vertexIndex, lat, and lng.
        Draft write waits for approval. Replace recordId with the property id from the list.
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
