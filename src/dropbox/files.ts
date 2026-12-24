import type { Auth } from './auth';

const API_URL = 'https://api.dropboxapi.com/2/files';
const CONTENT_URL = 'https://content.dropboxapi.com/2/files';
const MAX_RETRY_SECONDS = 10;

export class DropboxError extends Error {
  constructor(
    readonly kind: 'offline' | 'unauthorized' | 'not-found' | 'other',
    message: string,
  ) {
    super(message);
    this.name = 'DropboxError';
  }
}

export class ConflictError extends Error {
  constructor() {
    super('El fichero ha cambiado en Dropbox');
    this.name = 'ConflictError';
  }
}

export interface DropboxEntry {
  kind: 'folder' | 'file';
  name: string;
  path: string;
}

interface ListResult {
  entries: { '.tag': string; name: string; path_display: string }[];
  cursor: string;
  has_more: boolean;
}

export function createDropbox(auth: Auth) {
  async function call<T>(
    url: string,
    init: { headers?: Record<string, string>; body?: BodyInit },
    read: (response: Response) => Promise<T>,
  ): Promise<T> {
    let token = await auth.accessToken({ forceRefresh: false });
    let refreshed = false;
    let waited = false;
    for (;;) {
      const response = await online(
        fetch(url, { method: 'POST', body: init.body, headers: { ...init.headers, Authorization: `Bearer ${token}` } }),
      );
      if (response.ok) return online(read(response));
      if (response.status === 401 && !refreshed) {
        refreshed = true;
        token = await auth.accessToken({ forceRefresh: true });
      } else if (response.status === 429 && !waited) {
        waited = true;
        const seconds = Math.min(Number(response.headers.get('Retry-After') ?? 1), MAX_RETRY_SECONDS);
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
      } else {
        throw await failure(response);
      }
    }
  }

  const rpc = (route: string, body: object) =>
    call(
      `${API_URL}/${route}`,
      { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      (response) => response.json() as Promise<ListResult>,
    );

  return {
    /** "" is the root. */
    async listFolder(path: string): Promise<DropboxEntry[]> {
      let page = await rpc('list_folder', { path });
      const entries = page.entries;
      while (page.has_more) {
        page = await rpc('list_folder/continue', { cursor: page.cursor });
        entries.push(...page.entries);
      }
      return entries
        .filter(
          (entry) =>
            entry['.tag'] === 'folder' || (entry['.tag'] === 'file' && entry.name.toLowerCase().endsWith('.portfolio')),
        )
        .map((entry): DropboxEntry => ({
          kind: entry['.tag'] === 'folder' ? 'folder' : 'file',
          name: entry.name,
          path: entry.path_display,
        }))
        .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'es') : a.kind === 'folder' ? -1 : 1));
    },

    download(path: string): Promise<{ bytes: Uint8Array; rev: string }> {
      return call(`${CONTENT_URL}/download`, { headers: { 'Dropbox-API-Arg': headerJson({ path }) } }, async (response) => {
        const { rev } = JSON.parse(response.headers.get('Dropbox-API-Result')!) as { rev: string };
        return { bytes: new Uint8Array(await response.arrayBuffer()), rev };
      });
    },

    /** Replaces the file only if it is still at `rev`. */
    upload(path: string, rev: string, bytes: Uint8Array): Promise<{ rev: string }> {
      const arg = { path, mode: { '.tag': 'update', update: rev }, autorename: false, mute: false, strict_conflict: true };
      return call(
        `${CONTENT_URL}/upload`,
        {
          headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': headerJson(arg) },
          body: bytes as Uint8Array<ArrayBuffer>,
        },
        async (response) => {
          const { rev } = (await response.json()) as { rev: string };
          return { rev };
        },
      );
    },
  };
}

export type Dropbox = ReturnType<typeof createDropbox>;

/** HTTP headers only take ASCII. */
const headerJson = (value: object) =>
  JSON.stringify(value).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);

async function online<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch {
    throw new DropboxError('offline', 'No hay conexión con Dropbox');
  }
}

async function failure(response: Response): Promise<Error> {
  if (response.status === 401) {
    return new DropboxError('unauthorized', 'Dropbox no autoriza el acceso. Vuelve a conectar');
  }
  if (response.status === 409) {
    const summary = await response.json().then(
      (body: { error_summary?: string }) => body.error_summary ?? '',
      () => '',
    );
    if (summary.startsWith('path/conflict')) return new ConflictError();
    if (summary.startsWith('path/not_found')) return new DropboxError('not-found', 'No se encuentra en Dropbox');
  }
  return new DropboxError('other', `Dropbox ha devuelto un error (${response.status})`);
}
