import type { EcbRates } from '../domain/rates';

const DATA_URL = 'https://data-api.ecb.europa.eu/service/data/EXR';
const DAY_MS = 86_400_000;
/** Enough to cover weekends and holidays, so that the start day has a previous rate. */
const DAYS_BEFORE = 10;
/** The service can leave a request unanswered for minutes. */
const TIMEOUT_MS = 30_000;

/**
 * Daily reference rates from `startDay` (epoch day) on, as published by the ECB; of a currency that has none since
 * then, because it was discontinued before, the last one. Those the ECB does not have are left out.
 */
export async function fetchEcbRates(currencies: string[], startDay: number): Promise<EcbRates> {
  if (currencies.length === 0) return {};

  const start = new Date((startDay - DAYS_BEFORE) * DAY_MS).toISOString().slice(0, 10);
  const rates = await series(currencies, `startPeriod=${start}`);
  const missing = currencies.filter((currency) => !rates[currency]);
  if (missing.length) Object.assign(rates, await series(missing, `endPeriod=${start}&lastNObservations=1`));
  for (const entries of Object.values(rates)) entries.sort((a, b) => a.day - b.day);
  return rates;
}

async function series(currencies: string[], period: string): Promise<EcbRates> {
  const csv = await download(`${DATA_URL}/D.${currencies.join('+')}.EUR.SP00.A?${period}&format=csvdata&detail=dataonly`);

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
  return rates;
}

/** Empty when the ECB has no data for any of the series, which it answers with a 404. */
async function download(url: string): Promise<string> {
  try {
    // the signal also covers reading the body
    const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 404) return '';
    if (response.ok) return await response.text();
  } catch {
    // reported below, like an error answer
  }
  throw new Error('No se han podido obtener los tipos de cambio del BCE');
}
