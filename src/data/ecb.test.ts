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

  it('asks nothing when no currency is needed', async () => {
    expect(await fetchEcbRates([], START)).toEqual({});
    expect(urls).toEqual([]);
  });

  it.each([
    ['is absent', csv(HEADER, row('USD', '2026-01-05', '1.17'))],
    ['only has empty values', csv(HEADER, row('USD', '2026-01-05', '1.17'), row('TWD', '2026-01-05', ''))],
  ])('names the currency that %s', async (_, response) => {
    answer = response;

    await expect(fetchEcbRates(['USD', 'TWD'], START)).rejects.toThrow('No hay tipo de cambio para TWD');
  });

  it('names the currencies when the ECB has nothing for any of them', async () => {
    answer = () => new Response('No results found.', { status: 404 });

    await expect(fetchEcbRates(['TWD'], START)).rejects.toThrow('No hay tipo de cambio para TWD');
  });

  it('asks for the optional currencies too and does without those it does not get', async () => {
    answer = csv(HEADER, row('USD', '2026-01-05', '1.17'), row('GBP', '2026-01-05', '0.87'));

    expect(Object.keys(await fetchEcbRates(['USD'], START, ['TWD', 'GBP']))).toEqual(['USD', 'GBP']);
    expect(urls[0]).toContain('/D.USD+TWD+GBP.EUR.');
  });

  it('gives nothing when the ECB knows none of the optional ones', async () => {
    answer = () => new Response('No results found.', { status: 404 });

    expect(await fetchEcbRates([], START, ['TWD'])).toEqual({});
    expect(urls).toHaveLength(1);
  });

  it.each([
    ['there is no network', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the ECB fails', () => new Response('oops', { status: 500 })],
  ])('fails readably when %s', async (_, response) => {
    answer = response;

    await expect(fetchEcbRates(['USD'], START)).rejects.toThrow('No se han podido obtener los tipos de cambio del BCE');
  });
});
