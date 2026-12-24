// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { forgetRates, loadRates, storeRates } from './storedRates';

const PATH = '/a.portfolio';
const RATES = { asked: ['USD', 'TRL'], from: 20241, ecb: { USD: [{ day: 20241, rate: '1.1700' }] } };

describe('stored rates', () => {
  it('keeps them per file until forgotten', () => {
    storeRates(PATH, RATES);

    expect(loadRates(PATH)).toEqual(RATES);
    expect(loadRates('/b.portfolio')).toBeUndefined();
    forgetRates(PATH);
    expect(loadRates(PATH)).toBeUndefined();
    expect(localStorage.length).toBe(0);
  });

  const withUsd = (usd: unknown) => JSON.stringify({ ...RATES, ecb: { USD: usd } });

  it.each([
    'not json',
    'null',
    '[]',
    JSON.stringify({ ...RATES, asked: 'USD' }),
    JSON.stringify({ ...RATES, asked: [1] }),
    JSON.stringify({ ...RATES, from: '20241' }),
    JSON.stringify({ ...RATES, ecb: null }),
    withUsd('1.17'),
    withUsd([null]),
    withUsd([{ day: '20241', rate: '1.17' }]),
    withUsd([{ day: 20241, rate: 1.17 }]),
    withUsd([{ day: 20241, rate: '1,17' }]),
    // its inverse would divide by zero
    withUsd([{ day: 20241, rate: '0.00' }]),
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
