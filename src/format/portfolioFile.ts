import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { unzipSync, zipSync, type Unzipped } from 'fflate';
import { PClientSchema, type PClient, type PTransaction } from './client_pb';

// Binary containers written by Portfolio Performance, where the content is "PPPBV1" + PClient:
// with password: "PORTFOLIO" | key length (0 = AES-128, 1 = AES-256) | IV | AES-CBC( content type | version | zip("data") )
// without: zip("data.portfolio")
const SIGNATURE = new TextEncoder().encode('PORTFOLIO');
const PROTOBUF_MAGIC = new TextEncoder().encode('PPPBV1');
const ZIP_SIGNATURE = new Uint8Array([0x50, 0x4b, 3, 4]);
// the desktop reads any other entry of an unencrypted zip as XML
const PLAIN_ENTRY_SUFFIX = '.portfolio';
const PLAIN_ENTRY = `data${PLAIN_ENTRY_SUFFIX}`;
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
  /** absent in a file without password, which is saved as such */
  key?: CryptoKey;
  aes256: boolean;
  version: number;
  /** The serialized PClient exactly as read; saving only ever appends to it. */
  protobuf: Uint8Array;
}

export const isEncrypted = (bytes: Uint8Array): boolean => startsWith(bytes, SIGNATURE);

/** The password is ignored for a file that has none. */
export async function openPortfolioFile(bytes: Uint8Array, password = ''): Promise<PortfolioFile> {
  if (!isEncrypted(bytes)) return openUnencrypted(bytes);

  const aes256 = bytes[SIGNATURE.length] === 1;
  const key = await deriveKey(password, aes256);
  const { contentType, version, data } = await decrypt(bytes, key);

  if (version > MAX_SUPPORTED_VERSION) throw new PortfolioFileError('newer-version');
  if (contentType === XML_CONTENT) throw new PortfolioFileError('unsupported-format');
  return { ...readContent(data), key, aes256, version };
}

function openUnencrypted(bytes: Uint8Array): PortfolioFile {
  if (isXml(bytes)) throw new PortfolioFileError('unsupported-format');
  if (!startsWith(bytes, ZIP_SIGNATURE)) throw new PortfolioFileError('not-portfolio');

  let entry: [string, Uint8Array] | undefined;
  try {
    [entry] = Object.entries(unzipSync(bytes));
  } catch {
    throw new PortfolioFileError('not-portfolio');
  }
  if (!entry) throw new PortfolioFileError('not-portfolio');
  const [name, data] = entry;
  if (isXml(data)) throw new PortfolioFileError('unsupported-format');
  if (!name.endsWith(PLAIN_ENTRY_SUFFIX)) throw new PortfolioFileError('not-portfolio');

  const content = readContent(data);
  return { ...content, aes256: false, version: content.client.version };
}

function readContent(data: Uint8Array): { client: PClient; protobuf: Uint8Array } {
  if (!startsWith(data, PROTOBUF_MAGIC)) throw new PortfolioFileError('not-portfolio');
  const protobuf = data.slice(PROTOBUF_MAGIC.length);
  let client: PClient;
  try {
    client = fromBinary(PClientSchema, protobuf);
  } catch {
    throw new PortfolioFileError('not-portfolio');
  }
  if (client.version > MAX_SUPPORTED_VERSION) throw new PortfolioFileError('newer-version');
  return { client, protobuf };
}

/** Whether it starts with "<", after an optional byte order mark and blanks. */
const isXml = (bytes: Uint8Array) => new TextDecoder().decode(bytes).trimStart().startsWith('<');

export async function appendTransaction(
  file: PortfolioFile,
  transaction: PTransaction,
): Promise<{ bytes: Uint8Array; file: PortfolioFile }> {
  // Concatenated protobuf messages merge, so what is already there is never re-encoded.
  const addition = toBinary(PClientSchema, create(PClientSchema, { transactions: [transaction] }));
  const protobuf = concat(file.protobuf, addition);
  return {
    bytes: await serialize(file, protobuf),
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

/** In the format the file came in. */
async function serialize({ key, aes256, version }: PortfolioFile, protobuf: Uint8Array): Promise<Uint8Array> {
  const content = concat(PROTOBUF_MAGIC, protobuf);
  const zip = zipSync({ [key ? 'data' : PLAIN_ENTRY]: content }, { level: 9 });
  if (!key) return zip;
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
