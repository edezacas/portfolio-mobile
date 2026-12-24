// @vitest-environment jsdom
import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { PClientSchema, PTransaction_Type as Type, PTransactionSchema, type PClient } from '../format/client_pb';
import { openPortfolioFile } from '../format/portfolioFile';
import { encryptPortfolio, fakeDropbox, fixture, PASSWORD, storeConnection, type Call } from '../testing/fakeDropbox';

const FILE = '/Otros/ibkr.portfolio';
const OTHER = '/Otros/copia.portfolio';
const multi = () => ({ [FILE]: fixture('multi.portfolio') });
const user = userEvent.setup();

beforeEach(() => {
  vi.stubEnv('VITE_DROPBOX_APP_KEY', 'key-1');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2025, 11, 24, 12));
});

const WAIT = { timeout: 4000 };
const button = (name: string) => screen.findByRole('button', { name }, WAIT);
const click = async (name: string) => user.click(await button(name));
const see = (text: string | RegExp) => screen.findByText(text, undefined, WAIT);
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const value = (label: string) => field(label).value;
const selected = (label: string) => screen.getByLabelText<HTMLSelectElement>(label).selectedOptions[0]!.textContent;
const type = async (label: string, text: string) => {
  await user.clear(field(label));
  if (text) await user.type(field(label), text);
};
const choose = (label: string, option: string) => user.selectOptions(field(label), option);
const date = (day: string) => fireEvent.change(field('Fecha'), { target: { value: day } });
const text = (element: Element) => element.textContent!.replace(/\s/g, ' ');
const preview = () => text(screen.getByRole('region', { name: 'Total' }));
const summary = async () =>
  Object.fromEntries(
    [...(await screen.findByRole('region', { name: 'Resumen' })).querySelectorAll('dt')].map((term) => [
      text(term),
      text(term.nextElementSibling!),
    ]),
  );

async function pick(security: string) {
  const change = screen.queryByRole('button', { name: 'Cambiar valor' });
  if (change) await user.click(change);
  await user.click(screen.getByRole('button', { name: security }));
}

async function unlock() {
  await user.type(await screen.findByLabelText('Contraseña', undefined, WAIT), PASSWORD);
  await click('Abrir');
}

async function openForm(files: Record<string, Uint8Array> = multi()) {
  const fake = fakeDropbox(files);
  storeConnection(...Object.keys(files));
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  await unlock();
  await click('Añadir');
  await screen.findByRole('button', { name: 'Revisar' }, WAIT);
  return fake;
}

/** A purchase of 10 Alpha SE at 100 with a fee of 5, up to the summary. */
async function reviewPurchase() {
  await pick('Alpha SE');
  await type('Participaciones', '10');
  await type('Precio (EUR)', '100');
  await type('Comisión (EUR)', '5');
  await click('Revisar');
}

const saved = () => see('Movimiento guardado');
const isUpload = (call: Call) => call.url.endsWith('/upload');
const offline = () => Promise.reject<Response>(new TypeError('Failed to fetch'));

async function contents(bytes: Uint8Array) {
  return (await openPortfolioFile(bytes, PASSWORD)).client;
}
const original = () => contents(fixture('multi.portfolio'));
/** What the file in Dropbox has beyond the fixture. */
async function added(bytes: Uint8Array) {
  const known = new Set((await original()).transactions.map((t) => t.uuid));
  return (await contents(bytes)).transactions.filter((t) => !known.has(t.uuid));
}

/** The desktop saves a new version with whatever `change` does to the client. */
async function desktopVersion(change: (client: PClient) => void) {
  const client = await original();
  change(client);
  return encryptPortfolio(client, PASSWORD);
}
const deposit = (uuid: string) =>
  create(PTransactionSchema, {
    uuid,
    type: Type.DEPOSIT,
    account: '00000000-0000-0000-0000-000000000007',
    currencyCode: 'EUR',
    amount: 100n,
    date: timestampFromDate(new Date('2025-12-01T00:00Z')),
  });

/** Leaves the panel, if it is open. */
const close = async () => {
  const cross = screen.queryByRole('button', { name: 'Cerrar' });
  if (cross) await user.click(cross);
};
const switchTo = (name: string) => user.selectOptions(screen.getByLabelText('Fichero'), name);

const holdingsOfBrokerA = async () => {
  await close();
  return text(await screen.findByRole('region', { name: /Broker A/ }, WAIT));
};

function gate() {
  let release!: () => void;
  const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
  return { held, release: () => act(async () => release()) };
}

/** The fixture with securities and an account that the ECB has no rates for, or has under another code. */
const withCurrencies = () =>
  desktopVersion((client) => {
    client.securities.push(
      ...create(PClientSchema, {
        securities: [
          { uuid: 'twd', name: 'Taiwan', currencyCode: 'TWD' },
          { uuid: 'gbx', name: 'Peniques', currencyCode: 'GBX' },
        ],
      }).securities,
    );
    client.accounts.push(...create(PClientSchema, { accounts: [{ uuid: 'thb', name: 'Siam', currencyCode: 'THB' }] }).accounts);
  });

const ecbCalls = (fake: { calls: Call[] }) => fake.calls.filter((call) => call.url.includes('ecb.europa.eu'));
const reviewable = () => !screen.getByRole<HTMLButtonElement>('button', { name: 'Revisar' }).disabled;

describe('a currency without exchange rates', () => {
  const message = (currency: string) => `No hay tipo de cambio para ${currency}: añade este movimiento en el escritorio.`;

  it('cannot be added to the file, neither as the security nor as the account', async () => {
    await openForm({ [FILE]: await withCurrencies() });
    await pick('Taiwan');
    screen.getByText(message('TWD'));
    expect(reviewable()).toBe(false);

    // GBX is valued with the rates of the pound
    await pick('Peniques');
    expect(screen.queryByText(/No hay tipo de cambio/)).toBeNull();
    expect(reviewable()).toBe(true);

    await pick('Alpha SE');
    expect(reviewable()).toBe(true);
    await choose('Cuenta', 'Siam (THB)');
    screen.getByText(message('THB'));
    expect(reviewable()).toBe(false);
  });

  it('can be added when the file has its rates', async () => {
    await openForm({
      [FILE]: await desktopVersion((client) => {
        client.securities.push(
          ...create(PClientSchema, {
            securities: [
              { uuid: 'twd', name: 'Taiwan', currencyCode: 'TWD' },
              { uuid: 'fx', name: 'USD/TWD', currencyCode: 'USD', targetCurrencyCode: 'TWD', prices: [{ date: 20000n, close: 3_200_000_000n }] },
            ],
          }).securities,
        );
      }),
    });
    await pick('Taiwan');
    expect(screen.queryByText(/No hay tipo de cambio/)).toBeNull();
    expect(reviewable()).toBe(true);
    expect(value('1 TWD = ? EUR')).not.toBe('');
  });

  it('keeps the loaded rates after saving a movement', async () => {
    const fake = await openForm({ [FILE]: await withCurrencies() });
    await pick('Peniques');
    await type('Participaciones', '1');
    await type('Precio (GBX)', '100');
    await click('Revisar');
    const before = ecbCalls(fake).length;
    await click('Guardar');
    await saved();
    expect(ecbCalls(fake)).toHaveLength(before);
    expect(await holdingsOfBrokerA()).toContain('Peniques');
  });

  it('is not taken as covered when the file starts to need it', async () => {
    const fake = await openForm({ [FILE]: await withCurrencies() });
    await reviewPurchase();
    // meanwhile the desktop buys the security that nothing had
    const client = await contents(fake.files[FILE]!);
    client.transactions.push(
      create(PTransactionSchema, {
        uuid: 'delivery',
        type: Type.INBOUND_DELIVERY,
        portfolio: client.portfolios[0]!.uuid,
        security: 'twd',
        currencyCode: 'EUR',
        amount: 100n,
        shares: 100_000_000n,
        date: timestampFromDate(new Date('2025-12-01T00:00Z')),
      }),
    );
    fake.files[FILE] = await encryptPortfolio(client, PASSWORD);
    await click('Guardar');

    await see('No hay tipo de cambio para TWD');
    // saved, and nothing that invites to save again
    expect(screen.getByRole('main').textContent).toBe('Movimiento guardadoNo hay tipo de cambio para TWDReintentar');
    expect(fake.uploads()).toHaveLength(1);

    // the desktop saves a rate for the currency
    const fixed = await contents(fake.files[FILE]!);
    fixed.securities.push(
      ...create(PClientSchema, {
        securities: [
          { uuid: 'fx', name: 'USD/TWD', currencyCode: 'USD', targetCurrencyCode: 'TWD', prices: [{ date: 20000n, close: 3_200_000_000n }] },
        ],
      }).securities,
    );
    fake.files[FILE] = await encryptPortfolio(fixed, PASSWORD);
    await click('Reintentar');
    expect(await holdingsOfBrokerA()).toContain('18,34567891');
    await click('Añadir');
    await saved();
    screen.getByRole('button', { name: 'Revisar' });
    expect(screen.queryByRole('button', { name: 'Guardar' })).toBeNull();
  });
});

describe('adding a movement', () => {
  it('starts with the file, the first portfolio, its reference account and today', async () => {
    await openForm();
    screen.getByText('ibkr.portfolio');
    expect(field('Compra').checked).toBe(true);
    expect(selected('Cartera')).toBe('Broker A');
    expect(selected('Cuenta')).toBe('Cuenta EUR (EUR)');
    expect(value('Fecha')).toBe('2025-12-24');
    expect(field('Fecha').max).toBe('2025-12-24');
    for (const label of ['Participaciones', 'Precio', 'Comisión', 'Impuestos']) {
      expect(screen.getByLabelText(new RegExp(`^${label}`)).getAttribute('inputmode')).toBe('decimal');
    }
    expect(screen.queryByLabelText(/= \?/)).toBeNull();
  });

  it('saves a purchase in the file and shows it without downloading again', async () => {
    const fake = await openForm();
    await pick('Alpha SE');
    expect(value('Precio (EUR)')).toBe('101,85185139');
    await type('Participaciones', '10');
    await type('Precio (EUR)', '100.00');
    expect(preview()).toContain('1.000,00 €');
    await type('Comisión (EUR)', '5');
    await type('Impuestos (EUR)', '2,5');
    expect(preview()).toContain('Importe bruto1.000,00 €');
    expect(preview()).toContain('Comisión5,00 €');
    expect(preview()).toContain('Impuestos2,50 €');
    expect(preview()).toContain('Total1.007,50 €');
    await click('Revisar');

    expect(await summary()).toEqual({
      Fichero: 'ibkr.portfolio',
      Tipo: 'Compra',
      Cartera: 'Broker A',
      Valor: 'Alpha SE',
      Participaciones: '10',
      Precio: '100,00 €',
      Total: '1.007,50 €',
      Cuenta: 'Cuenta EUR',
      Fecha: '24/12/2025',
    });
    screen.getByText(
      'Cierra este fichero en el escritorio antes de guardar: si lo tienes abierto y lo guardas allí, se perderá este movimiento.',
    );
    expect(fake.uploads()).toHaveLength(0);
    await click('Guardar');
    await saved();

    const [transaction, ...rest] = await added(fake.files[FILE]!);
    expect(rest).toEqual([]);
    expect(transaction).toMatchObject({ type: Type.PURCHASE, amount: 100_750n, shares: 1_000_000_000n });
    expect(value('Participaciones')).toBe('');
    expect(value('Comisión (EUR)')).toBe('');
    screen.getByRole('searchbox', { name: 'Valor' });

    const downloads = fake.downloads(FILE).length;
    expect(await holdingsOfBrokerA()).toContain('18,34567891');
    expect(fake.downloads(FILE)).toHaveLength(downloads);
  });

  it('saves in a file without password next to an encrypted one, asking for one password only', async () => {
    const plain = '/Otros/plano.portfolio';
    const fake = fakeDropbox({ ...multi(), [plain]: fixture('basic-plain.portfolio') });
    storeConnection(FILE, plain);
    vi.setSystemTime(new Date(2026, 1, 10, 12));
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await unlock();
    await user.selectOptions(await screen.findByLabelText('Fichero'), 'plano');
    await click('Añadir');
    await screen.findByRole('button', { name: 'Revisar' }, WAIT);
    expect(screen.queryByLabelText('Contraseña')).toBeNull();

    await pick('ACME');
    await type('Participaciones', '2');
    await type('Precio (EUR)', '100');
    await click('Revisar');
    await click('Guardar');
    await saved();

    // still the zip of the desktop, not its encrypted container
    expect([...fake.files[plain]!.subarray(0, 4)]).toEqual([0x50, 0x4b, 3, 4]);
    const { transactions } = (await openPortfolioFile(fake.files[plain]!)).client;
    expect(transactions).toHaveLength(3);
    expect(transactions[2]).toMatchObject({ type: Type.PURCHASE, amount: 20_000n, shares: 200_000_000n });
    expect(fake.uploads().map((call) => call.path)).toEqual([plain]);
  });

  it('saves a sale, saying how many shares there are and warning when selling more', async () => {
    const fake = await openForm();
    await user.click(field('Venta'));
    await pick('Alpha SE');
    screen.getByText('Tienes 8,34567891 participaciones');
    await type('Participaciones', '8,34567891');
    expect(screen.queryByText(/más participaciones de las que tienes/)).toBeNull();
    await type('Participaciones', '9');
    screen.getByText(/más participaciones de las que tienes/);
    await type('Precio (EUR)', '100');
    await type('Comisión (EUR)', '5');
    expect(preview()).toContain('Total895,00 €');
    await click('Revisar');
    expect(await summary()).toMatchObject({ Tipo: 'Venta', Total: '895,00 €' });
    screen.getByText(/más participaciones de las que tienes/);
    await click('Guardar');
    await saved();
    expect(await added(fake.files[FILE]!)).toMatchObject([
      { type: Type.SALE, amount: 89_500n, shares: 900_000_000n },
    ]);
  });

  it('counts the shares of the chosen portfolio on the chosen day', async () => {
    await openForm();
    await user.click(field('Venta'));
    await choose('Cartera', 'Broker B');
    await pick('Alpha SE');
    screen.getByText('Tienes 3 participaciones');
    date('2024-01-02');
    screen.getByText('Tienes 0 participaciones');
  });

  it('fills price and rate, and keeps them up to date until they are typed', async () => {
    await openForm();
    await pick('Beta Inc');
    expect(value('Precio (USD)')).toBe('63,98765432');
    expect(value('1 USD = ? EUR')).toBe('0,9213193293');
    date('2025-12-08');
    expect(value('Precio (USD)')).toBe('56,26676332');
    expect(value('1 USD = ? EUR')).toBe('0,9606147935');

    await type('Precio (USD)', '60');
    await type('1 USD = ? EUR', '0,9');
    date('2025-12-24');
    await choose('Cartera', 'Sin posiciones');
    expect(value('Precio (USD)')).toBe('60');
    expect(value('1 USD = ? EUR')).toBe('0,9');

    // another security: both are its own
    await pick('Alpha SE');
    expect(value('Precio (EUR)')).toBe('101,85185139');
    await pick('Beta Inc');
    expect(value('Precio (USD)')).toBe('63,98765432');
    expect(value('1 USD = ? EUR')).toBe('0,9213193293');
  });

  it('replaces a typed rate only when the currency of the account changes', async () => {
    await openForm();
    await pick('Gamma plc');
    await type('Precio (GBX)', '1000');
    await type('1 GBX = ? EUR', '0,01');
    // same currency, through another portfolio or account
    await choose('Cartera', 'Sin posiciones');
    await choose('Cuenta', 'Cuenta vacía (EUR)');
    expect(value('1 GBX = ? EUR')).toBe('0,01');
    await choose('Cuenta', 'Cuenta USD (USD)');
    expect(value('1 GBX = ? USD')).toBe('0,0129739421');
    expect(value('Precio (GBX)')).toBe('1000');

    await type('1 GBX = ? USD', '0,02');
    // Broker B's reference account is in dollars too, Broker A's is not
    await choose('Cartera', 'Broker B');
    expect(value('1 GBX = ? USD')).toBe('0,02');
    await choose('Cartera', 'Broker A');
    expect(selected('Cuenta')).toBe('Cuenta EUR (EUR)');
    expect(value('1 GBX = ? EUR')).toBe('0,0119531437');
    expect(value('Precio (GBX)')).toBe('1000');
  });

  it('asks for the rate when the account has another currency and totals in that currency', async () => {
    const fake = await openForm();
    await pick('Alpha SE');
    expect(screen.queryByLabelText(/= \?/)).toBeNull();
    await choose('Cuenta', 'Cuenta USD (USD)');
    expect(value('1 EUR = ? USD')).toBe('1,0854');
    await type('Participaciones', '2');
    await type('Precio (EUR)', '100');
    await type('1 EUR = ? USD', '1,5');
    await type('Comisión (USD)', '1');
    expect(preview()).toContain('Importe bruto200,00 €');
    expect(preview()).toContain('En la moneda de la cuenta300,00 US$');
    expect(preview()).toContain('Total301,00 US$');
    await click('Revisar');
    expect(await summary()).toMatchObject({ Precio: '100,00 €', Total: '301,00 US$', Cuenta: 'Cuenta USD' });
    await click('Guardar');
    await saved();
    expect(await added(fake.files[FILE]!)).toMatchObject([{ amount: 30_100n, currencyCode: 'USD' }]);
  });

  it('hides the portfolio selector with a single portfolio and offers no retired ones', async () => {
    const bytes = await desktopVersion((client) => {
      for (const portfolio of client.portfolios.slice(1)) portfolio.isRetired = true;
      client.accounts[2]!.isRetired = true;
      client.securities[0]!.isRetired = true;
    });
    await openForm({ [FILE]: bytes });
    expect(screen.queryByLabelText('Cartera')).toBeNull();
    expect([...field('Cuenta').querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Cuenta EUR (EUR)',
      'Cuenta USD (USD)',
    ]);
    expect(screen.queryByRole('button', { name: 'Alpha SE' })).toBeNull();
  });

  it('searches the securities that can be traded and tells what to do when one is missing', async () => {
    await openForm();
    screen.getByText('¿No está el valor? Créalo primero en el escritorio.');
    // the index has no currency
    expect(screen.queryByRole('button', { name: 'Índice' })).toBeNull();
    await user.type(screen.getByRole('searchbox', { name: 'Valor' }), 'BÉTA');
    screen.getByRole('button', { name: 'Beta Inc' });
    expect(screen.queryByRole('button', { name: 'Alpha SE' })).toBeNull();
    await user.type(screen.getByRole('searchbox', { name: 'Valor' }), 'zzz');
    screen.getByText('¿No está el valor? Créalo primero en el escritorio.');
  });

  it('says what is wrong instead of going to the summary', async () => {
    await openForm();
    await click('Revisar');
    let errors = text(screen.getByRole('alert'));
    expect(errors).toContain('Elige el valor');
    expect(errors).toContain('Indica las participaciones');
    expect(errors).toContain('Indica el precio');
    expect(errors).not.toContain('comisión');

    await pick('Alpha SE');
    await type('Participaciones', '1.000,5');
    await type('Precio (EUR)', '0');
    await type('Comisión (EUR)', 'x');
    await type('Impuestos (EUR)', '1,234');
    date('2025-12-25');
    await click('Revisar');
    errors = text(screen.getByRole('alert'));
    expect(errors).toContain('La fecha no puede ser futura');
    expect(errors).toContain('Participaciones: escribe un número, sin separador de miles');
    expect(errors).toContain('El precio debe ser mayor que cero');
    expect(errors).toContain('Comisión: escribe un número, sin separador de miles');
    expect(errors).toContain('Los impuestos tienen demasiados decimales');
    expect(screen.queryByRole('region', { name: 'Resumen' })).toBeNull();
    expect(value('Participaciones')).toBe('1.000,5');
  });

  it('keeps the other version’s movement when the file has changed meanwhile', async () => {
    const fake = await openForm();
    await reviewPurchase();
    const theirs = await desktopVersion((client) => client.transactions.push(deposit('theirs')));
    fake.intercept = (call) => {
      if (isUpload(call)) {
        fake.files[FILE] = theirs;
        fake.intercept = undefined;
      }
      return undefined;
    };
    await click('Guardar');
    await saved();
    expect((await added(fake.files[FILE]!)).map((t) => t.type)).toEqual([Type.DEPOSIT, Type.PURCHASE]);
  });

  it('keeps the movement after three conflicts, and builds another one only after editing', async () => {
    const fake = await openForm();
    await reviewPurchase();
    let rejected = true;
    fake.intercept = (call) =>
      rejected && isUpload(call)
        ? Response.json({ error_summary: 'path/conflict/file/.' }, { status: 409 })
        : undefined;
    await click('Guardar');
    await see(/No se ha guardado: el fichero ha cambiado/);
    expect(fake.uploads()).toHaveLength(3);
    const [first] = await added(fake.uploads()[0]!.bytes!);

    await click('Guardar');
    await waitFor(() => expect(fake.uploads()).toHaveLength(6), WAIT);
    expect((await added(fake.uploads()[3]!.bytes!))[0]!.uuid).toBe(first!.uuid);

    await click('Editar');
    expect(value('Participaciones')).toBe('10');
    expect(value('Precio (EUR)')).toBe('100');
    expect(value('Comisión (EUR)')).toBe('5');
    rejected = false;
    await click('Revisar');
    await click('Guardar');
    await saved();
    const [last, ...rest] = await added(fake.files[FILE]!);
    expect(rest).toEqual([]);
    expect(last!.uuid).not.toBe(first!.uuid);
  });

  it('says that a reference was deleted in the desktop', async () => {
    const fake = await openForm();
    await reviewPurchase();
    fake.files[FILE] = await desktopVersion((client) => client.securities.splice(0, 1));
    await click('Guardar');
    await see('El valor ya no existe en el fichero. No se ha guardado.');
    expect(fake.uploads()).toHaveLength(0);
    await click('Editar');
    expect(value('Participaciones')).toBe('10');
  });

  it('leaves one movement when the answer to a save gets lost and it is retried', async () => {
    const fake = await openForm();
    await reviewPurchase();
    fake.intercept = (call) => {
      if (!isUpload(call)) return undefined;
      fake.files[FILE] = call.bytes!;
      return offline();
    };
    await click('Guardar');
    await see('No hay conexión con Dropbox');
    screen.getByText('Comprueba en la cartera si llegó a guardarse');
    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();
    fake.intercept = undefined;
    await click('Guardar');
    await saved();
    expect(await added(fake.files[FILE]!)).toHaveLength(1);
    expect(await holdingsOfBrokerA()).toContain('18,34567891');
  });

  it.each([
    ['a server error', () => new Response('', { status: 500 }), 'Dropbox ha devuelto un error (500)'],
    ['no connection', offline, 'No hay conexión con Dropbox'],
  ])('does not know whether it was saved after %s', async (_, answer, message) => {
    const fake = await openForm();
    await reviewPurchase();
    fake.intercept = (call) => (isUpload(call) ? answer() : undefined);
    await click('Guardar');
    await see(message);
    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();

    // a retry that cannot look into the file settles nothing
    fake.intercept = () => Response.json({ error_summary: 'path/not_found/.' }, { status: 409 });
    await click('Guardar');
    await see('No se encuentra en Dropbox');
    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();
    screen.getByText('Comprueba en la cartera si llegó a guardarse');
  });

  it('knows that it was not saved once a retry has read the file', async () => {
    const fake = await openForm();
    await reviewPurchase();
    fake.intercept = (call) => (isUpload(call) ? offline() : undefined);
    await click('Guardar');
    await see('No hay conexión con Dropbox');
    fake.intercept = (call) =>
      isUpload(call) ? Response.json({ error_summary: 'path/conflict/file/.' }, { status: 409 }) : undefined;
    await click('Guardar');
    await see(/No se ha guardado/);
    screen.getByRole('button', { name: 'Editar' });
  });

  it('discards a movement of unknown outcome and reads the file again to check it', async () => {
    const fake = await openForm();
    await reviewPurchase();
    fake.intercept = (call) => {
      if (!isUpload(call)) return undefined;
      fake.files[FILE] = call.bytes!;
      return offline();
    };
    await click('Guardar');
    await see('No hay conexión con Dropbox');
    fake.intercept = undefined;
    await click('Descartar');
    // the holdings are in sight, to check it
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(async () => expect(await holdingsOfBrokerA()).toContain('18,34567891'), WAIT);
    await click('Añadir');
    await screen.findByRole('searchbox', { name: 'Valor' }, WAIT);
    expect(value('Participaciones')).toBe('');
  });

  it('cannot be saved twice while saving, also after closing the panel and leaving the file', async () => {
    const fake = await openForm({ ...multi(), [OTHER]: fixture('multi.portfolio') });
    await reviewPurchase();
    const slow = gate();
    fake.intercept = (call) => (isUpload(call) ? slow.held : undefined);
    await click('Guardar');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Guardando…' }).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Editar' })).toBeNull();

    await close();
    await click('Añadir');
    expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Guardando…' })).disabled).toBe(true);
    await close();
    await switchTo('copia');
    await click('Añadir');
    await screen.findByRole('searchbox', { name: 'Valor' }, WAIT);
    await waitFor(() => expect(fake.uploads()).toHaveLength(1), WAIT);
    await slow.release();
    await close();

    await switchTo('ibkr');
    expect(await holdingsOfBrokerA()).toContain('18,34567891');
    await click('Añadir');
    await saved();
    expect(fake.uploads()).toHaveLength(1);
    await close();
    await switchTo('copia');
    await click('Añadir');
    expect(screen.queryByText('Movimiento guardado')).toBeNull();
    expect(await holdingsOfBrokerA()).toContain('8,34567891 ×');
  });

  it('keeps what was typed and an unknown outcome when closing the panel or changing file', async () => {
    const fake = await openForm({ ...multi(), [OTHER]: fixture('multi.portfolio') });
    await pick('Alpha SE');
    await type('Participaciones', '10');
    await close();
    await switchTo('copia');
    await click('Añadir');
    await screen.findByRole('searchbox', { name: 'Valor' }, WAIT);
    await close();
    await switchTo('ibkr');
    await click('Añadir');
    expect(value('Participaciones')).toBe('10');

    await click('Revisar');
    fake.intercept = (call) => (isUpload(call) ? offline() : undefined);
    await click('Guardar');
    await see('No hay conexión con Dropbox');
    await close();
    await switchTo('copia');
    await switchTo('ibkr');
    await click('Añadir');
    await see('Comprueba en la cartera si llegó a guardarse');
    fake.intercept = undefined;
    await click('Guardar');
    await saved();
    expect(await added(fake.files[FILE]!)).toHaveLength(1);
  });

  it('keeps a movement not yet saved while the file cannot be shown', async () => {
    const fake = await openForm();
    await pick('Alpha SE');
    await type('Participaciones', '10');

    await close();
    const good = fake.files[FILE]!;
    fake.files[FILE] = await encryptPortfolio(await original(), PASSWORD, 71);
    await click('Menú');
    await click('Actualizar');
    await see('Este fichero lo ha guardado una versión más nueva del escritorio. Hay que actualizar Portfolio móvil.');
    expect(screen.queryByLabelText('Participaciones')).toBeNull();
    expect(screen.queryByText('Movimiento guardado')).toBeNull();

    fake.files[FILE] = good;
    await click('Reintentar');
    await screen.findByTestId('total', undefined, WAIT);
    await click('Añadir');
    expect(value('Participaciones')).toBe('10');
    screen.getByRole('button', { name: 'Cambiar valor' });
  });

  it('goes back to the connection screen when the session has expired', async () => {
    const fake = await openForm();
    await reviewPurchase();
    fake.intercept = (call) =>
      call.url.endsWith('/oauth2/token')
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : call.url.endsWith('/download')
          ? new Response('', { status: 401 })
          : undefined;
    await click('Guardar');
    await button('Conectar con Dropbox');
    screen.getByText(/ha caducado/);
  });

  it('shows the movement with the rates it has, without asking the ECB again', async () => {
    const fake = await openForm();
    await reviewPurchase();
    const asked = () => fake.calls.filter((call) => call.url.includes('ecb.europa.eu')).length;
    const before = asked();
    fake.intercept = (call) => (call.url.includes('ecb') ? offline() : undefined);
    await click('Guardar');
    await saved();
    expect(await holdingsOfBrokerA()).toContain('18,34567891');
    expect(asked()).toBe(before);
  });

  it('needs no new rates for a movement before the first one', async () => {
    const fake = await openForm();
    await pick('Alpha SE');
    date('2024-03-05');
    await type('Participaciones', '10');
    await click('Revisar');
    const asked = () => fake.calls.filter((call) => call.url.includes('ecb.europa.eu')).length;
    const before = asked();
    fake.intercept = (call) => (call.url.includes('ecb') ? offline() : undefined);
    await click('Guardar');
    await saved();
    expect(await holdingsOfBrokerA()).toContain('18,34567891');
    expect(asked()).toBe(before);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/No se han podido actualizar los tipos de cambio/)).toBeNull();
  });

  it('takes the rates stored in the version just saved', async () => {
    const withRate = (close: bigint) =>
      desktopVersion((client) => {
        client.securities.push(
          ...create(PClientSchema, {
            securities: [{ uuid: 'fx', name: 'EUR/USD', currencyCode: 'EUR', targetCurrencyCode: 'USD', prices: [{ date: 20000n, close }] }],
          }).securities,
        );
      });
    const fake = await openForm({ [FILE]: await withRate(125_000_000n) });
    await close();
    const before = text(await screen.findByRole('region', { name: 'Cuentas' }, WAIT));
    // 3822.86 US$ at 1.25
    expect(before).toContain('3.058,29 €');
    await click('Añadir');
    await reviewPurchase();
    fake.files[FILE] = await withRate(200_000_000n);
    await click('Guardar');
    await saved();

    await close();
    expect(text(await screen.findByRole('region', { name: 'Cuentas' }, WAIT))).toContain('1.911,43 €');
  });

  it('asks for the rates of a currency that only the other version has', async () => {
    const bytes = await desktopVersion((client) => {
      client.securities = client.securities.filter((s) => s.currencyCode !== 'GBX');
      client.transactions = client.transactions.filter((t) => t.security !== '00000000-0000-0000-0000-000000000003');
    });
    const fake = await openForm({ [FILE]: bytes });
    await reviewPurchase();
    fake.files[FILE] = fixture('multi.portfolio');
    await click('Guardar');
    await saved();
    expect(await holdingsOfBrokerA()).toContain('Gamma plc');
  });

  it('is forgotten when disconnecting, also from the file chooser', async () => {
    await openForm();
    localStorage.setItem(`portfolio.benchmarks:${FILE}`, '[]');
    await click('Menú');
    await click('Cambiar ficheros');
    await click('Desconectar Dropbox');
    await button('Conectar con Dropbox');
    await waitFor(() => expect(localStorage.length).toBe(0));
  });
});

describe('a movement dated before the rest of the file', () => {
  /** A EUR account to buy from, with a deposit on `first`, and a security in `currency`. */
  const file = (currency: string, first?: string) =>
    encryptPortfolio(
      create(PClientSchema, {
        baseCurrency: 'EUR',
        accounts: [{ uuid: 'cash', name: 'Caja', currencyCode: 'EUR' }],
        portfolios: [{ uuid: 'depot', name: 'Depósito', referenceAccount: 'cash' }],
        securities: [{ uuid: 'acme', name: 'Acme', currencyCode: currency }],
        transactions: first
          ? [
              {
                type: Type.DEPOSIT,
                account: 'cash',
                currencyCode: 'EUR',
                amount: 10_000_000n,
                date: timestampFromDate(new Date(`${first}T00:00Z`)),
              },
            ]
          : [],
      }),
      PASSWORD,
    );

  const answer = (currency: string, series: [string, string][]) => (call: Call) =>
    call.url.includes('ecb.europa.eu')
      ? new Response(
          ['CURRENCY,TIME_PERIOD,OBS_VALUE', ...series.map(([day, rate]) => `${currency},${day},${rate}`)]
            .filter((line) => {
              const start = new URL(call.url).searchParams.get('startPeriod');
              return !start || line.startsWith('CURRENCY') || line.split(',')[1]! >= start;
            })
            .join('\n'),
        )
      : undefined;

  it.each<[string, string, string | undefined, string, [string, string][], string, bigint]>([
    [
      'a file that starts later',
      'USD',
      '2025-12-01',
      '2025-01-15',
      [['2025-01-15', '1.03'], ['2025-11-21', '1.152'], ['2025-12-23', '1.17']],
      '0,9708737864',
      970_874n,
    ],
    [
      'a file without movements',
      'USD',
      undefined,
      '2025-06-16',
      [['2025-06-16', '1.1574'], ['2025-12-15', '1.1753'], ['2025-12-23', '1.17']],
      '0,8640055296',
      864_006n,
    ],
    [
      'a file that starts while the currency was not published',
      'ISK',
      '2012-03-01',
      '2012-06-01',
      [['2008-12-09', '290'], ['2018-02-01', '125.01'], ['2025-12-23', '147']],
      '0,0034482759',
      3448n,
    ],
  ])('takes the rate the desktop has for %s', async (_, currency, first, day, series, rate, amount) => {
    const fake = fakeDropbox({ [FILE]: await file(currency, first) });
    fake.intercept = answer(currency, series);
    storeConnection(FILE);
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await unlock();
    await click('Añadir');
    await click('Acme');
    date(day);
    expect(value(`1 ${currency} = ? EUR`)).toBe(rate);
    await type('Participaciones', '100');
    await type(`Precio (${currency})`, '100');
    await click('Revisar');
    await click('Guardar');
    await saved();
    const purchase = (await contents(fake.files[FILE]!)).transactions.find((t) => t.type === Type.PURCHASE)!;
    expect(purchase.amount).toBe(amount);
  });
});
