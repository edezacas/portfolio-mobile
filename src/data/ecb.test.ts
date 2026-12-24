import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeAbortTimeout, hang } from '../testing/fakeDropbox';
import { fetchEcbRates } from './ecb';

let urls: string[];
let answer: (signal?: AbortSignal | null) => Response | Promise<Response>;

beforeEach(() => {
  urls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    urls.push(url);
    return answer(init.signal);
  });
});
afterEach(() => void vi.unstubAllGlobals());

const csv = (...lines: string[]) => () => new Response(`${lines.join('\r\n')}\r\n`);
const HEADER = 'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE';
const row = (currency: string, date: string, value: string) =>
  `EXR.D.${currency}.EUR.SP00.A,D,${currency},EUR,SP00,A,${date},${value}`;

describe('fetchEcbRates', () => {
  it('asks for the whole history in one request and keeps the values as text, by day', async () => {
    answer = csv(
      HEADER,
      row('GBP', '2026-01-02', '0.87000'),
      row('USD', '2026-01-05', '1.1700'),
      row('USD', '2025-12-31', '1.1750'),
      row('USD', '2026-01-01', ''),
      row('GBP', '2026-01-05', 'NaN'),
    );

    expect(await fetchEcbRates(['USD', 'GBP'])).toEqual({
      USD: [
        { day: 20453, rate: '1.1750' },
        { day: 20458, rate: '1.1700' },
      ],
      GBP: [{ day: 20455, rate: '0.87000' }],
    });
    expect(urls).toEqual([
      'https://data-api.ecb.europa.eu/service/data/EXR/D.USD+GBP.EUR.SP00.A?format=csvdata&detail=dataonly',
    ]);
  });

  it('finds the columns by their names', async () => {
    answer = csv('OBS_VALUE,TIME_PERIOD,CURRENCY', '1.1700,2026-01-05,USD');

    expect(await fetchEcbRates(['USD'])).toEqual({ USD: [{ day: 20458, rate: '1.1700' }] });
  });

  it('asks nothing when no currency is wanted', async () => {
    expect(await fetchEcbRates([])).toEqual({});
    expect(urls).toEqual([]);
  });

  // the first day the desktop has for them; the service has older ones
  it.each([
    ['BRL', '2008-01-01', '2008-01-02'],
    ['CNY', '2005-03-31', '2005-04-01'],
    ['HRK', '2005-03-31', '2005-04-01'],
    ['IDR', '2005-03-31', '2005-04-01'],
    ['ILS', '2011-01-02', '2011-01-03'],
    ['INR', '2009-01-01', '2009-01-02'],
    ['MXN', '2008-01-01', '2008-01-02'],
    ['MYR', '2005-03-31', '2005-04-01'],
    ['PHP', '2005-03-31', '2005-04-01'],
    ['RON', '2005-06-30', '2005-07-01'],
    ['RUB', '2005-03-31', '2005-04-01'],
    ['THB', '2005-03-31', '2005-04-01'],
    ['TRY', '2005-01-02', '2005-01-03'],
  ])('discards the rates of %s up to %s', async (currency, before, first) => {
    answer = csv(HEADER, row(currency, '1999-01-04', '1'), row(currency, before, '2'), row(currency, first, '3'));

    expect(await fetchEcbRates([currency])).toEqual({ [currency]: [{ day: Date.parse(first) / 86_400_000, rate: '3' }] });
  });

  it('keeps all of the other currencies, discontinued ones included', async () => {
    answer = csv(HEADER, row('USD', '1999-01-04', '1.1789'), row('LTL', '2014-12-31', '3.4528'));

    expect(await fetchEcbRates(['USD', 'LTL'])).toEqual({
      USD: [{ day: 10595, rate: '1.1789' }],
      LTL: [{ day: 16435, rate: '3.4528' }],
    });
    expect(urls).toHaveLength(1);
  });

  it('leaves out what the ECB does not have at all', async () => {
    answer = () => new Response('No results found.', { status: 404 });

    expect(await fetchEcbRates(['TRL'])).toEqual({});
    expect(urls).toHaveLength(1);
  });

  it.each([
    ['there is no network', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the ECB fails', () => new Response('oops', { status: 500 })],
  ])('fails readably when %s', async (_, response) => {
    answer = response;

    await expect(fetchEcbRates(['USD'])).rejects.toThrow('No se han podido obtener los tipos de cambio del BCE');
  });

  it.each([
    ['answers', (signal?: AbortSignal | null) => hang({ signal })],
    [
      'finishes its answer',
      (signal?: AbortSignal | null) =>
        new Response(
          new ReadableStream({
            start: (body) => signal?.addEventListener('abort', () => body.error(signal.reason)),
          }),
        ),
    ],
  ])('gives up after 60 s when the ECB never %s', async (_, response) => {
    vi.useFakeTimers();
    const timeout = fakeAbortTimeout();
    answer = response;
    let failure: Error | undefined;
    const request = fetchEcbRates(['USD']).catch((error: Error) => void (failure = error));

    await vi.advanceTimersByTimeAsync(59_999);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await request;

    expect(failure?.message).toBe('No se han podido obtener los tipos de cambio del BCE');
    timeout.mockRestore();
    vi.useRealTimers();
  });
});
