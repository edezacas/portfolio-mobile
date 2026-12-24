// @vitest-environment jsdom
import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { PClientSchema, PTransaction_Type as Type, type PClient } from './format/client_pb';
import { encryptPortfolio, fakeDropbox, fixture, PASSWORD } from './testing/fakeDropbox';

const BASIC = '/Personal/fondos.portfolio';
const MULTI = '/Otros/ibkr.portfolio';
const PLAIN = '/Personal/plano.portfolio';
// each total with its own prices and rates; the one of multi.portfolio is that of multi.json for TODAY
const BASIC_TOTAL = '5.010,00 €';
const MULTI_TOTAL = '27.862,37 €';

const user = userEvent.setup();
let fondos: Uint8Array;
const two = () => ({ [BASIC]: fondos, [MULTI]: fixture('multi.portfolio') });

beforeAll(async () => {
  fondos = await encryptPortfolio(deposit(501_000n), PASSWORD);
});

beforeEach(() => {
  vi.stubEnv('VITE_DROPBOX_APP_KEY', 'key-1');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2025, 11, 24, 12));
});

const open = () =>
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );

const connected = () => localStorage.setItem('dropbox.refreshToken', 'refresh-1');

function chosen(...paths: string[]) {
  connected();
  localStorage.setItem(
    'portfolio.files',
    JSON.stringify(paths.map((path) => ({ path, name: path.split('/').at(-1) }))),
  );
}

const button = (name: string | RegExp) => screen.findByRole('button', { name }, { timeout: 4000 });
const click = async (name: string | RegExp) => user.click(await button(name));
const tab = async (name: string) => user.click(await screen.findByRole('tab', { name }));
const see = (text: string | RegExp) => screen.findByText(text, undefined, { timeout: 4000 });
const passwordField = () => screen.findByLabelText('Contraseña', undefined, { timeout: 4000 });
const total = async () => (await screen.findByTestId('total', undefined, { timeout: 4000 })).textContent!.replace(/\s/g, ' ');

async function unlock(password: string) {
  const field = await passwordField();
  await user.clear(field);
  await user.type(field, password);
  await click('Abrir');
}

async function menu(option: string) {
  await click('Menú');
  await click(option);
}

/** Holds back the answer of a request until released. */
function gate() {
  let release!: () => void;
  const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
  return { held, release: () => act(async () => release()) };
}

const emptyClient = (init: Parameters<typeof create<typeof PClientSchema>>[1] = {}): PClient =>
  create(PClientSchema, { baseCurrency: 'EUR', ...init });

/** A file with one deposit, so that its total tells it apart. */
const deposit = (amount: bigint, currencyCode = 'EUR') =>
  emptyClient({
    accounts: [{ uuid: 'cash', name: 'Caja', currencyCode }],
    transactions: [
      { type: Type.DEPOSIT, account: 'cash', currencyCode, amount, date: timestampFromDate(new Date('2025-06-02T10:00Z')) },
    ],
  });

describe('connection', () => {
  it('says that the app key is missing', async () => {
    vi.stubEnv('VITE_DROPBOX_APP_KEY', '');
    open();
    expect(screen.getByText(/VITE_DROPBOX_APP_KEY/).textContent).toContain('README');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('sends the browser to Dropbox to come back to this app', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { origin: 'https://app.example', href: 'https://app.example/', pathname: '/', assign });
    open();
    await click('Conectar con Dropbox');
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    const url = new URL(assign.mock.calls[0]![0]);
    expect(url.origin).toBe('https://www.dropbox.com');
    expect(url.searchParams.get('client_id')).toBe('key-1');
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.example/');
  });

  it('completes the connection once on the way back and cleans the URL', async () => {
    const fake = fakeDropbox(two());
    localStorage.setItem('dropbox.verifier', 'verifier-1');
    localStorage.setItem('dropbox.state', 'state-1');
    history.replaceState(null, '', '/?code=code-1&state=state-1&keep=1');
    open();
    await see('Elige tus ficheros');
    expect(fake.calls.filter((call) => call.url.endsWith('/oauth2/token'))).toHaveLength(1);
    expect(location.search).toBe('?keep=1');
  });

  it('shows why the connection failed and lets try again', async () => {
    fakeDropbox({});
    history.replaceState(null, '', '/?error=access_denied&state=state-1');
    localStorage.setItem('dropbox.verifier', 'verifier-1');
    localStorage.setItem('dropbox.state', 'state-1');
    open();
    await see('No se ha concedido acceso a Dropbox');
    await button('Conectar con Dropbox');
    expect(location.search).toBe('');
  });

  it('goes back to the connection screen when Dropbox no longer accepts the token', async () => {
    const fake = fakeDropbox(two());
    fake.intercept = (call) =>
      call.url.endsWith('/oauth2/token') ? Response.json({ error: 'invalid_grant' }, { status: 400 }) : undefined;
    chosen(BASIC);
    open();
    await button('Conectar con Dropbox');
    await see(/ha caducado/);
  });
});

describe('choosing files', () => {
  it('keeps the selection across folders, marks copies and remembers only path and name', async () => {
    fakeDropbox({ ...two(), '/Personal/fondos.backup.portfolio': fondos });
    connected();
    open();

    expect((await button('Usar 0 ficheros')).hasAttribute('disabled')).toBe(true);
    await click('Personal');
    const copy = await screen.findByRole('checkbox', { name: /fondos\.backup/ });
    expect(copy.closest('label')!.textContent).toContain('copia');
    const original = screen.getByRole('checkbox', { name: /fondos\.portfolio/ });
    expect(original.closest('label')!.textContent).not.toContain('copia');
    await user.click(original);
    await button('Usar 1 fichero');

    await click('Atrás');
    await click('Otros');
    await user.click(await screen.findByRole('checkbox', { name: /ibkr/ }));
    await click('Atrás');
    await click('Personal');
    expect((await screen.findByRole<HTMLInputElement>('checkbox', { name: /fondos\.portfolio/ })).checked).toBe(true);
    await click('Usar 2 ficheros');

    expect(JSON.parse(localStorage.getItem('portfolio.files')!)).toEqual([
      { path: BASIC, name: 'fondos.portfolio' },
      { path: MULTI, name: 'ibkr.portfolio' },
    ]);
    expect((await screen.findAllByRole('tab')).map((item) => item.textContent)).toEqual(['fondos', 'ibkr']);
  });

  it('retries a folder that could not be listed', async () => {
    const fake = fakeDropbox(two());
    fake.intercept = () => Promise.reject(new TypeError('Failed to fetch'));
    connected();
    open();
    await see('No hay conexión con Dropbox');
    fake.intercept = undefined;
    await click('Reintentar');
    await button('Personal');
  });

  it('ignores the listing of a folder left before it arrived', async () => {
    const fake = fakeDropbox(two());
    const late = gate();
    fake.intercept = (call) => (call.path === '/Personal' ? late.held : undefined);
    connected();
    open();
    await click('Personal');
    await click('Atrás');
    await button('Otros');
    await late.release();
    expect(screen.queryByRole('checkbox')).toBeNull();
    screen.getByRole('button', { name: /Otros/ });
  });

  it('ignores the failure of a folder left before it arrived', async () => {
    const fake = fakeDropbox(two());
    const late = gate();
    fake.intercept = async (call) => {
      if (call.path !== '/Personal') return undefined;
      await late.held;
      throw new TypeError('Failed to fetch');
    };
    connected();
    open();
    await click('Personal');
    await click('Atrás');
    await button('Otros');
    await late.release();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('goes back to the connection screen when the token has expired meanwhile', async () => {
    const fake = fakeDropbox(two());
    fake.intercept = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
    connected();
    open();
    await see(/ha caducado/);
    await button('Conectar con Dropbox');
  });

  it('changes the chosen files from the menu without asking again for the open ones', async () => {
    fakeDropbox(two());
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    await total();

    await menu('Cambiar ficheros');
    await click('Otros');
    await user.click(await screen.findByRole('checkbox', { name: /ibkr/ }));
    await click('Usar 2 ficheros');

    expect(await total()).toBe(BASIC_TOTAL);
    await tab('ibkr');
    expect(await total()).toBe(MULTI_TOTAL);
  });
});

describe('passwords', () => {
  it('asks once for two files with the same one and shows each file apart', async () => {
    fakeDropbox(two());
    chosen(BASIC, MULTI);
    open();

    const field = await passwordField();
    expect(field.getAttribute('type')).toBe('password');
    expect(field.getAttribute('autocomplete')).toBe('current-password');
    screen.getByText(/se vuelve a pedir/);
    await tab('ibkr');
    await passwordField();
    await tab('fondos');
    await unlock(PASSWORD);

    expect(await total()).toBe(BASIC_TOTAL);
    expect(screen.queryByText('Broker A')).toBeNull();
    await tab('ibkr');
    expect(await total()).toBe(MULTI_TOTAL);
    expect(screen.queryByLabelText('Contraseña')).toBeNull();

    const stored = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]);
    expect(stored).not.toContain(PASSWORD);
    expect(Object.keys(localStorage).sort()).toEqual(['dropbox.refreshToken', 'portfolio.files']);
  });

  it('uses a known password on a file that arrives afterwards', async () => {
    const fake = fakeDropbox(two());
    const late = gate();
    fake.intercept = (call) => (call.path === MULTI ? late.held : undefined);
    chosen(BASIC, MULTI);
    open();
    await unlock(PASSWORD);
    await total();
    await late.release();

    await tab('ibkr');
    expect(await total()).toBe(MULTI_TOTAL);
  });

  it('asks each file for its own one without showing an error', async () => {
    fakeDropbox({ [BASIC]: fondos, [MULTI]: await encryptPortfolio(deposit(700n), 'otra') });
    chosen(BASIC, MULTI);
    open();
    await unlock(PASSWORD);
    expect(await total()).toBe(BASIC_TOTAL);

    await tab('ibkr');
    await passwordField();
    expect(screen.queryByRole('alert')).toBeNull();
    await unlock('otra');
    expect(await total()).toBe('7,00 €');
  });

  it('says that the password is wrong and lets try again', async () => {
    fakeDropbox(two());
    chosen(BASIC);
    open();
    await unlock('mal');
    await see('Contraseña incorrecta');
    await unlock(PASSWORD);
    expect(await total()).toBe(BASIC_TOTAL);
  });

  it('asks again when the app is reopened', async () => {
    fakeDropbox(two());
    chosen(BASIC);
    open().unmount();
    const first = open();
    await unlock(PASSWORD);
    await total();
    first.unmount();
    open();
    await passwordField();
  });
});

describe('a file without password', () => {
  // after the movements of the fixture, which holds the same as BASIC_TOTAL says
  beforeEach(() => void vi.setSystemTime(new Date(2026, 1, 10, 12)));
  const plain = () => fixture('basic-plain.portfolio');

  it('opens without asking for one', async () => {
    fakeDropbox({ [PLAIN]: plain() });
    chosen(PLAIN);
    open();

    expect(await total()).toBe(BASIC_TOTAL);
    expect(screen.queryByLabelText('Contraseña')).toBeNull();
  });

  it('does not take the password of another file, which would then open a third one', async () => {
    const fake = fakeDropbox({ [BASIC]: fondos, [PLAIN]: plain(), [MULTI]: fixture('multi.portfolio') });
    const late = gate();
    fake.intercept = (call) => (call.path === PLAIN ? late.held : undefined);
    chosen(BASIC, PLAIN);
    open();
    await unlock(PASSWORD);
    await total();
    // arrives once the password is known
    await late.release();
    await tab('plano');
    expect(await total()).toBe(BASIC_TOTAL);

    // the encrypted one is left out, and another with the same password chosen
    await menu('Cambiar ficheros');
    await click('Personal');
    await user.click(await screen.findByRole('checkbox', { name: /fondos/ }));
    await click('Atrás');
    await click('Otros');
    await user.click(await screen.findByRole('checkbox', { name: /ibkr/ }));
    await click('Usar 2 ficheros');
    await tab('ibkr');

    await passwordField();
  });

  it('forgets the password of a file that no longer has one', async () => {
    const fake = fakeDropbox({ [BASIC]: fondos, [MULTI]: fixture('multi.portfolio') });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    await total();
    fake.files[BASIC] = plain();
    await menu('Actualizar');
    await waitFor(() => expect(fake.downloads(BASIC)).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText('Actualizando…')).toBeNull());

    await menu('Cambiar ficheros');
    await click('Otros');
    await user.click(await screen.findByRole('checkbox', { name: /ibkr/ }));
    await click('Usar 2 ficheros');
    await tab('ibkr');

    await passwordField();
  });
});

describe('holdings', () => {
  it('opens a file written by the desktop', async () => {
    vi.setSystemTime(new Date(2026, 1, 10, 12));
    fakeDropbox({ [BASIC]: fixture('basic-aes256.portfolio') });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    expect(await total()).toBe(BASIC_TOTAL);
  });

  it('shows positions by value with their prices, and the cash accounts', async () => {
    fakeDropbox(two());
    chosen(MULTI);
    open();
    await unlock(PASSWORD);

    await see('Precios a 24/12/2025');
    const broker = screen.getByRole('region', { name: /Broker A/ });
    const rows = within(broker).getAllByRole('listitem').map((row) => row.textContent!.replace(/\s/g, ' '));
    expect(rows.map((row) => /^(Alpha SE|Beta Inc|Gamma plc|Delta NV)/.exec(row)![0])).toEqual([
      'Gamma plc',
      'Alpha SE',
      'Delta NV',
      'Beta Inc',
    ]);
    // the price date only when older than the newest one
    expect(rows[0]).not.toContain('/12/2025');
    expect(rows[1]).toContain('8,34567891');
    expect(rows[1]).toContain('101,8519 €');
    expect(rows[1]).toContain('850,02 €');
    expect(rows[1]).toContain('19/12/2025');
    expect(rows[3]).toContain('63,9877 US$');
    expect(rows[3]).toContain('604,27 €');
    expect(broker.textContent!.replace(/\s/g, ' ')).toContain('3.797,33 €');

    const accounts = within(screen.getByRole('region', { name: 'Cuentas' }))
      .getAllByRole('listitem')
      .map((row) => row.textContent!.replace(/\s/g, ' '));
    expect(accounts).toEqual(['Cuenta EUR17.056,00 €', 'Cuenta USD3.822,86 US$3.522,07 €']);
  });

  it('asks the ECB from the first transaction on, and only when a currency is needed', async () => {
    const fake = fakeDropbox({ [BASIC]: fondos, [MULTI]: await encryptPortfolio(deposit(1000n, 'USD'), PASSWORD) });
    chosen(BASIC, MULTI);
    open();
    await unlock(PASSWORD);
    await total();
    await tab('ibkr');
    await total();

    const asked = fake.calls.filter((call) => call.url.includes('ecb.europa.eu'));
    // ten days before 2025-06-02
    expect(new Set(asked.map((call) => call.url.replace(/&format.*/, '')))).toEqual(
      new Set(['https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?startPeriod=2025-05-23']),
    );
  });

  it('retries the rates without asking for the password again', async () => {
    const fake = fakeDropbox(two());
    fake.intercept = (call) => (call.url.includes('ecb') ? new Response('', { status: 500 }) : undefined);
    chosen(MULTI);
    open();
    await unlock(PASSWORD);
    await see('No se han podido obtener los tipos de cambio del BCE');
    fake.intercept = undefined;
    await click('Reintentar');
    expect(await total()).toBe(MULTI_TOTAL);
  });

  it('says which currency has no rate', async () => {
    fakeDropbox({ [BASIC]: await encryptPortfolio(deposit(100n, 'XXX'), PASSWORD) });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    await see('No hay tipo de cambio para XXX');
  });
});

describe('currencies without exchange rates', () => {
  type Movement = { security?: string; currencyCode?: string; fx?: string };
  const day = timestampFromDate(new Date('2025-06-02T00:00Z'));

  /** 1000 € in the account, of which a purchase takes 500 € for 10 shares now worth 60 € each. */
  const watching = ({ security, currencyCode = 'EUR', fx }: Movement = {}) =>
    encryptPortfolio(
      emptyClient({
        accounts: [
          { uuid: 'cash', name: 'Caja', currencyCode: 'EUR' },
          { uuid: 'idle', name: 'Sin usar', currencyCode: 'THB' },
        ],
        portfolios: [{ uuid: 'depot', name: 'Depósito', referenceAccount: 'cash' }],
        securities: [
          { uuid: 'fund', name: 'Fondo', currencyCode: 'EUR', prices: [{ date: 20440n, close: 6_000_000_000n }] },
          { uuid: 'twd', name: 'Taiwan', currencyCode: 'TWD' },
        ],
        transactions: [
          { type: Type.DEPOSIT, account: 'cash', currencyCode: 'EUR', amount: 100_000n, date: day },
          { type: Type.PURCHASE, account: 'cash', portfolio: 'depot', security: 'fund', currencyCode: 'EUR', amount: 50_000n, shares: 1_000_000_000n, date: day },
          ...(security || fx || currencyCode !== 'EUR'
            ? [
                {
                  type: Type.INBOUND_DELIVERY,
                  portfolio: 'depot',
                  security: security ?? 'fund',
                  currencyCode,
                  amount: 100n,
                  shares: 100_000_000n,
                  date: day,
                  units: fx ? [{ currencyCode: 'EUR', amount: 100n, fxCurrencyCode: fx, fxAmount: 100n }] : [],
                },
              ]
            : []),
        ],
      }),
      PASSWORD,
    );

  async function openWatching(movement?: Movement) {
    const fake = fakeDropbox({ [BASIC]: await watching(movement) });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    return fake;
  }

  it('shows the whole file when only unused securities and accounts have them', async () => {
    const fake = await openWatching();
    expect(await total()).toBe('1.100,00 €');
    // they are asked anyway, for comparing and for adding
    expect(fake.calls.find((call) => call.url.includes('ecb.europa.eu'))!.url).toContain('/D.THB.EUR.');
  });

  it.each([
    ['a security of a transaction', { security: 'twd' }],
    ['a transaction', { currencyCode: 'TWD' }],
    ['the exchange of a transaction', { fx: 'TWD' }],
  ])('rejects the file when %s needs one', async (_, movement) => {
    await openWatching(movement);
    await see('No hay tipo de cambio para TWD');
    expect(screen.queryByTestId('total')).toBeNull();
  });
});

describe('exchange rates like the desktop', () => {
  const day = timestampFromDate(new Date('2025-06-02T00:00Z'));
  const epoch = BigInt(Date.parse('2025-06-02') / 86_400_000);
  const ecbCalls = (fake: ReturnType<typeof fakeDropbox>) => fake.calls.filter((call) => call.url.includes('ecb.europa.eu'));
  const text = (element: Element) => element.textContent!.replace(/\s/g, ' ');

  /** 2000 € paid in, of which 800 € buy 10 shares at 100 US$, with the dollar at 1.25 in the file. */
  const dollars = () =>
    encryptPortfolio(
      emptyClient({
        accounts: [{ uuid: 'cash', name: 'Caja', currencyCode: 'EUR' }],
        portfolios: [{ uuid: 'depot', name: 'Depósito', referenceAccount: 'cash' }],
        securities: [
          {
            uuid: 'acme',
            name: 'Acme',
            currencyCode: 'USD',
            prices: [epoch, epoch + 200n].map((date) => ({ date, close: 10_000_000_000n })),
          },
          { uuid: 'fx', name: 'EUR/USD', currencyCode: 'EUR', targetCurrencyCode: 'USD', prices: [{ date: epoch, close: 125_000_000n }] },
        ],
        transactions: [
          { type: Type.DEPOSIT, account: 'cash', currencyCode: 'EUR', amount: 200_000n, date: day },
          {
            type: Type.PURCHASE,
            account: 'cash',
            portfolio: 'depot',
            security: 'acme',
            currencyCode: 'EUR',
            amount: 80_000n,
            shares: 1_000_000_000n,
            date: day,
          },
        ],
      }),
      PASSWORD,
    );

  it('values, compares and prefills with the rates stored in the file, without the ECB', async () => {
    const fake = fakeDropbox({ [BASIC]: await dollars() });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    expect(await total()).toBe('2.000,00 €');

    await click('Rendimiento');
    const figure = async (name: string) => text(within(await screen.findByRole('region', { name })).getByTestId('figure'));
    expect(await figure('Rentabilidad (%)')).toBe('0,00 %');
    expect(await figure('Ganancia (EUR)')).toBe('0,00 €');

    await click('Comparar');
    await user.click(screen.getByRole('checkbox', { name: 'Acme' }));
    const legend = within(screen.getByRole('list', { name: 'Leyenda' })).getAllByRole('listitem');
    expect(text(legend[1]!.querySelector('.number')!)).toBe('0,00 %');

    await click('Añadir');
    await click('Acme');
    expect((await screen.findByLabelText<HTMLInputElement>('1 USD = ? EUR')).value).toBe('0,8');
    expect(ecbCalls(fake)).toEqual([]);
  });

  it('values dirhams through the dollar', async () => {
    const fake = fakeDropbox({ [BASIC]: await encryptPortfolio(deposit(527_500n, 'AED'), PASSWORD) });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    // 5275 AED * 0.2722940776 US$ * 0.9213193293 €, the dollar being at 1.0854
    expect(await total()).toBe('1.323,34 €');
    expect(ecbCalls(fake)[0]!.url).toContain('/D.USD.EUR.');
  });

  it('opens without the ECB a file that only wants it for what nothing uses', async () => {
    const client = deposit(100n);
    client.accounts.push(...emptyClient({ accounts: [{ uuid: 'idle', name: 'Sin usar', currencyCode: 'USD' }] }).accounts);
    const fake = fakeDropbox({ [BASIC]: await encryptPortfolio(client, PASSWORD) });
    fake.intercept = (call) => (call.url.includes('ecb') ? new Response('', { status: 500 }) : undefined);
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    expect(await total()).toBe('1,00 €');
    expect(ecbCalls(fake).length).toBeGreaterThan(0);
  });
});

describe('a file that fails', () => {
  const XML_MESSAGE =
    'Este fichero está en formato XML. En el escritorio guárdalo como binario, con o sin contraseña (menú Archivo > Guardar como).';
  const cases: [string, () => Promise<Uint8Array | undefined>, string, boolean][] = [
    ['XML encryption', async () => fixture('xml-encrypted.portfolio'), XML_MESSAGE, true],
    ['XML without password', async () => fixture('xml-plain.portfolio'), XML_MESSAGE, false],
    ['a newer desktop', () => encryptPortfolio(emptyClient(), PASSWORD, 71), 'Este fichero lo ha guardado una versión más nueva del escritorio. Hay que actualizar Portfolio móvil.', true],
    ['not a portfolio', async () => new TextEncoder().encode('hola'), 'No es un fichero de Portfolio Performance.', false],
    ['not found', async () => undefined, 'No se encuentra el fichero en Dropbox.', false],
  ];

  it.each(cases)('explains %s without blocking the other', async (_, content, message, needsPassword) => {
    const bytes = await content();
    fakeDropbox({ [BASIC]: fondos, ...(bytes && { [MULTI]: bytes }) });
    chosen(MULTI, BASIC);
    open();
    if (needsPassword) await unlock(PASSWORD);
    await see(message);
    await button('Reintentar');

    await tab('fondos');
    if (!needsPassword) await unlock(PASSWORD);
    expect(await total()).toBe(BASIC_TOTAL);
  });

  it('says that there is no connection and retries', async () => {
    const fake = fakeDropbox(two());
    fake.intercept = () => Promise.reject(new TypeError('Failed to fetch'));
    chosen(BASIC);
    open();
    await see('No hay conexión con Dropbox');
    fake.intercept = undefined;
    await click('Reintentar');
    await passwordField();
  });
});

describe('refreshing', () => {
  it('downloads the active file again, keeping what is shown if that fails', async () => {
    const fake = fakeDropbox({ [BASIC]: await encryptPortfolio(deposit(100n), PASSWORD), [MULTI]: fixture('multi.portfolio') });
    chosen(BASIC, MULTI);
    open();
    await unlock(PASSWORD);
    expect(await total()).toBe('1,00 €');

    fake.files[BASIC] = await encryptPortfolio(deposit(200n), PASSWORD);
    await menu('Actualizar');
    await waitFor(async () => expect(await total()).toBe('2,00 €'));
    expect(fake.downloads(MULTI)).toHaveLength(1);

    fake.intercept = () => Promise.reject(new TypeError('Failed to fetch'));
    await menu('Actualizar');
    await see('No hay conexión con Dropbox');
    expect(await total()).toBe('2,00 €');
  });

  it('ignores an answer that arrives after a newer one', async () => {
    const fake = fakeDropbox({ [BASIC]: await encryptPortfolio(deposit(100n), PASSWORD) });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    await total();

    const late = gate();
    fake.files[BASIC] = await encryptPortfolio(deposit(200n), PASSWORD);
    fake.intercept = () => late.held;
    await menu('Actualizar');
    await see('Actualizando…');
    fake.intercept = undefined;
    fake.files[BASIC] = await encryptPortfolio(deposit(300n), PASSWORD);
    await menu('Actualizar');
    await waitFor(async () => expect(await total()).toBe('3,00 €'));

    await late.release();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await total()).toBe('3,00 €');
  });

  it('asks for the password again when it has changed', async () => {
    const fake = fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    await total();
    fake.files[BASIC] = await encryptPortfolio(deposit(200n), 'nueva');
    await menu('Actualizar');
    await unlock('nueva');
    expect(await total()).toBe('2,00 €');
  });
});

describe('disconnecting', () => {
  it('forgets the token, the chosen files and the open files', async () => {
    const fake = fakeDropbox(two());
    chosen(BASIC);
    localStorage.setItem(`portfolio.benchmarks:${BASIC}`, '[]');
    open();
    await unlock(PASSWORD);
    await total();

    await menu('Desconectar Dropbox');

    await button('Conectar con Dropbox');
    await waitFor(() => expect(localStorage.length).toBe(0));
    expect(fake.calls.some((call) => call.url.endsWith('/token/revoke'))).toBe(true);
    expect(screen.queryByTestId('total')).toBeNull();
  });
});
