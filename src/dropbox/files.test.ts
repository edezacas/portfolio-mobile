import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuth } from './auth';
import { ConflictError, createDropbox, DropboxError } from './files';

interface Sent {
  url: string;
  headers: Headers;
  body: unknown;
}

let requests: Sent[];
let answers: (() => Response | Promise<Response>)[];
let refreshes: number;

const offline = () => Promise.reject(new TypeError('Failed to fetch'));
const json = (body: unknown) => () => Response.json(body);
const failure = (status: number, summary: string, headers?: HeadersInit) => () =>
  Response.json({ error_summary: summary }, { status, headers });
const file = (bytes: number[], rev: string) => () =>
  new Response(new Uint8Array(bytes), { headers: { 'Dropbox-API-Result': JSON.stringify({ rev }) } });

beforeEach(() => {
  requests = [];
  answers = [];
  refreshes = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/oauth2/token')) {
      return Response.json({ access_token: `access-${++refreshes}`, refresh_token: 'refresh-1' });
    }
    requests.push({ url, headers: new Headers(init.headers), body: init.body });
    return answers.shift()!();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function connected() {
  const items = new Map<string, string>();
  const auth = createAuth({
    appKey: 'key-1',
    redirectUri: 'https://app.example/',
    storage: {
      getItem: (key) => items.get(key) ?? null,
      setItem: (key, value) => void items.set(key, value),
      removeItem: (key) => void items.delete(key),
    },
  });
  const state = new URL(await auth.connect()).searchParams.get('state');
  await auth.completeConnection(`https://app.example/?code=c&state=${state}`);
  return createDropbox(auth);
}

const entry = (tag: string, name: string) => ({ '.tag': tag, name, path_display: `/Inversión/${name}` });

describe('listing', () => {
  it('follows the pages and returns folders and then portfolio files, by name', async () => {
    const dropbox = await connected();
    answers = [
      json({
        entries: [entry('file', 'zeta.portfolio'), entry('file', 'notes.txt'), entry('folder', 'viejos')],
        cursor: 'c1',
        has_more: true,
      }),
      json({ entries: [entry('file', 'Álamo.PORTFOLIO'), entry('deleted', 'gone.portfolio')], cursor: 'c2', has_more: true }),
      json({
        entries: [entry('folder', 'Archivo.portfolio'), entry('file', 'x.portfolio.bak'), entry('file', 'ibkr.portfolio')],
        cursor: 'c3',
        has_more: false,
      }),
    ];

    const found = await dropbox.listFolder('');

    expect(found).toEqual(
      [
        ['folder', 'Archivo.portfolio'],
        ['folder', 'viejos'],
        ['file', 'Álamo.PORTFOLIO'],
        ['file', 'ibkr.portfolio'],
        ['file', 'zeta.portfolio'],
      ].map(([kind, name]) => ({ kind, name, path: `/Inversión/${name}` })),
    );
    const url = 'https://api.dropboxapi.com/2/files/list_folder';
    expect(requests.map((request) => [request.url, JSON.parse(request.body as string)])).toEqual([
      [url, { path: '' }],
      [`${url}/continue`, { cursor: 'c1' }],
      [`${url}/continue`, { cursor: 'c2' }],
    ]);
    expect(requests[0]!.headers.get('Authorization')).toBe('Bearer access-1');
    expect(requests[0]!.headers.get('Content-Type')).toBe('application/json');
  });
});

describe('content', () => {
  const path = '/INVERSIÓN/fondos \u007f~ 📈.portfolio';
  const escaped = '/INVERSI\\u00d3N/fondos \\u007f~ \\ud83d\\udcc8.portfolio';

  it('downloads the bytes and their revision, with an ASCII header', async () => {
    const dropbox = await connected();
    answers = [file([1, 2, 3], 'rev-7')];

    expect(await dropbox.download(path)).toEqual({ bytes: new Uint8Array([1, 2, 3]), rev: 'rev-7' });

    const [{ url, headers, body }] = requests;
    expect(url).toBe('https://content.dropboxapi.com/2/files/download');
    expect(headers.get('Dropbox-API-Arg')).toBe(`{"path":"${escaped}"}`);
    expect(headers.get('Authorization')).toBe('Bearer access-1');
    expect(body).toBeUndefined();
  });

  it('uploads only over the revision it was given', async () => {
    const dropbox = await connected();
    answers = [json({ rev: 'rev-8' })];
    const bytes = new Uint8Array([4, 5]);

    expect(await dropbox.upload(path, 'rev-7', bytes)).toEqual({ rev: 'rev-8' });

    const [{ url, headers, body }] = requests;
    expect(url).toBe('https://content.dropboxapi.com/2/files/upload');
    expect(headers.get('Content-Type')).toBe('application/octet-stream');
    const arg = headers.get('Dropbox-API-Arg')!;
    expect(arg).toContain(escaped);
    expect(JSON.parse(arg)).toEqual({
      path,
      mode: { '.tag': 'update', update: 'rev-7' },
      autorename: false,
      mute: false,
      strict_conflict: true,
    });
    expect(body).toEqual(bytes);
  });
});

describe('failures', () => {
  const upload = (dropbox: ReturnType<typeof createDropbox>) => dropbox.upload('/a.portfolio', 'r', new Uint8Array([1]));
  const ok = json({ rev: 'next' });

  it('tells a conflicting upload apart', async () => {
    const dropbox = await connected();
    answers = [failure(409, 'path/conflict/file/..')];

    await expect(upload(dropbox)).rejects.toThrow(ConflictError);
  });

  it.each([
    ['a missing path', failure(409, 'path/not_found/..'), 'not-found'],
    ['another rejection', failure(409, 'path/insufficient_space/..'), 'other'],
    ['a server error', () => new Response('oops', { status: 500 }), 'other'],
    ['no network', offline, 'offline'],
  ])('reports %s', async (_, answer, kind) => {
    const dropbox = await connected();
    answers = [answer];

    const error = await upload(dropbox).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DropboxError);
    expect(error).toMatchObject({ kind });
    expect(requests).toHaveLength(1);
  });

  it('reports a download cut halfway as offline', async () => {
    const dropbox = await connected();
    answers = [
      () =>
        new Response(new ReadableStream({ start: (stream) => stream.error(new TypeError('network error')) }), {
          headers: { 'Dropbox-API-Result': '{"rev":"r"}' },
        }),
    ];

    await expect(dropbox.download('/a.portfolio')).rejects.toMatchObject({ kind: 'offline' });
  });

  it('refreshes the token once after a 401', async () => {
    const dropbox = await connected();
    answers = [failure(401, 'expired_access_token/'), ok];

    expect(await upload(dropbox)).toEqual({ rev: 'next' });

    expect(requests.map((request) => request.headers.get('Authorization'))).toEqual([
      'Bearer access-1',
      'Bearer access-2',
    ]);
  });

  it('gives up on a second 401', async () => {
    const dropbox = await connected();
    answers = [failure(401, 'x'), failure(401, 'x')];

    await expect(upload(dropbox)).rejects.toMatchObject({ kind: 'unauthorized' });

    expect(requests).toHaveLength(2);
    expect(refreshes).toBe(2);
  });

  it.each([
    ['3', 3000],
    ['60', 10000],
  ])('waits after a 429 with Retry-After %s', async (seconds, wait) => {
    const dropbox = await connected();
    answers = [failure(429, 'too_many_requests/', { 'Retry-After': seconds }), ok];
    vi.useFakeTimers();

    const result = upload(dropbox);
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(await result).toEqual({ rev: 'next' });
    expect(requests).toHaveLength(2);
  });

  it('gives up on a second 429', async () => {
    const dropbox = await connected();
    const busy = failure(429, 'too_many_requests/', { 'Retry-After': '1' });
    answers = [busy, busy];
    vi.useFakeTimers();

    const result = expect(upload(dropbox)).rejects.toMatchObject({ kind: 'other' });
    await vi.advanceTimersByTimeAsync(20000);

    await result;
    expect(requests).toHaveLength(2);
  });
});
