import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuth } from './auth';
import { DropboxError } from './files';

const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token';
const REVOKE_URL = 'https://api.dropboxapi.com/2/auth/token/revoke';
const REDIRECT = 'https://app.example/portfolio/';

let items: Map<string, string>;
let requests: { url: string; method?: string; headers: Headers; form: Record<string, string> }[];
let respond: (url: string) => Response | Promise<Response>;
let issued: number;

const storage = {
  getItem: (key: string) => items.get(key) ?? null,
  setItem: (key: string, value: string) => void items.set(key, value),
  removeItem: (key: string) => void items.delete(key),
};
const newAuth = () => createAuth({ appKey: 'key-1', redirectUri: REDIRECT, storage });
const tokens = (url: string) => {
  if (url !== TOKEN_URL) return new Response('null');
  issued++;
  return Response.json({ access_token: `access-${issued}`, refresh_token: 'refresh-1', expires_in: 14400 });
};
const offline = () => Promise.reject(new TypeError('Failed to fetch'));
const stored = () => [...items.values()];

beforeEach(() => {
  items = new Map();
  requests = [];
  issued = 0;
  respond = tokens;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const form = Object.fromEntries(new URLSearchParams(init.body as URLSearchParams | undefined));
    requests.push({ url, method: init.method, headers: new Headers(init.headers), form });
    return respond(url);
  });
});
afterEach(() => void vi.unstubAllGlobals());

async function authorize(auth = newAuth()) {
  const url = new URL(await auth.connect());
  return { auth, url, back: `${REDIRECT}?code=code-1&state=${url.searchParams.get('state')}` };
}

async function connected() {
  const { auth, back } = await authorize();
  await auth.completeConnection(back);
  requests = [];
  return auth;
}

const base64url = (bytes: ArrayBuffer) => Buffer.from(bytes).toString('base64url');

describe('connecting', () => {
  it('asks Dropbox for an offline code with PKCE S256 and no secret', async () => {
    const { auth, url } = await authorize();

    expect(url.origin + url.pathname).toBe('https://www.dropbox.com/oauth2/authorize');
    const { state, code_challenge, ...rest } = Object.fromEntries(url.searchParams);
    expect(rest).toEqual({
      client_id: 'key-1',
      response_type: 'code',
      redirect_uri: REDIRECT,
      code_challenge_method: 'S256',
      token_access_type: 'offline',
      scope: 'files.metadata.read files.content.read files.content.write',
    });
    expect(state).toBeTruthy();
    expect(code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(auth.isConnected()).toBe(false);
  });

  it('exchanges the code with the verifier of the challenge and keeps only the refresh token', async () => {
    const { url, back } = await authorize();

    // the return arrives in a freshly loaded page
    const auth = newAuth();
    expect(await auth.completeConnection(back)).toBe(true);

    expect(requests).toHaveLength(1);
    const [{ url: target, method, form }] = requests;
    expect([target, method]).toEqual([TOKEN_URL, 'POST']);
    const { code_verifier, ...rest } = form;
    expect(rest).toEqual({ code: 'code-1', grant_type: 'authorization_code', client_id: 'key-1', redirect_uri: REDIRECT });
    expect(code_verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code_verifier));
    expect(url.searchParams.get('code_challenge')).toBe(base64url(digest));

    expect(stored()).toEqual(['refresh-1']);
    expect(auth.isConnected()).toBe(true);
    expect(await auth.accessToken({ forceRefresh: false })).toBe('access-1');
    expect(requests).toHaveLength(1);
  });

  it('uses a new verifier and state every time', async () => {
    const one = (await authorize()).url.searchParams;
    const two = (await authorize()).url.searchParams;

    expect(one.get('state')).not.toBe(two.get('state'));
    expect(one.get('code_challenge')).not.toBe(two.get('code_challenge'));
  });

  it('ignores an address that is not a return, keeping the pending connection', async () => {
    const { auth, back } = await authorize();

    expect(await auth.completeConnection(REDIRECT)).toBe(false);
    expect(await auth.completeConnection(back)).toBe(true);
  });

  it.each([
    ['a different state', '?code=code-1&state=other'],
    ['no state', '?code=code-1'],
  ])('rejects a return with %s without exchanging the code', async (_, query) => {
    const { auth } = await authorize();

    await expect(auth.completeConnection(REDIRECT + query)).rejects.toThrow(DropboxError);

    expect(requests).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it('rejects a return when nothing was pending', async () => {
    await expect(newAuth().completeConnection(`${REDIRECT}?code=code-1&state=x`)).rejects.toThrow(DropboxError);
    await expect(newAuth().completeConnection(`${REDIRECT}?code=code-1`)).rejects.toThrow(DropboxError);

    expect(requests).toEqual([]);
  });

  it('reports a denied access readably', async () => {
    const { auth, url } = await authorize();
    const back = `${REDIRECT}?error=access_denied&state=${url.searchParams.get('state')}`;

    await expect(auth.completeConnection(back)).rejects.toThrow('No se ha concedido acceso a Dropbox');

    expect(requests).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it.each([
    ['is refused', () => Response.json({ error: 'invalid_grant' }, { status: 400 }), 'other'],
    ['does not arrive', offline, 'offline'],
  ])('forgets the pending connection when the exchange %s', async (_, answer, kind) => {
    const { auth, back } = await authorize();
    respond = answer;

    await expect(auth.completeConnection(back)).rejects.toMatchObject({ name: 'DropboxError', kind });

    expect(stored()).toEqual([]);
    expect(auth.isConnected()).toBe(false);
  });
});

describe('access token', () => {
  it('is refreshed with the stored token when there is none in memory or when forced', async () => {
    await connected();
    const auth = newAuth();

    expect(await auth.accessToken({ forceRefresh: false })).toBe('access-2');
    expect(await auth.accessToken({ forceRefresh: false })).toBe('access-2');
    expect(await auth.accessToken({ forceRefresh: true })).toBe('access-3');

    expect(requests.map((request) => request.form)).toEqual(
      Array(2).fill({ grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: 'key-1' }),
    );
    expect(stored()).toEqual(['refresh-1']);
  });

  it('is not available without a connection', async () => {
    await expect(newAuth().accessToken({ forceRefresh: false })).rejects.toMatchObject({ kind: 'unauthorized' });

    expect(requests).toEqual([]);
  });

  it.each(['invalid_grant', 'invalid_grant: refresh token is invalid or revoked'])(
    'disconnects when Dropbox answers %s',
    async (code) => {
      const auth = await connected();
      respond = () => Response.json({ error: code }, { status: 400 });

      await expect(auth.accessToken({ forceRefresh: true })).rejects.toMatchObject({ kind: 'unauthorized' });

      expect(auth.isConnected()).toBe(false);
      expect(stored()).toEqual([]);
      await expect(auth.accessToken({ forceRefresh: false })).rejects.toMatchObject({ kind: 'unauthorized' });
    },
  );

  it.each([
    ['there is no network', offline, 'offline'],
    ['Dropbox fails', () => new Response('oops', { status: 500 }), 'other'],
    ['Dropbox refuses for another reason', () => Response.json({ error: 'invalid_request' }, { status: 400 }), 'other'],
    ['the app key is rejected', () => Response.json({ error: 'invalid_client: Invalid client_id' }, { status: 400 }), 'other'],
  ])('stays connected when %s', async (_, answer, kind) => {
    const auth = await connected();
    respond = answer;

    await expect(auth.accessToken({ forceRefresh: true })).rejects.toMatchObject({ kind });

    expect(auth.isConnected()).toBe(true);
  });
});

describe('disconnecting', () => {
  it('revokes a valid access token and forgets everything', async () => {
    const auth = await connected();

    await auth.disconnect();

    const revoke = requests.at(-1)!;
    expect([revoke.url, revoke.method]).toEqual([REVOKE_URL, 'POST']);
    expect(revoke.headers.get('Authorization')).toBe('Bearer access-2');
    expect(stored()).toEqual([]);
    expect(auth.isConnected()).toBe(false);
    await expect(auth.accessToken({ forceRefresh: false })).rejects.toMatchObject({ kind: 'unauthorized' });
  });

  it.each([
    ['there is no network', offline],
    ['revoking fails', (url: string) => (url === REVOKE_URL ? new Response('', { status: 500 }) : tokens(url))],
  ])('forgets the token even when %s', async (_, answer) => {
    const auth = await connected();
    respond = answer;

    await auth.disconnect();

    expect(stored()).toEqual([]);
    expect(auth.isConnected()).toBe(false);
  });
});
