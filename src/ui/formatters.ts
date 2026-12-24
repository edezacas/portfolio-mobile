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

export const formatPrice = (price: bigint, currency: string) => money(currency, 4).format(decimal(price, 8));

export const formatShares = (value: bigint) => shares.format(decimal(value, 8));

export const formatDay = (epochDay: number) => date.format(epochDay * DAY_MS);

export const todayDay = (now = new Date()) => Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS;
