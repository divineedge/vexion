import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';

export function AiPermissionHelp({ testId = 'ai-permission-help' }: { testId?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-7 w-7 shrink-0 rounded-full text-sm font-semibold"
          aria-label="What Read, Write, and Draft write mean"
          title="What Read, Write, and Draft write mean"
          data-testid={testId}
        >
          ?
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={16}
        className="w-[min(24rem,calc(100vw-1.5rem))] space-y-3 p-4 text-sm leading-relaxed"
        data-testid={`${testId}-box`}
      >
        <p className="font-semibold text-foreground">AI employee permissions</p>
        <p>Each row is one page from the office tabs. Pages are grouped by department, such as Customers, Field Ops, Finance, and Marketing. Minimize a department to hide its rows. Off, Read, Draft write, and Write stay visible while you scroll. Turning on one page does not turn on the others.</p>
        <p>Include dollar amounts is one choice at the top of the permissions. It applies to every area that has dollar amounts. A new employee starts with dollar amounts hidden.</p>
        <p><span className="font-medium">Read</span> lets the AI employee look at this area. They cannot add or change anything.</p>
        <p><span className="font-medium">Write</span> lets the AI employee create or change records. Customer, job, invoice, and estimate creates still follow Automatic add: they wait for an admin unless that setting is on. Other Write changes land right away.</p>
        <p><span className="font-medium">Draft write</span> lets the AI employee prepare a change, but it stays a draft until an employee approves it. The change does not show on customer, schedule, billing, or portal pages before that. People who review drafts get an alert on the dashboard and on Tasks so they can complete it.</p>
        <p>One work request can hold many changes in the same area. Send <span className="font-medium">changes</span> as a list, or send <span className="font-medium">recordIds</span> with one shared change. That becomes one draft, one alert, and one review. A bulk draft can hold up to 100 changes. Single-record requests keep working as before.</p>
      </PopoverContent>
    </Popover>
  );
}
