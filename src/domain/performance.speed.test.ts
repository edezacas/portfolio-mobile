// `pnpm test` runs this file alone, after the others: a CPU time limit is not met next to them.
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { expect, it } from 'vitest';
import { PClientSchema, PTransaction_Type as Type } from '../format/client_pb';
import { performance } from './performance';
import { createConverter } from './rates';

const DAY = 20000;
const price = (day: number, close: bigint) => ({ date: BigInt(day), close });
const SHARE = 100_000_000n;

type Client = MessageInitShape<typeof PClientSchema>;
type Transaction = NonNullable<Client['transactions']>[number];
const client = (init: Client) =>
  create(PClientSchema, {
    baseCurrency: 'EUR',
    accounts: [{ uuid: 'cash', currencyCode: 'EUR' }],
    portfolios: [{ uuid: 'a' }],
    ...init,
  });
const cash = (type: Type, day: number, amount: bigint, rest: Partial<Transaction>) =>
  ({ type, account: 'cash', currencyCode: 'EUR', amount, date: timestampFromDate(new Date(day * 86_400_000)), ...rest }) as Transaction;

it('covers 10 years of 50 securities in under a second', () => {
  const days = Array.from({ length: 3653 }, (_, i) => DAY + i);
  const securities = Array.from({ length: 50 }, (_, i) => ({
    uuid: `s${i}`,
    currencyCode: ['EUR', 'USD', 'TWD'][i % 3]!,
    prices: days.map((day) => price(day, BigInt(day) * 1_234_567n)),
  }));
  const many = client({
    securities,
    transactions: securities.map((s) => cash(Type.INBOUND_DELIVERY, DAY, 100n, { portfolio: 'a', security: s.uuid, shares: SHARE })),
  });
  // the dollar and the Taiwan dollar go through securities of the file
  const exchange = create(PClientSchema, {
    securities: [
      ['EUR', 'USD'],
      ['USD', 'TWD'],
    ].map(([currencyCode, targetCurrencyCode]) => ({
      currencyCode,
      targetCurrencyCode,
      prices: days.map((day) => price(day, BigInt(day) * 6_789n)),
    })),
  }).securities;
  const rates = createConverter({ USD: days.map((day) => ({ day, rate: '1.0834' })) }, 'EUR', exchange);

  // CPU time of this thread, and the fastest of up to three runs: a busy machine inflates it too
  let fastest = Infinity;
  for (let run = 0; run < 3 && fastest >= 1000; run++) {
    const started = process.threadCpuUsage();
    performance(many, rates, DAY, days.at(-1)!);
    const { user, system } = process.threadCpuUsage(started);
    fastest = Math.min(fastest, (user + system) / 1000);
  }
  expect(fastest).toBeLessThan(1000);
  // room for the three runs, so that slow code fails on the limit above
}, 30_000);
