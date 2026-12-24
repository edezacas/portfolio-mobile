import { ConflictError, type Dropbox } from '../dropbox/files';
import type { PClient, PTransaction } from '../format/client_pb';
import { appendTransaction, openPortfolioFile, type PortfolioFile } from '../format/portfolioFile';

const MAX_UPLOADS = 3;

const REFERENCES = {
  portfolio: { list: 'portfolios', message: 'La cartera ya no existe en el fichero' },
  account: { list: 'accounts', message: 'La cuenta ya no existe en el fichero' },
  security: { list: 'securities', message: 'El valor ya no existe en el fichero' },
} as const;

export class MissingReferenceError extends Error {
  constructor(readonly reference: keyof typeof REFERENCES) {
    super(REFERENCES[reference].message);
    this.name = 'MissingReferenceError';
  }
}

/**
 * Appends the movement to the current version of the file, never over a newer one.
 * Saving the same movement again is safe: it is recognised by its uuid.
 */
export async function saveTransaction({
  dropbox,
  path,
  password,
  transaction,
}: {
  dropbox: Dropbox;
  path: string;
  password: string;
  transaction: PTransaction;
}): Promise<{ file: PortfolioFile; rev: string }> {
  for (let uploads = 1; ; uploads++) {
    const { bytes, rev } = await dropbox.download(path);
    const file = await openPortfolioFile(bytes, password);
    if (contains(file.client, transaction)) return { file, rev };
    checkReferences(file.client, transaction);

    const appended = await appendTransaction(file, transaction);
    const reopened = await openPortfolioFile(appended.bytes, password);
    if (
      reopened.client.transactions.length !== file.client.transactions.length + 1 ||
      !contains(reopened.client, transaction)
    ) {
      throw new Error('No se ha podido guardar el movimiento: el fichero resultante no es correcto');
    }

    try {
      return { file: reopened, rev: (await dropbox.upload(path, rev, appended.bytes)).rev };
    } catch (error) {
      if (!(error instanceof ConflictError) || uploads === MAX_UPLOADS) throw error;
    }
  }
}

const contains = (client: PClient, { uuid }: PTransaction) => client.transactions.some((other) => other.uuid === uuid);

function checkReferences(client: PClient, transaction: PTransaction) {
  for (const reference of ['portfolio', 'account', 'security'] as const) {
    const uuid = transaction[reference];
    if (uuid && !client[REFERENCES[reference].list].some((candidate) => candidate.uuid === uuid)) {
      throw new MissingReferenceError(reference);
    }
  }
}
