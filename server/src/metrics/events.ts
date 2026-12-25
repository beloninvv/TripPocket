import { z } from 'zod';

export const platforms = ['ios', 'android', 'other'] as const;
export const tabs = ['tab_add', 'tab_journal', 'tab_overview', 'tab_trips', 'tab_funds', 'profile'] as const;
export const manual = ['income', 'expense', 'trip_expense', 'fund_expense'] as const;
export const actions = [...manual, 'fund_other', 'fund_deposit', 'fund_return', 'create_fund', 'create_trip'] as const;
export const kinds = [...tabs, ...actions] as const;
export type Kind = typeof kinds[number];
export type Platform = typeof platforms[number];
export function isManual(kind: Kind) {
  return manual.some(value => value === kind);
}

export const eventsSchema = z.strictObject({
  generation: z.uuid(),
  events: z.array(z.strictObject({
    delivery: z.uuidv4(),
    day: z.iso.date(),
    platform: z.enum(platforms),
    kind: z.enum(kinds),
    lag: z.number().int().min(0).max(4).nullable(),
  }).refine(event => event.lag === null || isManual(event.kind))).min(1).max(50),
}).refine(value => new Set(value.events.map(e => e.delivery.toLowerCase())).size === value.events.length);
