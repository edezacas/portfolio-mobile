import { readFileSync } from 'node:fs';
import { create, toBinary } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { zipSync } from 'fflate';
import { vi } from 'vitest';
import { PClientSchema, PTransaction_Type as Type, type PClient } from '../format/client_pb';

export const PASSWORD = 'contraseña-ñ1';

export const fixture = (name: string) => new Uint8Array(readFileSync(`test/fixtures/${name}`));

export interface Call {
  url: string;
  /** the Dropbox path or cursor the request is about */
  path: string;
  body: string;
  /** what an upload sends */
  bytes?: Uint8Array;
  /** what gives the request up */
  signal?: AbortSignal;
}

/** An answer that never comes: only giving the request up ends it. */
export const hang = ({ signal }: { signal?: AbortSignal | null }) =>
  new Promise<never>((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));

/** Lets Vitest's fake timers drive `AbortSignal.timeout`, which has a clock of its own. */
export function fakeAbortTimeout() {
  return vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms);
    return controller.signal;
  });
}

/** Leaves the app as after connecting to Dropbox and choosing these files. */
export function storeConnection(...paths: string[]) {
  localStorage.setItem('dropbox.refreshToken', 'refresh-1');
  localStorage.setItem(
    'portfolio.files',
    JSON.stringify(paths.map((path) => ({ path, name: path.split('/').at(-1) }))),
  );
}

/**
 * Plays Dropbox and the ECB behind `fetch`. `files` may be changed at any time.
 * `intercept` answers a request instead, or delays it by resolving to undefined later.
 */
export function fakeDropbox(files: Record<string, Uint8Array>) {
  const rates = JSON.parse(readFileSync('test/fixtures/multi-rates.json', 'utf8')) as Record<
    string,
    { day: number; rate: string }[]
  >;
  const fake = {
    files,
    calls: [] as Call[],
    intercept: undefined as ((call: Call) => Response | undefined | Promise<Response | undefined>) | undefined,
    downloads: (path: string) => fake.calls.filter((call) => call.url.endsWith('/download') && call.path === path),
    uploads: () => fake.calls.filter((call) => call.url.endsWith('/upload')),
  };

  // every content put into `files` is a new revision, also when a test does it
  const revisions = new WeakMap<Uint8Array, string>();
  let lastRevision = 0;
  const rev = (bytes: Uint8Array) => {
    if (!revisions.has(bytes)) revisions.set(bytes, String(++lastRevision));
    return revisions.get(bytes)!;
  };

  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const header = (init.headers as Record<string, string> | undefined)?.['Dropbox-API-Arg'];
    const sent = init.body instanceof Uint8Array ? init.body : undefined;
    const body = sent ? '' : String(init.body ?? '');
    const path: string = header ? JSON.parse(header).path : body.startsWith('{') ? JSON.parse(body).path : '';
    const call = { url, path, body, bytes: sent, signal: init.signal ?? undefined };
    fake.calls.push(call);
    // what Dropbox held when the request arrived, however late the answer
    const bytes = files[path];
    const own = await fake.intercept?.(call);
    if (own) return own;

    if (url.endsWith('/oauth2/token')) return Response.json({ access_token: 'access-1', refresh_token: 'refresh-1' });
    if (url.endsWith('/token/revoke')) return new Response('null');
    if (url.endsWith('/list_folder')) return Response.json({ entries: list(path), has_more: false });
    if (url.endsWith('/files/download')) {
      if (!bytes) return Response.json({ error_summary: 'path/not_found/.' }, { status: 409 });
      const result = JSON.stringify({ rev: rev(bytes) });
      return new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { 'Dropbox-API-Result': result } });
    }
    if (url.endsWith('/files/upload')) {
      const current = files[path];
      if (!current || rev(current) !== JSON.parse(header!).mode.update) {
        return Response.json({ error_summary: 'path/conflict/file/.' }, { status: 409 });
      }
      files[path] = sent!;
      return Response.json({ rev: rev(sent!) });
    }
    if (url.startsWith('https://data-api.ecb.europa.eu/')) {
      const currencies = /\/D\.(.+)\.EUR\./.exec(url)![1]!.split('+');
      // like the real one: the whole history, unless a period is asked for
      const period = new URL(url).searchParams;
      const start = period.get('startPeriod');
      const end = period.get('endPeriod');
      const lastN = Number(period.get('lastNObservations'));
      const rows = currencies.flatMap((currency) =>
        (rates[currency] ?? [])
          .map(({ day, rate }) => ({ date: new Date(day * 86_400_000).toISOString().slice(0, 10), rate }))
          .filter(({ date }) => (!start || date >= start) && (!end || date <= end))
          .slice(-lastN)
          .map(({ date, rate }) => `${currency},${date},${rate}`),
      );
      // like the real one: an unknown currency is left out, and with none known there is nothing to answer
      if (rows.length === 0) return new Response('No results found.', { status: 404 });
      return new Response(['CURRENCY,TIME_PERIOD,OBS_VALUE', ...rows].join('\n'));
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  /** The direct children of a folder, the root being "". */
  function list(folder: string) {
    const entries = new Map<string, { '.tag': string; name: string; path_display: string }>();
    for (const path of Object.keys(files)) {
      if (!path.startsWith(`${folder}/`)) continue;
      const [name, ...rest] = path.slice(folder.length + 1).split('/') as [string, ...string[]];
      entries.set(name, { '.tag': rest.length ? 'folder' : 'file', name, path_display: `${folder}/${name}` });
    }
    return [...entries.values()];
  }

  return fake;
}

const epochDay = (date: string) => BigInt(Date.parse(date) / 86_400_000);

/**
 * Two held securities, a sold one and unheld ones, each with prices up to another date.
 * Meant to be valued on 2025-12-24.
 */
export function datedPortfolio({ held = true } = {}): Promise<Uint8Array> {
  const security = (name: string, dates: string[], latest?: string) => ({
    uuid: name,
    name,
    currencyCode: 'EUR',
    prices: dates.map((date) => ({ date: epochDay(date), close: 100_000_000n })),
    latest: latest ? { date: epochDay(latest), close: 100_000_000n } : undefined,
  });
  const movement = (type: Type, security: string, date: string) => ({
    type,
    portfolio: 'depot',
    account: 'cash',
    security,
    currencyCode: 'EUR',
    amount: 100n,
    shares: 100_000_000n,
    date: timestampFromDate(new Date(`${date}T00:00Z`)),
  });
  const client = create(PClientSchema, {
    baseCurrency: 'EUR',
    accounts: [{ uuid: 'cash', name: 'Caja', currencyCode: 'EUR' }],
    portfolios: [{ uuid: 'depot', name: 'Depósito', referenceAccount: 'cash' }],
    securities: [
      security('Fondo', ['2025-06-02', '2025-12-10']),
      security('Otro fondo', ['2025-06-02', '2025-12-05']),
      security('Vendido', ['2025-06-02', '2025-12-20']),
      security('Referencia', ['2025-06-02', '2025-11-02']),
      security('Con último', ['2025-06-02', '2025-12-01'], '2025-12-22'),
      security('Último viejo', ['2025-06-02', '2025-12-12'], '2025-12-02'),
      security('Con futuro', ['2025-06-02', '2025-12-15', '2026-01-05']),
    ],
    transactions: [
      { type: Type.DEPOSIT, account: 'cash', currencyCode: 'EUR', amount: 1000n, date: timestampFromDate(new Date('2025-06-02T00:00Z')) },
      movement(Type.PURCHASE, 'Vendido', '2025-06-02'),
      movement(Type.SALE, 'Vendido', '2025-12-22'),
      ...(held ? [movement(Type.PURCHASE, 'Fondo', '2025-06-02'), movement(Type.PURCHASE, 'Otro fondo', '2025-06-02')] : []),
    ],
  });
  return encryptPortfolio(client, PASSWORD);
}

/** A file as the desktop writes it, for the cases no fixture has. */
export async function encryptPortfolio(client: PClient, password: string, version = 70): Promise<Uint8Array> {
  const text = (value: string) => new TextEncoder().encode(value);
  const salt = new Uint8Array(
    new Int8Array([112, 67, 103, 107, -92, -125, -112, -95, -97, -114, 117, -56, -53, -69, -25, -28]).buffer,
  );
  const material = await crypto.subtle.importKey('raw', text(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-1', salt, iterations: 65536 },
    material,
    { name: 'AES-CBC', length: 256 },
    false,
    ['encrypt'],
  );
  const zip = zipSync({ data: new Uint8Array([...text('PPPBV1'), ...toBinary(PClientSchema, client)]) });
  const plain = new Uint8Array([0, 0, 0, 2, 0, 0, 0, version, ...zip]);
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, plain);
  return new Uint8Array([...text('PORTFOLIO'), 1, ...iv, ...new Uint8Array(cipher)]);
}
