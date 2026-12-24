const KEY = 'portfolio.fingerprint';

interface Stored {
  /** the passkey, whose secret never leaves the phone's own keeper */
  credential: string;
  /** what the passkey turns into the encryption key, always the same one */
  salt: string;
  /** encrypted, by the path of its file */
  passwords: Record<string, { iv: string; data: string }>;
}

export class NoKeyError extends Error {}

/**
 * The passwords of the files, encrypted with a key that the phone only gives after checking the fingerprint, or
 * whatever else unlocks it. It is the PRF extension of WebAuthn; there is no server that checks the passkey.
 */
export function createVault(storage: Storage) {
  // kept while the app is open, so that another password does not ask for the fingerprint again
  let unlocked: CryptoKey | undefined;

  function read(): Stored | undefined {
    try {
      return JSON.parse(storage.getItem(KEY) ?? 'null') ?? undefined;
    } catch {
      return undefined;
    }
  }

  function forget() {
    const stored = read();
    unlocked = undefined;
    storage.removeItem(KEY);
    if (!stored) return;
    // takes it out of the phone's list of passkeys, where the browser can
    const credentialId = stored.credential.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    PublicKeyCredential.signalUnknownCredential?.({ rpId: location.hostname, credentialId }).catch(() => {});
  }

  return {
    hasPasswords: () => !!read(),

    /** Asks for the fingerprint. Fails if it is not given. */
    async open(): Promise<string[]> {
      const { credential, salt, passwords } = read()!;
      const key = await askKey(credential, salt);
      const opened = await Promise.all(
        Object.values(passwords).map(async ({ iv, data }) =>
          new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv) }, key, bytes(data))),
        ),
      );
      unlocked = key;
      return opened;
    },

    /** Asks for the fingerprint unless it has been given since the app was opened. */
    async save(path: string, password: string): Promise<void> {
      let stored = read();
      if (!stored) {
        const salt = text(random(32));
        const { credential, key } = await createKey(salt);
        unlocked = key;
        stored = { credential, salt, passwords: {} };
      }
      unlocked ??= await askKey(stored.credential, stored.salt);
      const iv = random(12);
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, unlocked, new TextEncoder().encode(password));
      const passwords = { ...stored.passwords, [path]: { iv: text(iv), data: text(new Uint8Array(data)) } };
      storage.setItem(KEY, JSON.stringify({ ...stored, passwords }));
    },

    /** Leaves only the passwords of these files. */
    keep(paths: string[]) {
      const stored = read();
      if (!stored) return;
      const kept = Object.entries(stored.passwords).filter(([path]) => paths.includes(path));
      if (kept.length === 0) forget();
      else storage.setItem(KEY, JSON.stringify({ ...stored, passwords: Object.fromEntries(kept) }));
    },

    forget,
  };
}

/** Whether the phone can check a fingerprint and give a key with it. Some only find out when the passkey is created. */
export async function canUseFingerprint(): Promise<boolean> {
  try {
    const [capabilities, reader] = await Promise.all([
      PublicKeyCredential.getClientCapabilities(),
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(),
    ]);
    return reader && capabilities['extension:prf'] === true;
  } catch {
    // an older browser
    return false;
  }
}

async function createKey(salt: string) {
  const name = 'Portfolio móvil';
  const created = (await navigator.credentials.create({
    publicKey: {
      challenge: random(32),
      rp: { name },
      user: { id: random(16), name, displayName: name },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'required',
        userVerification: 'required',
      },
      extensions: { prf: { eval: { first: bytes(salt) } } },
    },
  })) as PublicKeyCredential;
  const { prf } = created.getClientExtensionResults();
  if (!prf?.enabled && !prf?.results) throw new NoKeyError();
  const credential = text(new Uint8Array(created.rawId));
  // some phones do not give it yet, and have to be asked again
  return { credential, key: prf.results ? await importKey(prf.results.first) : await askKey(credential, salt) };
}

async function askKey(credential: string, salt: string): Promise<CryptoKey> {
  const answer = (await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      allowCredentials: [{ type: 'public-key', id: bytes(credential), transports: ['internal'] }],
      userVerification: 'required',
      extensions: { prf: { eval: { first: bytes(salt) } } },
    },
  })) as PublicKeyCredential;
  const output = answer.getClientExtensionResults().prf?.results?.first;
  if (!output) throw new NoKeyError();
  return importKey(output);
}

const importKey = (output: BufferSource) =>
  crypto.subtle.importKey('raw', output, 'AES-GCM', false, ['encrypt', 'decrypt']);

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const text = (value: Uint8Array) => btoa(String.fromCharCode(...value));
const bytes = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
