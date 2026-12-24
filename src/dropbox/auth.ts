import { DropboxError } from './files';

const AUTHORIZE_URL = 'https://www.dropbox.com/oauth2/authorize';
const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token';
const REVOKE_URL = 'https://api.dropboxapi.com/2/auth/token/revoke';
const SCOPE = 'files.metadata.read files.content.read files.content.write';

const TOKEN_KEY = 'dropbox.refreshToken';
const VERIFIER_KEY = 'dropbox.verifier';
const STATE_KEY = 'dropbox.state';

interface Tokens {
  access_token: string;
  refresh_token: string;
}

export function createAuth({
  appKey,
  redirectUri,
  storage,
}: {
  appKey: string;
  redirectUri: string;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}) {
  // never persisted; an expired one is replaced when Dropbox answers 401
  let current: string | undefined;

  function forget() {
    current = undefined;
    storage.removeItem(TOKEN_KEY);
  }

  async function requestToken(params: Record<string, string>): Promise<Tokens> {
    let response: Response;
    let body: Tokens & { error?: string };
    try {
      response = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams({ ...params, client_id: appKey }) });
      body = await response.json().catch((error: unknown) => {
        // an error answer need not be JSON
        if (response.ok) throw error;
        return {};
      });
    } catch {
      throw new DropboxError('offline', 'No hay conexión con Dropbox');
    }
    if (response.ok) return body;
    // Dropbox may append a description to the code
    if (params.grant_type === 'refresh_token' && /^invalid_grant(:|$)/.test(body.error ?? '')) {
      forget();
      throw new DropboxError('unauthorized', 'La conexión con Dropbox ha caducado. Vuelve a conectar');
    }
    throw new DropboxError('other', 'Dropbox ha rechazado la conexión');
  }

  async function accessToken({ forceRefresh }: { forceRefresh: boolean }): Promise<string> {
    const refreshToken = storage.getItem(TOKEN_KEY);
    if (!refreshToken) throw new DropboxError('unauthorized', 'No hay conexión con Dropbox. Vuelve a conectar');
    if (forceRefresh || !current) {
      current = (await requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken })).access_token;
    }
    return current;
  }

  return {
    isConnected: () => storage.getItem(TOKEN_KEY) !== null,

    async connect(): Promise<string> {
      const verifier = randomText(32);
      const state = randomText(16);
      storage.setItem(VERIFIER_KEY, verifier);
      storage.setItem(STATE_KEY, state);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
      const query = new URLSearchParams({
        client_id: appKey,
        response_type: 'code',
        redirect_uri: redirectUri,
        code_challenge: base64url(new Uint8Array(digest)),
        code_challenge_method: 'S256',
        token_access_type: 'offline',
        state,
        scope: SCOPE,
      });
      return `${AUTHORIZE_URL}?${query}`;
    },

    async completeConnection(currentUrl: string): Promise<boolean> {
      const query = new URL(currentUrl).searchParams;
      const code = query.get('code');
      const error = query.get('error');
      if (!code && !error) return false;

      const verifier = storage.getItem(VERIFIER_KEY);
      const state = storage.getItem(STATE_KEY);
      storage.removeItem(VERIFIER_KEY);
      storage.removeItem(STATE_KEY);
      if (!verifier || !state || query.get('state') !== state) {
        throw new DropboxError('unauthorized', 'La respuesta de Dropbox no es válida. Vuelve a conectar');
      }
      if (!code) {
        throw new DropboxError(
          'unauthorized',
          error === 'access_denied' ? 'No se ha concedido acceso a Dropbox' : `Dropbox ha devuelto un error: ${error}`,
        );
      }

      const tokens = await requestToken({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
      });
      storage.setItem(TOKEN_KEY, tokens.refresh_token);
      current = tokens.access_token;
      return true;
    },

    accessToken,

    async disconnect(): Promise<void> {
      try {
        // an expired token could not revoke anything
        const token = await accessToken({ forceRefresh: true });
        await fetch(REVOKE_URL, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      } catch {
        // disconnecting must work without network too
      } finally {
        forget();
      }
    },
  };
}

export type Auth = ReturnType<typeof createAuth>;

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

const randomText = (length: number) => base64url(crypto.getRandomValues(new Uint8Array(length)));
