import { readFileSync } from 'node:fs';
import { toBinary } from '@bufbuild/protobuf';
import { zipSync } from 'fflate';
import { vi } from 'vitest';
import { PClientSchema, type PClient } from '../format/client_pb';

export const PASSWORD = 'contraseña-ñ1';

export const fixture = (name: string) => new Uint8Array(readFileSync(`test/fixtures/${name}`));

export interface Call {
  url: string;
  /** the Dropbox path or cursor the request is about */
  path: string;
  body: string;
  /** what an upload sends */
  bytes?: Uint8Array;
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
    const call = { url, path, body, bytes: sent };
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
      const rows = currencies.flatMap((currency) =>
        (rates[currency] ?? [])
          .map(({ day, rate }) => `${currency},${new Date(day * 86_400_000).toISOString().slice(0, 10)},${rate}`),
      );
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
