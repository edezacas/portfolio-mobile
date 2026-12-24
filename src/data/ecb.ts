import { UnsupportedCurrencyError, type EcbRates } from '../domain/rates';

const DATA_URL = 'https://data-api.ecb.europa.eu/service/data/EXR';
const DAY_MS = 86_400_000;
/** Enough to cover weekends and holidays, so that the start day has a previous rate. */
const DAYS_BEFORE = 10;

/**
 * Daily reference rates from `startDay` (epoch day) on, as published by the ECB. Fails without those of `needed`;
 * an `optional` currency that the ECB does not have is left out.
 */
export async function fetchEcbRates(needed: string[], startDay: number, optional: string[] = []): Promise<EcbRates> {
  const currencies = [...needed, ...optional];
  if (currencies.length === 0) return {};

  const start = new Date((startDay - DAYS_BEFORE) * DAY_MS).toISOString().slice(0, 10);
  const csv = await download(
    `${DATA_URL}/D.${currencies.join('+')}.EUR.SP00.A?startPeriod=${start}&format=csvdata&detail=dataonly`,
  );

  const [header = [], ...rows] = csv
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split(','));
  const [currencyColumn, dayColumn, valueColumn] = ['CURRENCY', 'TIME_PERIOD', 'OBS_VALUE'].map((name) =>
    header.indexOf(name),
  );

  const rates: EcbRates = {};
  for (const row of rows) {
    const rate = row[valueColumn!];
    if (!rate || rate === 'NaN') continue;
    (rates[row[currencyColumn!]!] ??= []).push({ day: Date.parse(row[dayColumn!]!) / DAY_MS, rate });
  }
  for (const currency of needed) {
    if (!rates[currency]) throw new UnsupportedCurrencyError(currency);
  }
  for (const series of Object.values(rates)) series.sort((a, b) => a.day - b.day);
  return rates;
}

/** Empty when the ECB has no data for any of the series, which it answers with a 404. */
async function download(url: string): Promise<string> {
  try {
    const response = await fetch(url);
    if (response.status === 404) return '';
    if (response.ok) return await response.text();
  } catch {
    // reported below, like an error answer
  }
  throw new Error('No se han podido obtener los tipos de cambio del BCE');
}
