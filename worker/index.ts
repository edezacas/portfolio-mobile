// The only part of the app that does not run in the browser: Yahoo does not let a page read its answers, so this asks
// for them. It gets symbols and periods, and keeps nothing. Everything else is served as static files without it.

const CHART_URL = 'https://query1.finance.yahoo.com/v8/finance/chart';
const RANGES = ['1mo', '3mo', '6mo', '1y', '2y', '5y', '10y', '20y', '30y'];
/** The requests that Cloudflare's free plan lets each one make. */
const MAX_SYMBOLS = 50;
const TIMEOUT_MS = 10_000;

export default {
  /** Takes a list of [symbol, range] and gives the text of each answer, in the same order; null for a failed one. */
  async fetch(request: Request): Promise<Response> {
    const { origin, pathname } = new URL(request.url);
    if (pathname !== '/quotes') return new Response('Not found', { status: 404 });
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    // browsers always send it with a POST, so no other site can use this one
    if (request.headers.get('Origin') !== origin) return new Response('Forbidden', { status: 403 });

    const asked: unknown = await request.json().catch(() => undefined);
    if (!isValid(asked)) return new Response('Bad request', { status: 400 });
    return Response.json(await Promise.all(asked.map(chart)), { headers: { 'Cache-Control': 'no-store' } });
  },
};

function isValid(asked: unknown): asked is [string, string][] {
  return (
    Array.isArray(asked) &&
    asked.length > 0 &&
    asked.length <= MAX_SYMBOLS &&
    asked.every(
      (entry) =>
        Array.isArray(entry) &&
        typeof entry[0] === 'string' &&
        /^[A-Z0-9^][A-Z0-9.=&^-]{0,29}$/i.test(entry[0]) &&
        RANGES.includes(entry[1]),
    )
  );
}

async function chart([symbol, range]: [string, string]): Promise<string | null> {
  try {
    const response = await fetch(`${CHART_URL}/${encodeURIComponent(symbol)}?range=${range}&interval=1d`, {
      // the desktop does the same: without it Yahoo answers that there are too many requests
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // Cloudflare's own: opening the app several times in a row asks Yahoo only once
      cf: { cacheTtlByStatus: { '200-299': 300 } },
    } as RequestInit);
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}
