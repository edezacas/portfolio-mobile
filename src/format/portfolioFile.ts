import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { unzipSync, zipSync, type Unzipped } from 'fflate';
import { PClientSchema, type PClient, type PTransaction } from './client_pb';

// Container written by Portfolio Performance:
// "PORTFOLIO" | key length (0 = AES-128, 1 = AES-256) | IV | AES-CBC( content type | version | zip("data") )
const SIGNATURE = new TextEncoder().encode('PORTFOLIO');
const PROTOBUF_MAGIC = new TextEncoder().encode('PPPBV1');
const IV_START = SIGNATURE.length + 1;
const CIPHERTEXT_START = IV_START + 16;
const SALT = new Uint8Array(
  new Int8Array([112, 67, 103, 107, -92, -125, -112, -95, -97, -114, 117, -56, -53, -69, -25, -28]).buffer,
);

const XML_CONTENT = 1;
const PROTOBUF_CONTENT = 2;
// the desktop app reports higher numbers as a wrong password and as too new, respectively
const MAX_PLAUSIBLE_VERSION = 90;
const MAX_SUPPORTED_VERSION = 70;

export class PortfolioFileError extends Error {
  constructor(readonly reason: 'not-portfolio' | 'wrong-password' | 'unsupported-format' | 'newer-version') {
    super(reason);
    this.name = 'PortfolioFileError';
  }
}

export interface PortfolioFile {
  client: PClient;
  key: CryptoKey;
  aes256: boolean;
  version: number;
  /** The serialized PClient exactly as read; saving only ever appends to it. */
  protobuf: Uint8Array;
}

export async function openPortfolioFile(bytes: Uint8Array, password: string): Promise<PortfolioFile> {
  if (!startsWith(bytes, SIGNATURE)) throw new PortfolioFileError('not-portfolio');

  const aes256 = bytes[SIGNATURE.length] === 1;
  const key = await deriveKey(password, aes256);
  const { contentType, version, data } = await decrypt(bytes, key);

  if (version > MAX_SUPPORTED_VERSION) throw new PortfolioFileError('newer-version');
  if (contentType === XML_CONTENT) throw new PortfolioFileError('unsupported-format');
  if (!startsWith(data, PROTOBUF_MAGIC)) throw new PortfolioFileError('not-portfolio');

  const protobuf = data.slice(PROTOBUF_MAGIC.length);
  return { client: fromBinary(PClientSchema, protobuf), key, aes256, version, protobuf };
}

export async function appendTransaction(
  file: PortfolioFile,
  transaction: PTransaction,
): Promise<{ bytes: Uint8Array; file: PortfolioFile }> {
  // Concatenated protobuf messages merge, so what is already there is never re-encoded.
  const addition = toBinary(PClientSchema, create(PClientSchema, { transactions: [transaction] }));
  const protobuf = concat(file.protobuf, addition);
  return {
    bytes: await encrypt(file, protobuf),
    file: { ...file, protobuf, client: fromBinary(PClientSchema, protobuf) },
  };
}

async function deriveKey(password: string, aes256: boolean): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-1', salt: SALT, iterations: 65536 },
    material,
    { name: 'AES-CBC', length: aes256 ? 256 : 128 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** AES-CBC cannot tell a wrong key for sure, so anything implausible counts as a wrong password. */
async function decrypt(bytes: Uint8Array, key: CryptoKey) {
  let plaintext: Uint8Array;
  let entries: Unzipped;
  try {
    const iv = bytes.slice(IV_START, CIPHERTEXT_START);
    plaintext = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, bytes.slice(CIPHERTEXT_START)),
    );
    entries = unzipSync(plaintext.subarray(8));
  } catch {
    throw new PortfolioFileError('wrong-password');
  }

  const [data] = Object.values(entries);
  if (!data) throw new PortfolioFileError('wrong-password');

  const header = new DataView(plaintext.buffer);
  const contentType = header.getInt32(0);
  const version = header.getInt32(4);
  if (
    (contentType !== XML_CONTENT && contentType !== PROTOBUF_CONTENT) ||
    version < 1 ||
    version > MAX_PLAUSIBLE_VERSION
  ) {
    throw new PortfolioFileError('wrong-password');
  }
  return { contentType, version, data };
}

async function encrypt({ key, aes256, version }: PortfolioFile, protobuf: Uint8Array): Promise<Uint8Array> {
  const zip = zipSync({ data: concat(PROTOBUF_MAGIC, protobuf) }, { level: 9 });
  const header = new Uint8Array(8);
  new DataView(header.buffer).setInt32(0, PROTOBUF_CONTENT);
  new DataView(header.buffer).setInt32(4, version);

  const iv = crypto.getRandomValues(new Uint8Array(16));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, concat(header, zip));
  return concat(SIGNATURE, new Uint8Array([aes256 ? 1 : 0]), iv, new Uint8Array(ciphertext));
}

function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  return prefix.every((value, index) => bytes[index] === value);
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}
