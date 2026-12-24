import { useEffect, useRef, useState } from 'react';
import { fetchEcbRates } from './data/ecb';
import { loadRates, storeRates, type Rates } from './data/storedRates';
import { fetchQuotes } from './data/yahoo';
import type { Period } from './domain/period';
import { quoteRequests, withQuotes, type Quotes } from './domain/quotes';
import {
  createConverter,
  ecbRequest,
  publishedUntil,
  requiredCurrencies,
  type Converter,
  type EcbRates,
} from './domain/rates';
import { DropboxError, type Dropbox } from './dropbox/files';
import type { PClient } from './format/client_pb';
import type { Draft } from './screens/AddMovement';
import { isEncrypted, openPortfolioFile, PortfolioFileError, type PortfolioFile } from './format/portfolioFile';
import { todayDay } from './ui/formatters';

export interface FileState {
  /** 'rates' when the file itself is up to date and only newer exchange rates are awaited */
  loading: boolean | 'rates';
  needsPassword?: boolean;
  error?: string;
  /** of the previous content while a new one is loading or could not be obtained; gone if it cannot be shown */
  data?: {
    /** with the prices of Yahoo, which are only to be shown: a save starts from the file itself */
    client: PClient;
    converter: Converter;
    /** set when the rates could not be updated: the day the ECB rates in use reach */
    ratesUntil?: number;
    /** the prices of Yahoo that could not be updated; undefined while they are awaited */
    unpriced?: { names: string[]; all: boolean };
  };
}

/** What a screen gets of the active file. */
export interface OpenFile {
  path: string;
  client: PClient;
  converter: Converter;
  dropbox: Dropbox;
  password(): string;
  reload(): void;
  /** Shows a newer version of the file, for instance the one just saved. */
  replace(file: PortfolioFile): void;
  /** the movement being added, kept in memory while the file or the screen changes */
  draft: Draft | undefined;
  setDraft(change: (draft: Draft | undefined) => Draft | undefined): void;
  /** for the screens' own requests to Dropbox */
  reportError(error: unknown): void;
}

/** What the home and the comparison get. */
export interface ScreenProps {
  file: OpenFile;
  /** shared by the screens, and kept when changing file or screen */
  period: Period;
  onPeriod(period: Period): void;
}

/** What is known of a file but not shown. Never leaves memory; the rates are also stored, apart. */
interface Slot {
  /** counts the operations, so that the answer of a superseded one is dropped */
  ticket: number;
  /** when it was last asked of Dropbox, in ms */
  asked: number;
  bytes?: Uint8Array;
  password?: string;
  locked?: boolean;
  rates?: Rates;
  /** how the latest request for rates ended; unset while the rates in use await one */
  update?: 'done' | 'failed';
  /** identifies the content on screen, which outlives a refresh that fails; unset when it is hidden */
  shown?: symbol;
  /** the prices obtained from Yahoo, by security */
  quotes: Map<string, Quotes>;
  /** how the latest request for them ended; unset while it is under way */
  unpriced?: { names: string[]; all: boolean };
}

/** An installed app stays open for days, so coming back to it refreshes the files, but not after a mere glance away. */
const STALE_AFTER_MS = 5 * 60_000;

const FILE_ERRORS: Record<PortfolioFileError['reason'], string> = {
  'wrong-password': 'Contraseña incorrecta',
  'unsupported-format':
    'Este fichero está en formato XML. En el escritorio guárdalo como binario, con o sin contraseña (menú Archivo > Guardar como).',
  'newer-version':
    'Este fichero lo ha guardado una versión más nueva del escritorio. Hay que actualizar Portfolio móvil.',
  'not-portfolio': 'No es un fichero de Portfolio Performance.',
};

function message(error: unknown): string {
  if (error instanceof PortfolioFileError) return FILE_ERRORS[error.reason];
  if (error instanceof DropboxError) {
    return error.kind === 'not-found' ? 'No se encuentra el fichero en Dropbox.' : error.message;
  }
  // the others raised while loading (rates, currencies) already speak to the user
  return (error as Error).message;
}

/** Downloads and unlocks the files of `paths`, and forgets those no longer in it. */
export function usePortfolioFiles({
  dropbox,
  paths,
  onError,
}: {
  dropbox: Dropbox;
  paths: string[];
  onError: (error: unknown) => void;
}) {
  const [states, setStates] = useState<Record<string, FileState>>({});
  const slots = useRef(new Map<string, Slot>());
  /** the passwords kept behind the fingerprint, once it has been given */
  const kept = useRef<string[]>([]);
  // apart from the slots: a movement outlives its file being closed, for instance when the session expires
  const [drafts, setDrafts] = useState<Record<string, Draft | undefined>>({});

  const patch = (path: string, change: Partial<FileState>) =>
    setStates((all) => ({ ...all, [path]: { ...(all[path] ?? { loading: false }), ...change } }));

  /** Starts an operation on a file; the returned check tells whether it is still the latest one. */
  function start(path: string, slot: Slot) {
    const ticket = ++slot.ticket;
    return () => slots.current.get(path) === slot && slot.ticket === ticket;
  }

  /**
   * Shows the file with rates already downloaded, if they cover it, while new ones are requested. With `reuse`, after
   * a save, the ones in memory are enough if they were updated; otherwise those are the stored ones.
   */
  async function show(path: string, latest: () => boolean, file: PortfolioFile, reuse = false) {
    const slot = slots.current.get(path)!;
    const { client } = file;
    const { currencies, essential } = ecbRequest(client);
    const covers = (rates: Rates) => currencies.every((currency) => rates.asked.includes(currency));
    // those in memory are never older than the stored ones, which a full storage leaves behind
    const old = reuse || (slot.rates && covers(slot.rates)) ? slot.rates : loadRates(path);
    /** Always from this content, whose own exchange rates may have changed. Fails if it cannot be valued. */
    const convert = (ecb: EcbRates, { securities } = client) => {
      const converter = createConverter(ecb, client.baseCurrency, securities);
      // whether there is a rate does not depend on the day
      for (const currency of requiredCurrencies(client).needed) converter.rate(0, currency);
      return converter;
    };
    let fallback: EcbRates | undefined;
    try {
      if (old && convert(old.ecb)) fallback = old.ecb;
    } catch {
      // the old rates do not cover the new content
    }
    // a file that needs no ECB rate has nothing to update
    const covered = !!fallback && currencies.length > 0 && covers(old!);
    const shown = (slot.shown = Symbol());
    // shown again when the prices arrive, before or after the rates
    let render = () => {};
    const done = (ecb: EcbRates, ratesUntil?: number, loading: FileState['loading'] = false) => {
      render = () => {
        const priced = withQuotes(client, slot.quotes);
        const converter = convert(ecb, priced);
        patch(path, { data: { client: priced, converter, ratesUntil, unpriced: slot.unpriced } });
      };
      patch(path, { loading });
      render();
    };
    const showOld = (loading?: FileState['loading']) =>
      done(fallback!, slot.update === 'failed' ? publishedUntil(old!.ecb) : undefined, loading);

    // after a save the prices are still good, unless it overtook the request for them
    if (!reuse || !slot.unpriced) {
      slot.unpriced = undefined;
      const requests = quoteRequests(client, todayDay());
      const updated = (quotes: Map<string, Quotes>) => {
        for (const [uuid, own] of quotes) slot.quotes.set(uuid, own);
        const names = requests.filter(({ uuid }) => !quotes.has(uuid)).map(({ name }) => name);
        slot.unpriced = { names, all: quotes.size === 0 };
      };
      if (requests.length === 0) updated(new Map());
      else {
        void fetchQuotes(requests, todayDay()).then((quotes) => {
          if (slots.current.get(path) !== slot || slot.shown !== shown) return;
          updated(quotes);
          render();
        });
      }
    }

    patch(path, { needsPassword: false, error: undefined });
    if (covered && reuse && slot.update === 'done') return showOld();
    if (covered) {
      // so that a save in the meantime has them
      slot.rates = old;
      showOld('rates');
    } else patch(path, { loading: true });

    try {
      let ecb: EcbRates | undefined;
      try {
        ecb = await fetchEcbRates(currencies);
      } catch (error) {
        if (essential || covered) throw error;
      }
      if (!latest()) return;
      // fails here, before anything is stored, if it cannot be valued
      convert(ecb ?? {});
      slot.update = ecb ? 'done' : 'failed';
      if (ecb) {
        slot.rates = { ecb, asked: currencies };
        if (currencies.length) storeRates(path, slot.rates);
      }
      done(ecb ?? {});
    } catch (error) {
      if (!latest()) return;
      slot.update = 'failed';
      // after a save, rates that miss a currency value it worse, but hiding what has just been saved is worse still
      if (fallback && (covered || reuse)) showOld();
      else patch(path, { loading: false, error: message(error), data: undefined });
    }
  }

  /** Without a typed password, tries the ones already known and asks only if none opens the file. */
  async function decrypt(path: string, slot: Slot, latest: () => boolean, typed?: string, onOpened?: () => void) {
    // a file without password must neither take one nor make one known
    const encrypted = isEncrypted(slot.bytes!);
    if (!encrypted) slot.password = undefined;
    const tried = new Set<string>();
    for (;;) {
      // read again on every round: another file may have been unlocked meanwhile
      const known = [slot.password, ...[...slots.current.values()].map((other) => other.password), ...kept.current, ''];
      const candidates = !encrypted ? [''] : typed === undefined ? known : [typed];
      const password = candidates.find(
        (candidate): candidate is string => candidate !== undefined && !tried.has(candidate),
      );
      if (password === undefined) break;
      tried.add(password);

      let file: PortfolioFile | undefined;
      let failure: unknown;
      try {
        file = await openPortfolioFile(slot.bytes!, password);
      } catch (error) {
        failure = error;
      }
      if (!latest()) return;

      const reason = failure instanceof PortfolioFileError ? failure.reason : undefined;
      if (reason === 'wrong-password') continue;
      slot.locked = false;
      // any other complaint about the content comes after the password has opened it
      if (encrypted && (file || reason === 'unsupported-format' || reason === 'newer-version')) {
        slot.password = password;
        onOpened?.();
        unlockOthers();
      }
      if (file) await show(path, latest, file);
      else {
        slot.shown = undefined;
        const error = reason ? FILE_ERRORS[reason] : 'No se ha podido abrir el fichero.';
        patch(path, { loading: false, needsPassword: false, error, data: undefined });
      }
      return;
    }

    slot.locked = true;
    slot.shown = undefined;
    slot.password = undefined;
    patch(path, {
      loading: false,
      needsPassword: true,
      data: undefined,
      ...(typed !== undefined
        ? { error: FILE_ERRORS['wrong-password'] }
        : kept.current.length > 0 && { error: 'Ninguna contraseña guardada abre este fichero. Escríbela.' }),
    });
  }

  function unlockOthers() {
    for (const [path, slot] of slots.current) {
      if (slot.locked) void decrypt(path, slot, start(path, slot));
    }
  }

  async function load(path: string) {
    const slot: Slot = slots.current.get(path) ?? { ticket: 0, asked: 0, quotes: new Map() };
    slots.current.set(path, slot);
    slot.asked = Date.now();
    const latest = start(path, slot);
    slot.locked = false;
    patch(path, { loading: true, needsPassword: false, error: undefined });
    try {
      const { bytes } = await dropbox.download(path);
      if (!latest()) return;
      slot.bytes = bytes;
    } catch (error) {
      if (!latest()) return;
      patch(path, { loading: false, error: message(error) });
      onError(error);
      return;
    }
    await decrypt(path, slot, latest);
  }

  useEffect(() => {
    for (const path of slots.current.keys()) {
      if (paths.includes(path)) continue;
      slots.current.delete(path);
      setStates(({ [path]: _, ...rest }) => rest);
    }
    for (const path of paths) {
      if (!slots.current.has(path)) void load(path);
    }
  }, [paths.join('\n')]);

  useEffect(() => {
    function refresh() {
      if (document.visibilityState !== 'visible') return;
      for (const [path, slot] of slots.current) {
        // a locked one has nothing to refresh, and its password may be half typed
        if (!slot.locked && Date.now() - slot.asked >= STALE_AFTER_MS) void load(path);
      }
    }
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  });

  return {
    state: (path: string): FileState => states[path] ?? { loading: true },

    /** `onOpened` is called as soon as the password proves to be the right one. */
    unlock(path: string, password: string, onOpened?: () => void) {
      const slot = slots.current.get(path)!;
      const latest = start(path, slot);
      slot.locked = false;
      patch(path, { loading: true, error: undefined });
      void decrypt(path, slot, latest, password, onOpened);
    },

    /** Tries these passwords on all the files that wait for one, now and later. */
    unlockAll(passwords: string[]) {
      kept.current = passwords;
      unlockOthers();
    },

    reload: (path: string) => void load(path),

    /** What outlives the files being closed. */
    forget() {
      kept.current = [];
      setDrafts({});
    },

    /** Whether a movement of any file is on its way to Dropbox. */
    saving: Object.values(drafts).some((draft) => draft?.pending?.saving),

    /** Whether the latest movement was saved and nothing has been typed since, also while the file is not shown. */
    saved: (path: string) => !!drafts[path]?.saved,

    open(path: string): OpenFile | undefined {
      const data = states[path]?.data;
      if (!data) return undefined;
      return {
        path,
        ...data,
        dropbox,
        password: () => slots.current.get(path)!.password ?? '',
        reload: () => void load(path),
        replace(file) {
          const slot = slots.current.get(path);
          if (slot) void show(path, start(path, slot), file, true);
        },
        draft: drafts[path],
        setDraft: (change) => setDrafts((all) => ({ ...all, [path]: change(all[path]) })),
        reportError: onError,
      };
    },
  };
}
