import { describe, expect, it } from 'vitest';
import { formatDay, formatMoney, formatPrice, formatShares, todayDay } from './formatters';

const plain = (text: string) => text.replace(/\s/g, ' ');

describe('formatters', () => {
  it('shows cents as es-ES money, grouping thousands from four digits on', () => {
    expect(plain(formatMoney(377388n, 'EUR'))).toBe('3.773,88 €');
    expect(plain(formatMoney(-5n, 'USD'))).toBe('-0,05 US$');
  });

  it('keeps every cent of an amount that a float cannot hold', () => {
    expect(plain(formatMoney(12345678901234567n, 'EUR'))).toBe('123.456.789.012.345,67 €');
  });

  it('shows prices with two to four decimals and their currency', () => {
    expect(plain(formatPrice(11066665977n, 'EUR'))).toBe('110,6667 €');
    expect(plain(formatPrice(1000000000n, 'GBX'))).toBe('10,00 GBX');
  });

  it('shows shares without trailing zeros', () => {
    expect(formatShares(1000000000n)).toBe('10');
    expect(formatShares(10012345678n)).toBe('100,12345678');
  });

  it('shows an epoch day as a date', () => {
    expect(formatDay(20459)).toBe('06/01/2026');
  });

  it('takes today from the local calendar', () => {
    const lateEvening = new Date(2026, 0, 6, 23, 59);
    const justAfterMidnight = new Date(2026, 0, 6, 0, 1);
    expect([todayDay(lateEvening), todayDay(justAfterMidnight)]).toEqual([20459, 20459]);
  });
});
