import { readFileSync } from 'node:fs';
import { create, toBinary } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { PClientSchema, PTransaction_Type, PTransactionSchema, PTransactionUnit_Type } from './client_pb';
import { appendTransaction, openPortfolioFile, PortfolioFileError } from './portfolioFile';

const PASSWORD = 'contraseña-ñ1';
const SALT = new Uint8Array(
  new Int8Array([112, 67, 103, 107, -92, -125, -112, -95, -97, -114, 117, -56, -53, -69, -25, -28]).buffer,
);

const text = (value: string) => new TextEncoder().encode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(`test/fixtures/${name}`));
const dump = JSON.parse(readFileSync('test/fixtures/basic.json', 'utf8'));
const at = (iso: string) => timestampFromDate(new Date(`${iso}Z`));

/** The container as the desktop app defines it, written here independently to build and inspect files. */
async function deriveKey(bits: number) {
  const material = await crypto.subtle.importKey('raw', text(PASSWORD), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-1', salt: SALT, iterations: 65536 },
    material,
    { name: 'AES-CBC', length: bits },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encrypt(plaintext: Uint8Array<ArrayBuffer>, bits = 256) {
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, await deriveKey(bits), plaintext);
  return new Uint8Array([...text('PORTFOLIO'), bits === 256 ? 1 : 0, ...iv, ...new Uint8Array(cipher)]);
}

function plaintext(contentType: number, version: number, body: Uint8Array) {
  const result = new Uint8Array(8 + body.length);
  new DataView(result.buffer).setInt32(0, contentType);
  new DataView(result.buffer).setInt32(4, version);
  result.set(body, 8);
  return result;
}

async function decrypt(file: Uint8Array) {
  const bits = file[9] === 1 ? 256 : 128;
  const plain = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-CBC', iv: file.slice(10, 26) },
      await deriveKey(bits),
      file.slice(26),
    ),
  );
  const view = new DataView(plain.buffer);
  const entries = unzipSync(plain.subarray(8));
  return {
    signature: new TextDecoder().decode(file.subarray(0, 9)),
    keyByte: file[9],
    iv: file.slice(10, 26),
    contentType: view.getInt32(0),
    version: view.getInt32(4),
    entries: Object.keys(entries),
    magic: new TextDecoder().decode(entries.data.subarray(0, 6)),
    protobuf: entries.data.slice(6),
  };
}

const reasonOf = async (bytes: Uint8Array, password = PASSWORD) => {
  const error = await openPortfolioFile(bytes, password).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PortfolioFileError);
  return (error as PortfolioFileError).reason;
};

const purchase = (uuid: string) =>
  create(PTransactionSchema, {
    uuid,
    otherUuid: `${uuid}-account`,
    type: PTransaction_Type.PURCHASE,
    portfolio: dump.portfolios[0].uuid,
    account: dump.accounts[0].uuid,
    security: dump.securities[0].uuid,
    shares: 200_000_000n,
    amount: 20300n,
    currencyCode: 'EUR',
    date: at('2026-02-03T09:15:00'),
    updatedAt: at('2026-02-03T09:16:00'),
    otherUpdatedAt: at('2026-02-03T09:16:00'),
  });

it.each(['basic-aes128.portfolio', 'basic-aes256.portfolio', 'basic-plain.portfolio'])(
  'opens %s and exposes what the desktop saved',
  async (name) => {
    const { client } = await openPortfolioFile(fixture(name), PASSWORD);

    expect(client.baseCurrency).toBe('EUR');
    expect(client.securities).toMatchObject([
      {
        name: 'ACME',
        currencyCode: 'EUR',
        prices: [
          { date: 20458n, close: 10_000_000_000n },
          { date: 20459n, close: 10_150_000_000n },
        ],
      },
    ]);
    expect(client.accounts).toMatchObject([{ name: 'Cash', currencyCode: 'EUR' }]);
    expect(client.portfolios).toMatchObject([{ name: 'Broker', referenceAccount: client.accounts[0].uuid }]);
    expect(client.transactions).toHaveLength(2);
    expect(client.transactions.find((t) => t.type === PTransaction_Type.DEPOSIT)).toMatchObject({
      amount: 500000n,
      currencyCode: 'EUR',
      date: at('2026-01-02T00:00:00'),
    });
    expect(client.transactions.find((t) => t.type === PTransaction_Type.PURCHASE)).toMatchObject({
      amount: 100500n,
      shares: 1_000_000_000n,
      security: client.securities[0].uuid,
      date: at('2026-01-05T10:30:00'),
      units: [{ type: PTransactionUnit_Type.FEE, amount: 500n, currencyCode: 'EUR' }],
    });
  },
);

describe.each([
  ['basic-aes128.portfolio', false, 128, 0],
  ['basic-aes256.portfolio', true, 256, 1],
] as const)('%s', (name, aes256, keyBits, keyByte) => {
  it('keeps a non-extractable key and not the password', async () => {
    const file = await openPortfolioFile(fixture(name), PASSWORD);

    expect(file.aes256).toBe(aes256);
    expect(file.key!.extractable).toBe(false);
    expect([...file.key!.usages].sort()).toEqual(['decrypt', 'encrypt']);
    expect(file.key!.algorithm).toMatchObject({ name: 'AES-CBC', length: keyBits });
    expect(Object.values(file)).not.toContain(PASSWORD);
  });

  it('rejects a wrong password', async () => {
    expect(await reasonOf(fixture(name), 'contraseña-n1')).toBe('wrong-password');
  });

  it('appends without altering what was there', async () => {
    const original = await openPortfolioFile(fixture(name), PASSWORD);
    const before = await decrypt(fixture(name));

    const first = await appendTransaction(original, purchase('new-1'));
    const second = await appendTransaction(first.file, purchase('new-2'));

    const saved = [await decrypt(first.bytes), await decrypt(second.bytes)];
    for (const container of saved) {
      expect(container).toMatchObject({
        signature: 'PORTFOLIO',
        keyByte,
        contentType: 2,
        version: before.version,
        entries: ['data'],
        magic: 'PPPBV1',
      });
    }
    expect(saved[0].protobuf.slice(0, before.protobuf.length)).toEqual(before.protobuf);
    expect(saved[1].protobuf.slice(0, saved[0].protobuf.length)).toEqual(saved[0].protobuf);

    const reopened = await openPortfolioFile(second.bytes, PASSWORD);
    const { transactions, ...rest } = reopened.client;
    const { transactions: old, ...originalRest } = original.client;
    expect(transactions).toEqual([...old, purchase('new-1'), purchase('new-2')]);
    expect(rest).toEqual(originalRest);
    expect(second.file.client).toEqual(reopened.client);
    expect(old).toHaveLength(2);
  });

  it('uses a fresh IV on every save', async () => {
    const file = await openPortfolioFile(fixture(name), PASSWORD);

    const one = await appendTransaction(file, purchase('new-1'));
    const two = await appendTransaction(file, purchase('new-1'));

    const ivs = [fixture(name), one.bytes, two.bytes].map((bytes) => bytes.slice(10, 26).join());
    expect(new Set(ivs).size).toBe(3);
  });
});

describe('a file without password', () => {
  const plain = () => fixture('basic-plain.portfolio');
  /** what follows the magic of the entry the desktop writes */
  const unzip = (bytes: Uint8Array) => {
    const entries = unzipSync(bytes);
    const data = entries['data.portfolio'];
    return {
      start: [...bytes.subarray(0, 4)],
      entries: Object.keys(entries),
      magic: new TextDecoder().decode(data.subarray(0, 6)),
      protobuf: data.slice(6),
    };
  };
  const binary = (version: number) =>
    zipSync({
      'data.portfolio': new Uint8Array([...text('PPPBV1'), ...toBinary(PClientSchema, create(PClientSchema, { version }))]),
    });

  it('opens without one and has no key', async () => {
    const file = await openPortfolioFile(plain());

    expect(file.key).toBeUndefined();
    expect(file.client.transactions).toHaveLength(2);
  });

  it('is saved again without password, appending without altering what was there', async () => {
    const original = await openPortfolioFile(plain());

    const first = await appendTransaction(original, purchase('new-1'));
    const second = await appendTransaction(first.file, purchase('new-2'));

    const saved = [unzip(first.bytes), unzip(second.bytes)];
    for (const container of saved) {
      expect(container).toMatchObject({ start: [0x50, 0x4b, 3, 4], entries: ['data.portfolio'], magic: 'PPPBV1' });
    }
    const before = unzip(plain()).protobuf;
    expect(saved[0].protobuf.slice(0, before.length)).toEqual(before);
    expect(saved[1].protobuf.slice(0, saved[0].protobuf.length)).toEqual(saved[0].protobuf);

    const reopened = await openPortfolioFile(second.bytes);
    expect(reopened.key).toBeUndefined();
    expect(reopened.client.transactions).toEqual([...original.client.transactions, purchase('new-1'), purchase('new-2')]);
    expect(second.file.client).toEqual(reopened.client);
  });

  it('rejects versions newer than the desktop app supports', async () => {
    expect((await openPortfolioFile(binary(70))).version).toBe(70);
    expect(await reasonOf(binary(71))).toBe('newer-version');
  });

  it('rejects a newer version also inside an encrypted file', async () => {
    const data = unzipSync(binary(71))['data.portfolio'];

    expect(await reasonOf(await encrypt(plaintext(2, 70, zipSync({ data }))))).toBe('newer-version');
  });

  it.each([
    ['the desktop XML in a zip', fixture('xml-plain.portfolio')],
    ['plain XML', text('<client><version>70</version></client>')],
    ['XML after a byte order mark', text('\ufeff<?xml version="1.0"?><client/>')],
    ['XML after blanks', text(' \r\n\t<client/>')],
    ['a zip with XML after a byte order mark', zipSync({ 'data.xml': text('\ufeff <client/>') })],
  ])('rejects %s as an unsupported format', async (_, bytes) => {
    expect(await reasonOf(bytes)).toBe('unsupported-format');
  });

  const magic = text('PPPBV1');
  it.each([
    ['an empty file', new Uint8Array()],
    ['some text', text('hola <client>')],
    ['protobuf outside a zip', magic],
    ['an empty zip', zipSync({})],
    ['a broken zip', new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3])],
    ['a zip with something else', zipSync({ 'data.portfolio': text('hola') })],
    ['a zip whose entry the desktop would not read as binary', zipSync({ data: magic })],
    ['a damaged protobuf', zipSync({ 'data.portfolio': new Uint8Array([...magic, 0xff, 0xff]) })],
  ])('rejects %s as not a portfolio', async (_, bytes) => {
    expect(await reasonOf(bytes)).toBe('not-portfolio');
  });
});

describe('errors', () => {
  const zip = zipSync({ data: text('PPPBV1') });

  it.each([
    ['another content type', plaintext(7, 70, zip)],
    ['content type 0', plaintext(0, 70, zip)],
    ['protobuf type that is not a zip', plaintext(2, 70, text('garbage'))],
    ['XML type that is not a zip', plaintext(1, 70, text('garbage'))],
    ['a zip without entries', plaintext(2, 70, zipSync({}))],
    ['too short for a header', new Uint8Array([1, 2, 3])],
    ['version 0', plaintext(2, 0, zip)],
    ['version 91', plaintext(2, 91, zip)],
  ])('treats a decryption that yields %s as a wrong password', async (_, garbage) => {
    expect(await reasonOf(await encrypt(garbage))).toBe('wrong-password');
  });

  it('rejects XML content as unsupported', async () => {
    expect(await reasonOf(fixture('xml-encrypted.portfolio'))).toBe('unsupported-format');
    expect(await reasonOf(fixture('xml-encrypted.portfolio'), 'otra')).toBe('wrong-password');
  });

  it('rejects versions newer than the desktop app supports', async () => {
    expect((await openPortfolioFile(await encrypt(plaintext(2, 70, zip)), PASSWORD)).version).toBe(70);
    expect(await reasonOf(await encrypt(plaintext(2, 71, zip)))).toBe('newer-version');
    expect(await reasonOf(await encrypt(plaintext(2, 90, zip)))).toBe('newer-version');
    expect(await reasonOf(await encrypt(plaintext(1, 71, zip)))).toBe('newer-version');
    expect(await reasonOf(await encrypt(plaintext(1, 70, zip)))).toBe('unsupported-format');
  });

  it('keeps the version found in the file', async () => {
    const file = await openPortfolioFile(await encrypt(plaintext(2, 66, zip), 128), PASSWORD);

    const { bytes } = await appendTransaction(file, purchase('new-1'));

    expect((await decrypt(bytes)).version).toBe(66);
  });

  it('rejects a data entry that is not protobuf as not a portfolio', async () => {
    const other = zipSync({ data: text('<client></client>') });

    expect(await reasonOf(await encrypt(plaintext(2, 70, other)))).toBe('not-portfolio');
  });
});
