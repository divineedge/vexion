import { describe, expect, it } from 'vitest';
import { formatStaffMessageEvent, staffMessageTimeLine } from '../src/lib/staffMessageTimes';

const now = new Date('2027-01-01T18:00:00');

describe('staff message sent and seen times', () => {
  it('shows only the clock time for events from today', () => {
    const formatted = formatStaffMessageEvent('2027-01-01T15:42:00', now);
    expect(formatted).toMatch(/3:42/);
    expect(formatted).not.toMatch(/Jan|2027|day/);
  });

  it('shows relative days for events within the past week', () => {
    expect(formatStaffMessageEvent('2026-12-28T15:42:00', now)).toBe('4 days ago');
    expect(formatStaffMessageEvent('2026-12-27T09:00:00', now)).toBe('5 days ago');
    expect(formatStaffMessageEvent('2026-12-31T09:00:00', now)).toBe('1 day ago');
  });

  it('shows the actual date after a week', () => {
    const formatted = formatStaffMessageEvent('2026-12-20T15:42:00', now);
    expect(formatted).toMatch(/Dec/);
    expect(formatted).toMatch(/20/);
    expect(formatted).toMatch(/2026/);
    expect(formatted).not.toMatch(/day ago/);
  });

  it('omits seen when the message has not been opened', () => {
    expect(staffMessageTimeLine('2026-12-28T15:42:00', null, now)).toBe('sent 4 days ago');
    expect(staffMessageTimeLine('2026-12-28T15:42:00', undefined, now)).toBe('sent 4 days ago');
  });

  it('includes seen when a recipient has opened the message', () => {
    expect(staffMessageTimeLine('2026-12-27T15:42:00', '2026-12-28T16:00:00', now)).toBe('sent 5 days ago · seen 4 days ago');
  });
});
