// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { forgetRates, loadRates, storeRates } from './storedRates';

const PATH = '/a.portfolio';
const RATES = {
  asked: ['USD', 'TRL'],
  ecb: { USD: [{ day: 20241, rate: '1.1700' }, { day: 20244, rate: '1.18' }, { day: 20245, rate: '2' }] },
};

describe('stored rates', () => {
  it('keeps them per file until forgotten', () => {
    storeRates(PATH, RATES);

    expect(loadRates(PATH)).toEqual(RATES);
    expect(loadRates('/b.portfolio')).toBeUndefined();
    forgetRates(PATH);
    expect(loadRates(PATH)).toBeUndefined();
    expect(localStorage.length).toBe(0);
  });

  it('takes a few bytes per day', () => {
    const series = Array.from({ length: 1000 }, (_, index) => ({ day: 20000 + index, rate: '1.1700' }));

    storeRates(PATH, { asked: ['USD'], ecb: { USD: series } });

    expect(localStorage.getItem(`portfolio.rates:${PATH}`)!.length).toBeLessThan(10_000);
    expect(loadRates(PATH)!.ecb.USD).toEqual(series);
  });

  const withUsd = (usd: unknown) => JSON.stringify({ asked: ['USD'], ecb: { USD: usd } });

  it.each([
    'not json',
    'null',
    '[]',
    JSON.stringify({ asked: 'USD', ecb: {} }),
    JSON.stringify({ asked: [1], ecb: {} }),
    JSON.stringify({ asked: ['USD'], ecb: null }),
    // as stored before, with only the days since the first movement
    JSON.stringify({ asked: ['USD'], from: 20241, ecb: { USD: [{ day: 20241, rate: '1.17' }] } }),
    withUsd(1.17),
    withUsd(null),
    withUsd(''),
    withUsd('1.17'),
    withUsd('20241:1,17'),
    withUsd('x:1.17'),
    withUsd('20241:1.17 1:'),
    // its inverse would divide by zero
    withUsd('20241:0.00'),
  ])('reads nothing from %s', (stored) => {
    localStorage.setItem(`portfolio.rates:${PATH}`, stored);

    expect(loadRates(PATH)).toBeUndefined();
  });

  it('does without a storage that fails', () => {
    const fail = () => {
      throw new DOMException('denied');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(fail);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(fail);

    expect(() => storeRates(PATH, RATES)).not.toThrow();
    expect(loadRates(PATH)).toBeUndefined();
    vi.restoreAllMocks();
  });
});
