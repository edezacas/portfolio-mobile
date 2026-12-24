import { vi } from 'vitest';

/** Plays the phone's fingerprint reader and the passkeys it keeps, which outlive the app being closed. */
export function fakeFingerprint({ prf = true, atCreate = true, available = true } = {}) {
  const fake = {
    /** what the user does when asked for the fingerprint */
    accept: true,
    asked: [] as ('create' | 'get')[],
    passkeys: new Map<string, Uint8Array>(),
  };
  const hex = (id: BufferSource) => Array.from(new Uint8Array(id as ArrayBuffer), (byte) => byte.toString(16)).join();

  async function answer(id: string, first: BufferSource, evaluate: boolean) {
    const secret = fake.passkeys.get(id)!;
    const output = await crypto.subtle.digest('SHA-256', new Uint8Array([...secret, ...new Uint8Array(first as ArrayBuffer)]));
    return {
      rawId: Uint8Array.from(id.split(',').map((byte) => parseInt(byte, 16))).buffer,
      getClientExtensionResults: () => ({
        prf: { enabled: prf, ...(prf && evaluate && { results: { first: output } }) },
      }),
    };
  }
  function ask(kind: 'create' | 'get') {
    fake.asked.push(kind);
    if (!fake.accept) throw new DOMException('cancelled', 'NotAllowedError');
  }

  const credentials = {
    async create({ publicKey }: CredentialCreationOptions) {
      ask('create');
      const id = hex(crypto.getRandomValues(new Uint8Array(16)));
      fake.passkeys.set(id, crypto.getRandomValues(new Uint8Array(32)));
      return answer(id, publicKey!.extensions!.prf!.eval!.first, atCreate);
    },
    async get({ publicKey }: CredentialRequestOptions) {
      ask('get');
      const id = hex(publicKey!.allowCredentials![0]!.id);
      if (!fake.passkeys.has(id)) throw new DOMException('unknown', 'NotAllowedError');
      return answer(id, publicKey!.extensions!.prf!.eval!.first, true);
    },
  };
  vi.stubGlobal('navigator', Object.create(navigator, { credentials: { value: credentials } }));
  vi.stubGlobal('PublicKeyCredential', {
    getClientCapabilities: async () => ({ 'extension:prf': available }),
    isUserVerifyingPlatformAuthenticatorAvailable: async () => available,
  });
  return fake;
}
