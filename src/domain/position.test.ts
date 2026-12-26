import { readFileSync } from 'node:fs';
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { describe, expect, it } from 'vitest';
import { PClientSchema, PTransaction_Type as Type } from '../format/client_pb';
import { openPortfolioFile } from '../format/portfolioFile';
import { position, securityGain } from './position';
import { createConverter } from './rates';

const json = (name: string) => JSON.parse(readFileSync(`test/fixtures/${name}`, 'utf8'));

async function open(name: string) {
  const { client } = await openPortfolioFile(new Uint8Array(readFileSync(`test/fixtures/${name}.portfolio`)), 'contraseña-ñ1');
  return { client, converter: createConverter(json(`${name}-rates.json`), 'EUR', client.securities), expected: json(`${name}.json`) };
}

/** Each figure of the desktop, with the security and the currency it is of. */
const figures = (securities: Record<string, Record<string, Record<string, number>>>) =>
  Object.entries(securities).flatMap(([uuid, currencies]) =>
    Object.entries(currencies).map(([currency, values]) => ({ uuid, currency, values })),
  );

describe.each(['multi', 'fx'])('as the desktop computes it in %s', (name) => {
  it('values what is held and what it cost, first in first out and with fees and taxes', async () => {
    const { client, converter, expected } = await open(name);
    for (const { day, securities } of expected.holdings) {
      for (const { uuid, currency, values } of figures(securities)) {
        const result = position(client, converter.with(currency), uuid, day);
        // the desktop gives no price here without quotes, but the holdings do: the one of the last movement
        const price = values.price === 0 ? expect.any(BigInt) : BigInt(values.price!);
        expect(result, `${uuid} in ${currency} on ${day}`).toMatchObject({
          shares: BigInt(values.shares!),
          price,
          value: BigInt(values.value!),
          cost: BigInt(values.cost!),
          costPerShare: BigInt(values.costPerShare!),
        });
      }
    }
  });

  it('adds up the gain of a period', async () => {
    const { client, converter, expected } = await open(name);
    for (const { start, end, securities } of expected.intervals) {
      for (const { uuid, currency, values } of figures(securities)) {
        const gain = securityGain(client, converter.with(currency), uuid, start, end);
        expect(Number(gain), `${uuid} in ${currency} from ${start} to ${end}`).toBe(values.gain);
      }
    }
  });
});

it('has no purchase price once everything is sold', () => {
  const DAY = 20000;
  const at = (day: number) => timestampFromDate(new Date(day * 86_400_000));
  const trade = (type: Type, day: number): NonNullable<MessageInitShape<typeof PClientSchema>['transactions']>[number] => ({
    type,
    portfolio: 'a',
    security: 's',
    shares: 100_000_000n,
    currencyCode: 'EUR',
    amount: 1000n,
    date: at(day),
  });
  const client = create(PClientSchema, {
    baseCurrency: 'EUR',
    portfolios: [{ uuid: 'a' }],
    securities: [{ uuid: 's', currencyCode: 'EUR', prices: [{ date: BigInt(DAY), close: 1_000_000_000n }] }],
    transactions: [trade(Type.INBOUND_DELIVERY, DAY), trade(Type.OUTBOUND_DELIVERY, DAY + 1)],
  });
  expect(position(client, createConverter({}, 'EUR'), 's', DAY + 1)).toMatchObject({
    shares: 0n,
    value: 0n,
    cost: 0n,
    costPerShare: undefined,
  });
});
