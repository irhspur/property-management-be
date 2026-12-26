// Recording a lump sum as one rent Payment per period
// (POST .../agreement/:agreementId/payments/bulk).
import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';
import { useTestDatabase } from './support/db';
import { useApp } from './support/http';
import * as fixtures from './support/fixtures';
import { today, monthOf, dateOnly } from '../utils/businessDate';

const db = useTestDatabase();

const app = useApp((a) => {
  a.use('/property-owner', require('../routes/paymentRoutes'));
});

const t = today();
const month = (offset: number): string => monthOf(t, offset).from;

// Monthly from the 1st, 10,000 a month, 3 years from 14 months back: 15 periods
// have fallen due (offsets -14 to 0) and 21 are still to come (1 to 21).
let agreementId: string;

const url = (id = agreementId) => `/property-owner/tenant/${app.ids.tenant}/agreement/${id}`;

const lumpSum = (body: Record<string, unknown>, opts: { id?: string; as?: 'admin' | 'owner' | 'tenant' } = {}) =>
  app.call('POST', `${url(opts.id)}/payments/bulk`, {
    as: opts.as ?? 'owner',
    body: { paid_on: month(-1), payment_method_id: 1, ...body },
  });

const split = (res: { status: number; body: any }) => {
  assert.equal(res.status, 200, JSON.stringify(res.body));
  // DATE columns arrive as the local midnight they were read at.
  return res.body.data.map((p: any) => [dateOnly(new Date(p.covers_period_start)), p.amount]);
};

const saved = async (): Promise<{ payments: number; events: number }> =>
  db.one(`SELECT (SELECT COUNT(*)::int FROM payments p JOIN agreements a USING (agreement_id) WHERE a.tenant_id = $1) AS payments,
                 (SELECT COUNT(*)::int FROM activity_event WHERE type = 'payment.recorded' AND owner_id = $2) AS events`,
    [app.ids.tenant, app.ids.owner]);

const agreementFor = async (opts: Partial<fixtures.AgreementOptions>): Promise<string> =>
  (await fixtures.agreement({
    property: await fixtures.property(app.ids.owner), tenant: app.ids.tenant, status: 'ended', ...opts,
  })).agreement_id;

describe('recording a lump sum', () => {
  before(async () => {
    agreementId = await agreementFor({ status: 'active', start: month(-14) });
  });

  test('saves one rent Payment per period, overdue and future, and returns them in period order', async () => {
    const res = await lumpSum({ amount: 25000.5, covers_period_start: month(-1), remarks: 'cash' });
    assert.deepEqual(split(res), [
      [month(-1), '10000.00'],
      [month(0), '10000.00'],
      [month(1), '5000.50'],
    ]);
    assert.equal(res.body.status, 'AK');

    // Each has the shape the single-payment endpoint returns.
    const single = await app.call('POST', `${url()}/payment`, {
      as: 'owner',
      body: { payment_purpose_id: 1, payment_method_id: 1, amount: 1, paid_on: month(-1), covers_period_start: month(5) },
    });
    for (const p of res.body.data) {
      assert.deepEqual(Object.keys(p), Object.keys(single.body.data));
      assert.equal(p.payment_purpose_id, 1);
      assert.equal(p.payment_method_id, 1);
      assert.equal(p.remarks, 'cash');
      assert.equal(p.paid_on, single.body.data.paid_on);
    }
  });

  test('an admin may use the route, a tenant may not, and another owner\'s Agreement is 404', async () => {
    const body = { amount: 10000, covers_period_start: month(0) };
    const others = (await fixtures.agreement({
      property: await fixtures.property(await fixtures.owner()), tenant: app.ids.tenant, status: 'ended',
    })).agreement_id;
    assert.equal((await lumpSum(body, { id: others })).status, 404);
    assert.equal((await lumpSum(body, { as: 'tenant' })).status, 403);
    // Past the role check, then refused as not theirs.
    assert.equal((await lumpSum(body, { as: 'admin' })).status, 404);
    assert.deepEqual(await saved(), { payments: 0, events: 0 });
  });

  test('tops up a partly paid period and skips paid ones; only rent counts as paid', async () => {
    await fixtures.payment(agreementId, { covers: month(-2), amount: 4000 });
    await fixtures.payment(agreementId, { covers: month(-1), amount: 10000 });
    await fixtures.payment(agreementId, { purpose: 3, covers: null, amount: 10000 });
    assert.deepEqual(split(await lumpSum({ amount: '18000', covers_period_start: month(-2) })), [
      [month(-2), '6000.00'],
      [month(0), '10000.00'],
      [month(1), '2000.00'],
    ]);
  });

  test('prices each period at its Rent In Force across an increment', async () => {
    const id = await agreementFor({ start: '2024-01-01', end: '2025-06-30', increments: true });
    assert.deepEqual(split(await lumpSum({ amount: 26000, covers_period_start: '2024-12-01' }, { id })), [
      ['2024-12-01', '10000.00'],
      ['2025-01-01', '11000.00'],
      ['2025-02-01', '5000.00'],
    ]);
  });

  test('a quarterly, ended Agreement: up to its last period and no further', async () => {
    const id = await agreementFor({ start: '2024-01-15', end: '2024-12-31', periodId: 2 });
    const over = await lumpSum({ amount: 20000.01, covers_period_start: '2024-07-15' }, { id });
    assert.equal(over.status, 400);
    assert.match(over.body.message, /20000\.00/);
    assert.deepEqual(split(await lumpSum({ amount: 20000, covers_period_start: '2024-07-15' }, { id })), [
      ['2024-07-15', '10000.00'],
      ['2024-10-15', '10000.00'],
    ]);
  });

  test('records one payment.recorded Activity Event per Payment, with its own amount', async () => {
    const { body } = await lumpSum({ amount: 15000, covers_period_start: month(0) });
    const events = await db.query(
      `SELECT subject_id, (context->>'amount')::float8 AS amount FROM activity_event
       WHERE type = 'payment.recorded' AND owner_id = $1`,
      [app.ids.owner]
    );
    assert.deepEqual(
      new Map(events.map((e) => [e.subject_id, e.amount])),
      new Map([[body.data[0].payment_id, 10000], [body.data[1].payment_id, 5000]])
    );
    assert.equal(events.length, 2);
  });

  test('a blank remark is saved as null', async () => {
    const { body } = await lumpSum({ amount: 5000, covers_period_start: month(0), remarks: '  ' });
    assert.deepEqual(body.data.map((p: any) => p.remarks), [null]);
  });

  test('refuses a bad request and saves nothing', async () => {
    const good = { amount: 10000, covers_period_start: month(0) };
    const bad: [string, Record<string, unknown>][] = [
      ['off the grid', { covers_period_start: month(0).slice(0, 8) + '02' }],
      ['before the term', { covers_period_start: month(-15) }],
      ['after the last period', { covers_period_start: month(22) }],
      ['no starting period', { covers_period_start: '' }],
      ['zero', { amount: 0 }],
      ['negative', { amount: -5 }],
      ['fractions of a paisa', { amount: 100.005 }],
      ['no amount', { amount: '' }],
      ['no payment date', { paid_on: '' }],
      ['paid in the future', { paid_on: month(2) }],
      ['no method', { payment_method_id: '' }],
      ['a long remark', { remarks: 'x'.repeat(256) }],
    ];
    for (const [what, change] of bad) {
      const res = await lumpSum({ ...good, ...change });
      assert.equal(res.status, 400, `${what}: ${JSON.stringify(res.body)}`);
    }
    const over = await lumpSum({ amount: 220000.01, covers_period_start: month(0) });
    assert.equal(over.status, 400);
    assert.match(over.body.message, /220000\.00/); // this period and the 21 to come
    assert.deepEqual(await saved(), { payments: 0, events: 0 });
  });

  test('repeating a request that fully paid its starting period is refused', async () => {
    const body = { amount: 15000, covers_period_start: month(0) };
    assert.equal((await lumpSum(body)).status, 200);
    const again = await lumpSum(body);
    assert.equal(again.status, 400);
    assert.match(again.body.message, /already fully paid/);
    assert.deepEqual(await saved(), { payments: 2, events: 2 });
  });

  test('if one Payment can\'t be saved, none are', async () => {
    // The second period's insert fails, after the first has gone in.
    await db.query(`ALTER TABLE payments ADD CONSTRAINT no_small_payments CHECK (amount >= 10000) NOT VALID`);
    assert.equal((await lumpSum({ amount: 15000, covers_period_start: month(0) })).status, 500);
    assert.deepEqual(await saved(), { payments: 0, events: 0 });
  });

  test('the Statement and Ledger agree with the split', async () => {
    const get = async (path: string) => (await app.call('GET', path, { as: 'owner' })).body;
    const statement = async () => (await get(`${url()}/statement`)).data;
    const before = await statement();
    await lumpSum({ amount: 35000, covers_period_start: month(-1) });

    const after = await statement();
    assert.equal(before.lifetime_arrears - after.lifetime_arrears, 20000);
    assert.equal(before.remaining_contract_rent - after.remaining_contract_rent, 15000);
    assert.equal(before.remaining_periods - after.remaining_periods, 1);

    const window = `from=${month(-1)}&to=${month(-1)}`;
    assert.equal((await get(`/property-owner/payments/summary?${window}`)).data.total_rent_collected, 35000);

    // Payments saved together share paid_on and created_at; paging through them
    // still shows each exactly once, latest period first.
    const paged: string[] = [];
    for (let offset = 0; offset < 4; offset++) {
      const { data } = await get(`/property-owner/payments?${window}&limit=1&offset=${offset}`);
      paged.push(dateOnly(new Date(data[0].covers_period_start)));
    }
    assert.deepEqual(paged, [month(2), month(1), month(0), month(-1)]);
  });
});
