import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from './index';

const HOST = 'https://app.example.workers.dev';
const yahoo = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  yahoo.mockReset().mockImplementation(async (url) => new Response(`answer to ${url}`));
  vi.stubGlobal('fetch', yahoo);
});
afterEach(() => vi.unstubAllGlobals());

const ask = (body: unknown, { origin = HOST, path = '/quotes', method = 'POST' } = {}) =>
  worker.fetch(
    new Request(HOST + path, {
      method,
      headers: origin ? { Origin: origin } : {},
      body: method === 'POST' ? JSON.stringify(body) : undefined,
    }),
  );
const url = (symbol: string, range: string) =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=${range}&interval=1d`;

describe('the quotes proxy', () => {
  it('answers what Yahoo says of each symbol, in order', async () => {
    const response = await ask([['SAN.MC', '1mo'], ['^GSPC', '1y']]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      `answer to ${url('SAN.MC', '1mo')}`,
      `answer to ${url('%5EGSPC', '1y')}`,
    ]);
    // without it Yahoo answers 429
    expect(new Headers(yahoo.mock.calls[0]![1].headers).get('User-Agent')).toBe('Mozilla/5.0');
  });

  it('has nothing for the symbols that fail, and keeps the others', async () => {
    yahoo.mockImplementation(async (asked) => {
      if (asked.includes('DOWN')) throw new TypeError('network');
      return new Response('text', { status: asked.includes('GONE') ? 404 : 200 });
    });
    expect(await (await ask([['DOWN', '1mo'], ['GONE', '1mo'], ['SAP.DE', '1mo']])).json()).toEqual([null, null, 'text']);
  });

  it.each([
    ['another site', { origin: 'https://evil.example' }, 403],
    ['no site at all', { origin: '' }, 403],
    ['another path', { path: '/other' }, 404],
    ['another method', { method: 'GET' }, 405],
  ])('rejects a request from %s', async (_, options, status) => {
    expect((await ask([['SAN.MC', '1mo']], options)).status).toBe(status);
    expect(yahoo).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing', []],
    ['no list', { symbol: 'SAN.MC' }],
    ['a symbol that leaves the path', [['../../v7/other', '1mo']]],
    ['a symbol that is not text', [[1, '1mo']]],
    ['an unknown period', [['SAN.MC', '1mo&x=1']]],
    ['more than Cloudflare lets it ask for', Array(51).fill(['SAN.MC', '1mo'])],
  ])('rejects %s', async (_, body) => {
    expect((await ask(body)).status).toBe(400);
    expect(yahoo).not.toHaveBeenCalled();
  });

  it('rejects what is not JSON', async () => {
    const request = new Request(`${HOST}/quotes`, { method: 'POST', headers: { Origin: HOST }, body: '{' });
    expect((await worker.fetch(request)).status).toBe(400);
  });
});
