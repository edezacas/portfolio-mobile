import type { EcbRates } from '../domain/rates';

const DATA_URL = 'https://data-api.ecb.europa.eu/service/data/EXR';
const DAY_MS = 86_400_000;
/** The service can leave a request unanswered for minutes, and when slow takes long to send a whole history. */
const TIMEOUT_MS = 60_000;

/**
 * The API starts earlier than the data of the desktop for these currencies, which takes its own first rate for every
 * earlier day.
 */
const FIRST_DAYS: Record<string, string> = {
  BRL: '2008-01-02',
  CNY: '2005-04-01',
  HRK: '2005-04-01',
  IDR: '2005-04-01',
  ILS: '2011-01-03',
  INR: '2009-01-02',
  MXN: '2008-01-02',
  MYR: '2005-04-01',
  PHP: '2005-04-01',
  RON: '2005-07-01',
  RUB: '2005-04-01',
  THB: '2005-04-01',
  TRY: '2005-01-03',
};

/** All the daily reference rates that the desktop has of `currencies`. Those the ECB does not have are left out. */
export async function fetchEcbRates(currencies: string[]): Promise<EcbRates> {
  if (currencies.length === 0) return {};

  const csv = await download(`${DATA_URL}/D.${currencies.join('+')}.EUR.SP00.A?format=csvdata&detail=dataonly`);
  const [header = [], ...rows] = csv
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split(','));
  const [currencyColumn, dayColumn, valueColumn] = ['CURRENCY', 'TIME_PERIOD', 'OBS_VALUE'].map((name) =>
    header.indexOf(name),
  );

  const rates: EcbRates = {};
  for (const row of rows) {
    const currency = row[currencyColumn!]!;
    const date = row[dayColumn!]!;
    const rate = row[valueColumn!];
    if (!rate || rate === 'NaN' || date < (FIRST_DAYS[currency] ?? '')) continue;
    (rates[currency] ??= []).push({ day: Date.parse(date) / DAY_MS, rate });
  }
  for (const entries of Object.values(rates)) entries.sort((a, b) => a.day - b.day);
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
