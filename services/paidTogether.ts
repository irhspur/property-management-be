// The remark saved on every Payment of a lump sum when the owner writes none:
// "Paid together for Bhadra 2083 and Asoj 2083". It is for people to read, and
// a snapshot: later edits to one Payment don't rewrite the others.

import { RentAccount } from './rentAccount';
import { addDays } from '../utils/businessDate';
import { toBsMany } from '../utils/nepaliCalendar';
import { BulkPaymentSchema } from '../schemas/index';
import { DbClient } from '../types';

const MAX_LENGTH: number = (BulkPaymentSchema.remarks as { maxLen: number }).maxLen;

// Rent periods follow Gregorian months, so their starts drift around the first
// of a BS month. A start this many days before or after it still counts as it.
const DRIFT_DAYS = 3;

// How to write one period, and a stretch of consecutive ones.
interface Wording {
  first: (periodStart: string) => string;
  last: (periodStart: string) => string;
  run: (periodStarts: string[]) => string[];
}

const joinList = (items: string[]): string =>
  items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0];

// Split where the next period paid isn't the next one on the grid.
const consecutiveRuns = (periodStarts: string[], account: RentAccount): string[][] => {
  const runs: string[][] = [];
  for (const p of periodStarts) {
    const run = runs[runs.length - 1];
    if (run && addDays(account.periodEnd(run[run.length - 1]), 1) === p) run.push(p);
    else runs.push([p]);
  }
  return runs;
};

// Each period by the BS month it starts at, or null if one starts too far from
// the first of any month.
const byMonth = async (periodStarts: string[], client: DbClient): Promise<Wording | null> => {
  // Moved on by the drift, a start that counts lands in the first days of the
  // month it is named after, whichever side of the first it was on.
  const moved = (p: string): string => addDays(p, DRIFT_DAYS);
  const bs = await toBsMany(periodStarts.map(moved), client);
  const names = new Map<string, string>();
  for (const p of periodStarts) {
    const date = bs.get(moved(p));
    if (!date || date.day > 2 * DRIFT_DAYS + 1) return null;
    names.set(p, `${date.month_name} ${date.bs_year}`);
  }
  const name = (p: string): string => names.get(p)!;
  return {
    first: name,
    last: name,
    run: (run) => (run.length > 2 ? [`${name(run[0])} to ${name(run[run.length - 1])}`] : run.map(name)),
  };
};

// Each run from its first day to its last: BS dates, or Gregorian ones for all
// if any is past the seeded calendar (ADR-0006).
const byDate = async (periodStarts: string[], account: RentAccount, client: DbClient): Promise<Wording> => {
  const bs = await toBsMany(periodStarts.flatMap((p) => [p, account.periodEnd(p)]), client);
  const seeded = [...bs.values()].every((date) => date !== null);
  const write = (adDate: string): string => {
    if (!seeded) return adDate;
    const { day, month_name, bs_year } = bs.get(adDate)!;
    return `${day} ${month_name} ${bs_year}`;
  };
  const last = (p: string): string => write(account.periodEnd(p));
  return { first: write, last, run: (run) => [`${write(run[0])} to ${last(run[run.length - 1])}`] };
};

// `periodStarts` are the periods paid, in order, all on the account's grid.
export const paidTogetherRemark = async (
  periodStarts: string[],
  account: RentAccount,
  client: DbClient
): Promise<string> => {
  const wording =
    (account.monthsPerPeriod === 1 ? await byMonth(periodStarts, client) : null) ??
    (await byDate(periodStarts, account, client));

  const remark = `Paid together for ${joinList(consecutiveRuns(periodStarts, account).flatMap(wording.run))}`;
  if (remark.length <= MAX_LENGTH) return remark;
  const first = wording.first(periodStarts[0]);
  const last = wording.last(periodStarts[periodStarts.length - 1]);
  return `Paid together for ${periodStarts.length} periods from ${first} to ${last}`;
};
