import { readFileSync } from 'node:fs';
import { create, toBinary } from '@bufbuild/protobuf';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuth } from '../dropbox/auth';
import { ConflictError, createDropbox } from '../dropbox/files';
import { PClientSchema, PTransaction_Type, PTransactionSchema, type PClient, type PTransaction } from '../format/client_pb';
import { appendTransaction, openPortfolioFile } from '../format/portfolioFile';
import { MissingReferenceError, saveTransaction } from './saveTransaction';

const PASSWORD = 'contraseña-ñ1';
const PATH = '/INVERSIÓN/fondos.portfolio';
const original = new Uint8Array(readFileSync('test/fixtures/basic-aes256.portfolio'));
const dump = JSON.parse(readFileSync('test/fixtures/basic.json', 'utf8'));

const purchase = (uuid: string, over: { portfolio?: string; account?: string; security?: string } = {}) =>
  create(PTransactionSchema, {
    uuid,
    type: PTransaction_Type.PURCHASE,
    portfolio: dump.portfolios[0].uuid,
    account: dump.accounts[0].uuid,
    security: dump.securities[0].uuid,
    shares: 200_000_000n,
    amount: 20300n,
    currencyCode: 'EUR',
    ...over,
  });

const open = (bytes: Uint8Array) => openPortfolioFile(bytes, PASSWORD);
const uuids = async (bytes: Uint8Array) => (await open(bytes)).client.transactions.map((t) => t.uuid);
let before: string[];
beforeAll(async () => void (before = await uuids(original)));

/** What the desktop could have saved in the meantime. */
const desktopAdds = async (bytes: Uint8Array, uuid: string) =>
  (await appendTransaction(await open(bytes), purchase(uuid))).bytes;

async function desktopChanges(bytes: Uint8Array, change: (client: PClient) => void) {
  const file = await open(bytes);
  change(file.client);
  const rewritten = { ...file, protobuf: toBinary(PClientSchema, file.client) };
  return (await appendTransaction(rewritten, purchase('desktop-1'))).bytes;
}

/** Dropbox behind fetch: one file with a revision, rejecting uploads over an older one. */
let remote: { bytes: Uint8Array; revision: number };
let downloads: number;
let uploads: string[];
let onUpload: () => Promise<Response | void>;

const write = (bytes: Uint8Array) => (remote = { bytes, revision: remote.revision + 1 });
const conflict = () => Response.json({ error_summary: 'path/conflict/file/..' }, { status: 409 });

beforeEach(() => {
  remote = { bytes: original, revision: 1 };
  downloads = 0;
  uploads = [];
  onUpload = async () => {};
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/oauth2/token')) return Response.json({ access_token: 'a', refresh_token: 'r' });
    if (url.endsWith('/files/download')) {
      downloads++;
      const result = JSON.stringify({ rev: `rev-${remote.revision}` });
      return new Response(new Uint8Array(remote.bytes), { headers: { 'Dropbox-API-Result': result } });
    }
    const { mode } = JSON.parse(new Headers(init.headers).get('Dropbox-API-Arg')!);
    uploads.push(mode.update);
    const intercepted = await onUpload();
    if (intercepted) return intercepted;
    if (mode.update !== `rev-${remote.revision}`) return conflict();
    write(init.body as Uint8Array);
    return Response.json({ rev: `rev-${remote.revision}` });
  });
});
afterEach(() => void vi.unstubAllGlobals());

async function save(transaction: PTransaction, password = PASSWORD) {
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
  return saveTransaction({ dropbox: createDropbox(auth), path: PATH, password, transaction });
}

describe('saveTransaction', () => {
  it('appends the movement over the downloaded revision', async () => {
    const saved = await save(purchase('mobile-1'));

    expect(uploads).toEqual(['rev-1']);
    expect(saved.rev).toBe('rev-2');
    expect(await uuids(remote.bytes)).toEqual([...before, 'mobile-1']);
    expect(saved.file.client.transactions.map((t) => t.uuid)).toEqual([...before, 'mobile-1']);
  });

  it('keeps what the desktop saved in between', async () => {
    onUpload = async () => {
      if (uploads.length === 1) write(await desktopAdds(remote.bytes, 'desktop-1'));
    };

    const saved = await save(purchase('mobile-1'));

    expect(uploads).toEqual(['rev-1', 'rev-2']);
    expect(saved.rev).toBe('rev-3');
    expect(await uuids(remote.bytes)).toEqual([...before, 'desktop-1', 'mobile-1']);
  });

  it('succeeds on the third upload', async () => {
    onUpload = async () => {
      if (uploads.length < 3) return conflict();
    };

    expect((await save(purchase('mobile-1'))).rev).toBe('rev-2');

    expect(uploads).toHaveLength(3);
  });

  it('gives up after three conflicts', async () => {
    onUpload = async () => conflict();

    await expect(save(purchase('mobile-1'))).rejects.toThrow(ConflictError);

    expect([downloads, uploads.length]).toEqual([3, 3]);
    expect(remote.bytes).toBe(original);
  });

  it('does not upload again when the response of a successful save was lost', async () => {
    onUpload = async () => {
      // Dropbox stores the file and the connection drops before it answers
      write(await desktopAdds(remote.bytes, 'mobile-1'));
      throw new TypeError('Failed to fetch');
    };
    await expect(save(purchase('mobile-1'))).rejects.toMatchObject({ kind: 'offline' });

    const saved = await save(purchase('mobile-1'));

    expect(uploads).toHaveLength(1);
    expect(saved.rev).toBe('rev-2');
    expect(await uuids(remote.bytes)).toEqual([...before, 'mobile-1']);
    expect(saved.file.client.transactions).toHaveLength(before.length + 1);
  });

  it.each([
    ['there is no network', () => Promise.reject(new TypeError('Failed to fetch')), 'offline'],
    ['Dropbox fails', async () => new Response('oops', { status: 500 }), 'other'],
  ])('leaves the file untouched and tries no more when %s', async (_, failure, kind) => {
    onUpload = failure;

    await expect(save(purchase('mobile-1'))).rejects.toMatchObject({ kind });

    expect(uploads).toHaveLength(1);
    expect(remote).toEqual({ bytes: original, revision: 1 });
  });

  it.each(['portfolio', 'account', 'security'] as const)('rejects a movement whose %s is gone', async (reference) => {
    const error = await save(purchase('mobile-1', { [reference]: 'deleted' })).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(MissingReferenceError);
    expect(error).toMatchObject({ reference });
    expect(uploads).toEqual([]);
  });

  it('looks for the references again in the newer version', async () => {
    onUpload = async () => {
      write(await desktopChanges(remote.bytes, (client) => void (client.securities = [])));
    };

    await expect(save(purchase('mobile-1'))).rejects.toThrow(MissingReferenceError);

    expect(uploads).toEqual(['rev-1']);
  });

  it('returns an already saved movement even if its security is gone', async () => {
    write(await desktopChanges(original, (client) => void (client.securities = [])));

    expect((await save(purchase('desktop-1'))).rev).toBe('rev-2');

    expect(uploads).toEqual([]);
  });

  it('uploads nothing when the reopened result does not hold the movement', async () => {
    // a lone surrogate does not survive being written as UTF-8
    await expect(save(purchase('mobile-\ud800'))).rejects.toThrow('No se ha podido guardar');

    expect(uploads).toEqual([]);
  });

  it('saves a file without password as such', async () => {
    write(new Uint8Array(readFileSync('test/fixtures/basic-plain.portfolio')));

    await save(purchase('mobile-1'), '');

    // the zip of the desktop, not its encrypted container
    expect([...remote.bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 3, 4]);
    expect(await uuids(remote.bytes)).toEqual([...before, 'mobile-1']);
  });

  it('uploads nothing when the file cannot be opened', async () => {
    await expect(save(purchase('mobile-1'), 'otra')).rejects.toMatchObject({ reason: 'wrong-password' });

    expect(uploads).toEqual([]);
  });
});
