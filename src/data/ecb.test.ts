import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchEcbRates } from './ecb';

let urls: string[];
let answer: () => Response | Promise<Response>;

beforeEach(() => {
  urls = [];
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url);
    return answer();
  });
});
afterEach(() => void vi.unstubAllGlobals());

// 2026-01-05
const START = 20458;
const csv = (...lines: string[]) => () => new Response(`${lines.join('\r\n')}\r\n`);
const HEADER = 'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE';
const row = (currency: string, date: string, value: string) =>
  `EXR.D.${currency}.EUR.SP00.A,D,${currency},EUR,SP00,A,${date},${value}`;

describe('fetchEcbRates', () => {
  it('asks from ten days before the start and keeps the values as text, by day', async () => {
    answer = csv(
      HEADER,
      row('GBP', '2026-01-02', '0.87000'),
      row('USD', '2026-01-05', '1.1700'),
      row('USD', '2025-12-31', '1.1750'),
      row('USD', '2026-01-01', ''),
      row('GBP', '2026-01-05', 'NaN'),
    );

    expect(await fetchEcbRates(['USD', 'GBP'], START)).toEqual({
      USD: [
        { day: 20453, rate: '1.1750' },
        { day: 20458, rate: '1.1700' },
      ],
      GBP: [{ day: 20455, rate: '0.87000' }],
    });
    expect(urls).toEqual([
      'https://data-api.ecb.europa.eu/service/data/EXR/D.USD+GBP.EUR.SP00.A?startPeriod=2025-12-26&format=csvdata&detail=dataonly',
    ]);
  });

  it('finds the columns by their names', async () => {
    answer = csv('OBS_VALUE,TIME_PERIOD,CURRENCY', '1.1700,2026-01-05,USD');

    expect(await fetchEcbRates(['USD'], START)).toEqual({ USD: [{ day: 20458, rate: '1.1700' }] });
  });

  it('asks nothing when no currency is wanted', async () => {
    expect(await fetchEcbRates([], START)).toEqual({});
    expect(urls).toEqual([]);
  });

  it('asks the last rate of the currencies that have none from the start on', async () => {
    const answers = [
      csv(HEADER, row('USD', '2026-01-05', '1.17')),
      csv(HEADER, row('HRK', '2022-12-30', '7.5365'), row('RUB', '2022-03-01', '117.201')),
    ];
    answer = () => answers[urls.length - 1]!();

    expect(await fetchEcbRates(['USD', 'HRK', 'RUB'], START)).toEqual({
      USD: [{ day: 20458, rate: '1.17' }],
      HRK: [{ day: 19356, rate: '7.5365' }],
      RUB: [{ day: 19052, rate: '117.201' }],
    });
    expect(urls[1]).toBe(
      'https://data-api.ecb.europa.eu/service/data/EXR/D.HRK+RUB.EUR.SP00.A?endPeriod=2025-12-26&lastNObservations=1&format=csvdata&detail=dataonly',
    );
  });

  it('leaves out what the ECB does not have at all', async () => {
    answer = () => new Response('No results found.', { status: 404 });

    expect(await fetchEcbRates(['TRL'], START)).toEqual({});
    expect(urls).toHaveLength(2);
  });

  it('fails when the older rates cannot be obtained', async () => {
    const answers = [csv(HEADER, row('USD', '2026-01-05', '1.17')), () => new Response('oops', { status: 500 })];
    answer = () => answers[urls.length - 1]!();

    await expect(fetchEcbRates(['USD', 'HRK'], START)).rejects.toThrow('No se han podido obtener los tipos de cambio del BCE');
  });

  it.each([
    ['there is no network', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the ECB fails', () => new Response('oops', { status: 500 })],
  ])('fails readably when %s', async (_, response) => {
    answer = response;

    await expect(fetchEcbRates(['USD'], START)).rejects.toThrow('No se han podido obtener los tipos de cambio del BCE');
  });
});
