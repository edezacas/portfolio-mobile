import { readFileSync } from 'node:fs';
import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { beforeAll, describe, expect, it } from 'vitest';
import { PClientSchema, PTransaction_Type as Type, type PClient, type PSecurity } from '../format/client_pb';
import { openPortfolioFile } from '../format/portfolioFile';
import { benchmarkSeries, desktopBenchmarks } from './benchmark';
import { performance } from './performance';
import { createConverter } from './rates';

const json = (name: string) => JSON.parse(readFileSync(`test/fixtures/${name}`, 'utf8'));
const DAY = 20000;
const price = (day: number, close: bigint) => ({ date: BigInt(day), close });
const eur = createConverter({ USD: [{ day: 1, rate: '2' }, { day: DAY + 2, rate: '1' }] }, 'EUR');

type Security = NonNullable<MessageInitShape<typeof PClientSchema>['securities']>[number];
function series(security: Security | Partial<PSecurity>, start = DAY, end = DAY + 4) {
  const client = create(PClientSchema, {
    baseCurrency: 'EUR',
    accounts: [{ uuid: 'cash', currencyCode: 'EUR' }],
    securities: [{ ...(security as Security), uuid: 's' }],
    transactions: [
      { type: Type.DEPOSIT, account: 'cash', currencyCode: 'EUR', amount: 1000n, date: timestampFromDate(new Date((DAY + 1) * 86_400_000)) },
    ],
  });
  return benchmarkSeries(performance(client, eur, start, end), client, eur, 's');
}

describe('benchmarkSeries', () => {
  it('starts the day before the first assets and ends on its last price', () => {
    const result = series({ prices: [price(DAY - 5, 100n), price(DAY + 3, 150n)] });
    expect(result).toEqual({ days: [DAY, DAY + 1, DAY + 2, DAY + 3], accumulated: [0, 0, 0, 0.5] });
  });

  it('starts on its first price when that is later, and reaches `latest`', () => {
    const result = series({ prices: [price(DAY + 2, 100n)], latest: { date: BigInt(DAY + 3), close: 110n } });
    expect(result.days).toEqual([DAY + 2, DAY + 3]);
    expect(result.accumulated[1]).toBeCloseTo(0.1, 12);
  });

  it('converts a security with a currency, and only that', () => {
    const prices = [price(DAY, 100n), price(DAY + 2, 100n)];
    expect(series({ currencyCode: 'USD', prices }).accumulated).toEqual([0, 0, 1]);
    expect(series({ prices }).accumulated).toEqual([0, 0, 0]);
  });

  it.each([
    ['no prices', {}],
    ['only `latest`', { latest: { date: BigInt(DAY), close: 100n } }],
    ['prices after the period', { prices: [price(DAY + 9, 100n)] }],
    ['prices ending before the first assets', { prices: [price(DAY - 9, 100n), price(DAY - 8, 100n)] }],
  ])('is a single point with %s', (_, security) => {
    expect(series(security)).toEqual({ days: [DAY + 1], accumulated: [0] });
  });

  describe('as the desktop computes it', () => {
    const fixture = json('multi.json');
    const converter = createConverter(json('multi-rates.json'), 'EUR');
    let multi: PClient;
    beforeAll(async () => {
      multi = (await openPortfolioFile(new Uint8Array(readFileSync('test/fixtures/multi.portfolio')), 'contraseña-ñ1')).client;
    });

    it.each([0, 1, 2])('over interval %i', (index) => {
      const interval = fixture.intervals[index];
      const perf = performance(multi, converter, interval.start, interval.end);

      for (const [uuid, expected] of Object.entries<{ days: number[]; accumulated: number[] }>(interval.benchmarks)) {
        const result = benchmarkSeries(perf, multi, converter, uuid);
        expect(result.days).toEqual(expected.days);
        result.accumulated.forEach((value, i) => expect(Math.abs(value - expected.accumulated[i]!)).toBeLessThan(1e-9));
      }
    });

    it('finds the visible benchmarks of the desktop chart', () => {
      const index = multi.securities.find((s) => s.name === 'Índice')!;
      expect(desktopBenchmarks(multi)).toEqual([index.uuid]);
    });
  });
});

describe('benchmarks with the rates of the file', () => {
  it.each([0, 1, 2])('over interval %i', async (index) => {
    const bytes = new Uint8Array(readFileSync('test/fixtures/fx.portfolio'));
    const { client } = await openPortfolioFile(bytes, 'contraseña-ñ1');
    const converter = createConverter(json('fx-rates.json'), 'EUR', client.securities);
    const interval = json('fx.json').intervals[index];
    const perf = performance(client, converter, interval.start, interval.end);
    const benchmarks = Object.entries<{ days: number[]; accumulated: number[] }>(interval.benchmarks);

    expect(benchmarks).toHaveLength(3);
    for (const [uuid, expected] of benchmarks) {
      const result = benchmarkSeries(perf, client, converter, uuid);
      expect(result.days).toEqual(expected.days);
      result.accumulated.forEach((value, i) => expect(Math.abs(value - expected.accumulated[i]!)).toBeLessThan(1e-9));
    }
  });
});

describe('desktopBenchmarks', () => {
  const client = (...sets: [string, string][]) =>
    create(PClientSchema, {
      securities: [{ uuid: 'x' }, { uuid: 'y' }, { uuid: 'z' }],
      settings: { configurationSets: sets.map(([key, data]) => ({ key, data })) },
    });
  const item = (id: string, visible?: boolean) => (visible === undefined ? id : `${id};#000;SOLID;false;2;${visible}`);

  it('reads the first performance chart that has benchmarks', () => {
    const result = desktopBenchmarks(
      client(
        ['Other', item('[b]Securityz')],
        ['PerformanceChartView-PICKER', item('Securityz')],
        ['PerformanceChartView-PICKER', [item('[b]Securityy', true), item('[b]Securitygone'), item('[b]Securityx')].join(',')],
        ['PerformanceChartView-PICKER', item('[b]Securityz')],
      ),
    );
    expect(result).toEqual(['y', 'x']);
  });

  it('skips hidden series', () => {
    const data = [item('[b]Securityx', false), item('[b]Securityy', true)].join(',');
    expect(desktopBenchmarks(client(['PerformanceChartView-PICKER', data]))).toEqual(['y']);
  });

  it('is empty without a configuration', () => {
    expect(desktopBenchmarks(create(PClientSchema, {}))).toEqual([]);
  });
});
