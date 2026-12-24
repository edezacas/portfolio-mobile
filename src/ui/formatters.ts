import type { Rate } from '../domain/rates';

const LOCALE = 'es-ES';
const DAY_MS = 86_400_000;

// es-ES leaves four digits ungrouped, the desktop app does not
const money = (currency: string, maximumFractionDigits: number) =>
  new Intl.NumberFormat(LOCALE, {
    style: 'currency',
    currency,
    useGrouping: 'always',
    minimumFractionDigits: 2,
    maximumFractionDigits,
  });

const shares = new Intl.NumberFormat(LOCALE, { useGrouping: 'always', maximumFractionDigits: 8 });
const date = new Intl.DateTimeFormat(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });

// amounts go to Intl as decimal strings, which keeps every digit
const decimal = (value: bigint, scale: number) => `${value}E-${scale}` as Intl.StringNumericLiteral;

export const formatMoney = (cents: bigint, currency: string) => money(currency, 2).format(decimal(cents, 2));

export const currencySymbol = (currency: string) =>
  money(currency, 2)
    .formatToParts(0)
    .find(({ type }) => type === 'currency')!.value;

export const formatPrice = (price: bigint, currency: string) => money(currency, 4).format(decimal(price, 8));

export const formatShares = (value: bigint) => shares.format(decimal(value, 8));

/** `value` is a fraction, 0.1 = 10 %. */
export const formatPercent = (value: number, decimals = 2) =>
  new Intl.NumberFormat(LOCALE, {
    style: 'percent',
    useGrouping: 'always',
    signDisplay: 'exceptZero',
    minimumFractionDigits: decimals,
    maximumFractionDigits: 2,
  }).format(value);

/** A share of the total, as a fraction. */
export const formatWeight = (value: number) =>
  new Intl.NumberFormat(LOCALE, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);

/** A gain or a loss, with its sign. */
export const formatSignedMoney = (cents: bigint, currency: string, decimals = 2) =>
  new Intl.NumberFormat(LOCALE, {
    style: 'currency',
    currency,
    useGrouping: 'always',
    signDisplay: 'exceptZero',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(decimal(cents, 2));

export const formatDay = (epochDay: number) => date.format(epochDay * DAY_MS);

/** A number as the decimal fields take it: comma, no grouping and no trailing zeros. */
export function formatInput({ unscaled, scale }: Rate) {
  const digits = unscaled.toString().padStart(scale + 1, '0');
  const integer = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, '');
  return fraction ? `${integer},${fraction}` : integer;
}

export const todayDay = (now = new Date()) => Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS;
