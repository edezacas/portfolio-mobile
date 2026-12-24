import { parseChart, type QuoteRequest, type Quotes } from '../domain/quotes';

/** What the proxy accepts at once. */
const MAX_SYMBOLS = 50;
const TIMEOUT_MS = 20_000;

/**
 * The quotes of each security, by uuid, through the proxy of `worker/`: a browser may not read Yahoo's answers.
 * Never fails: those that could not be obtained are missing.
 */
export async function fetchQuotes(requests: QuoteRequest[], today: number): Promise<Map<string, Quotes>> {
  const quotes = new Map<string, Quotes>();
  for (let start = 0; start < requests.length; start += MAX_SYMBOLS) {
    const batch = requests.slice(start, start + MAX_SYMBOLS);
    const answers = await ask(batch);
    batch.forEach(({ uuid, currency }, index) => {
      const own = parseChart(answers[index] ?? null, currency, today);
      if (own) quotes.set(uuid, own);
    });
  }
  return quotes;
}

async function ask(batch: QuoteRequest[]): Promise<(string | null)[]> {
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}quotes`, {
      method: 'POST',
      body: JSON.stringify(batch.map(({ symbol, range }) => [symbol, range])),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return response.ok ? await response.json() : [];
  } catch {
    return [];
  }
}
