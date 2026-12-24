// @vitest-environment jsdom
import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { version } from '../package.json';
import { App } from './App';
import { PClientSchema, PTransaction_Type as Type, type PClient } from './format/client_pb';
import { openPortfolioFile } from './format/portfolioFile';
import { fakeFingerprint } from './testing/fakeFingerprint';
import {
  encryptPortfolio,
  fakeAbortTimeout,
  fakeDropbox,
  fixture,
  hang,
  PASSWORD,
  type Call,
} from './testing/fakeDropbox';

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
const tab = async (name: string) => user.selectOptions(await screen.findByLabelText('Fichero'), name);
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

describe('legal notice', () => {
  const notice = async () => {
    await see(/no oficial, sin relación con Portfolio Performance/);
    const licence = screen.getByRole('link', { name: 'Eclipse Public License 1.0' });
    expect(licence.getAttribute('href')).toBe('https://www.eclipse.org/legal/epl-v10.html');
    const source = screen.getByRole('link', { name: 'Código fuente' });
    expect(source.getAttribute('href')).toBe('https://github.com/edezacas/portfolio-mobile');
    const libraries = screen.getByRole('link', { name: 'Licencias de terceros' });
    expect(libraries.getAttribute('href')).toBe('/licencias.txt');
  };

  it('is shown before connecting', async () => {
    open();
    await notice();
  });

  it('is opened from the menu, and closing it goes back to the file and its draft', async () => {
    fakeDropbox({ [PLAIN]: fixture('basic-plain.portfolio') });
    chosen(PLAIN);
    open();
    await total();
    await click('Añadir');
    await click('ACME');
    await user.type(screen.getByLabelText('Participaciones'), '2');

    await click('Cerrar');
    await menu('Acerca de');
    await screen.findByRole('heading', { name: 'Acerca de' });
    screen.getByText(`Versión ${version}`);
    await notice();
    expect(screen.queryByLabelText('Participaciones')).toBeNull();

    await click('Cerrar');
    expect(await total()).toBeTruthy();
    await click('Añadir');
    expect((await screen.findByLabelText<HTMLInputElement>('Participaciones')).value).toBe('2');
    expect(screen.queryByText(/no oficial/)).toBeNull();
  });

  it('is not shown where the files are chosen', async () => {
    fakeDropbox(two());
    connected();
    open();
    await see('Elige tus ficheros');
    expect(screen.queryByText(/no oficial/)).toBeNull();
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
    expect(within(await screen.findByLabelText('Fichero')).getAllByRole('option').map((item) => item.textContent)).toEqual(['fondos', 'ibkr']);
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
    // the rates are public, and only the file with a foreign currency wants them
    expect(Object.keys(localStorage).sort()).toEqual(['dropbox.refreshToken', 'portfolio.files', `portfolio.rates:${MULTI}`]);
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

  it('asks the ECB for the whole history, and only when a currency is needed', async () => {
    const fake = fakeDropbox({ [BASIC]: fondos, [MULTI]: await encryptPortfolio(deposit(1000n, 'USD'), PASSWORD) });
    chosen(BASIC, MULTI);
    open();
    await unlock(PASSWORD);
    await total();
    await tab('ibkr');
    await total();

    const asked = fake.calls.filter((call) => call.url.includes('ecb.europa.eu'));
    expect(new Set(asked.map((call) => call.url))).toEqual(
      new Set(['https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?format=csvdata&detail=dataonly']),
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

    expect(text(screen.getByTestId('gain'))).toBe('0,00 € 0,00 % este año');

    await click('Comparar');
    await click('Cambiar referencias');
    await user.click(screen.getByRole('checkbox', { name: 'Acme' }));
    const legend = within(screen.getByRole('list', { name: 'Leyenda' })).getAllByRole('listitem');
    expect(text(legend[1]!.querySelector('.number')!)).toBe('0,00 %');

    await click('Cerrar');
    await click('Cerrar comparación');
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

describe('menu', () => {
  it('closes when touching outside it', async () => {
    fakeDropbox({ [PLAIN]: fixture('basic-plain.portfolio') });
    chosen(PLAIN);
    open();
    await total();
    await click('Menú');
    await button('Acerca de');

    await user.click(screen.getByTestId('total'));
    expect(screen.queryByRole('button', { name: 'Acerca de' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Menú' }).getAttribute('aria-expanded')).toBe('false');
  });
});

describe('a new version of the app', () => {
  const NOTICE = /Hay una versión nueva de la app/;

  /** Plays the browser's side of the service worker: `release` leaves a new version downloaded and waiting. */
  function fakeWorker() {
    const posted: unknown[] = [];
    const container = new EventTarget();
    const registration = Object.assign(new EventTarget(), {
      installing: null as (EventTarget & { state: string }) | null,
      waiting: null as (EventTarget & { postMessage(message: unknown): void }) | null,
      update: vi.fn(async () => {}),
    });
    Object.assign(container, { ready: Promise.resolve(registration) });
    vi.stubGlobal('navigator', Object.create(navigator, { serviceWorker: { value: container } }));
    return {
      posted,
      registration,
      release: () =>
        act(async () => {
          const worker = Object.assign(new EventTarget(), { state: 'installing' });
          registration.installing = worker;
          registration.dispatchEvent(new Event('updatefound'));
          registration.installing = null;
          registration.waiting = Object.assign(worker, { postMessage: (message: unknown) => posted.push(message) });
          worker.state = 'installed';
          worker.dispatchEvent(new Event('statechange'));
        }),
    };
  }

  async function opened() {
    const fake = fakeDropbox({ [PLAIN]: fixture('basic-plain.portfolio') });
    chosen(PLAIN);
    open();
    await total();
    return fake;
  }

  it('is announced, and installed only when asked to', async () => {
    const worker = fakeWorker();
    await opened();
    expect(screen.queryByText(NOTICE)).toBeNull();

    await worker.release();
    screen.getByText(NOTICE);
    expect(worker.posted).toEqual([]);
    await click('Actualizar la app');
    // what the generated worker waits for
    expect(worker.posted).toEqual([{ type: 'SKIP_WAITING' }]);
  });

  it('is announced also when it was downloaded before opening the app', async () => {
    const worker = fakeWorker();
    worker.registration.waiting = Object.assign(new EventTarget(), { postMessage: () => {} });
    await opened();
    await see(NOTICE);
  });

  it('is looked for when coming back to the app, also without connection', async () => {
    const worker = fakeWorker();
    worker.registration.update.mockRejectedValue(new TypeError('offline'));
    await opened();
    const before = worker.registration.update.mock.calls.length;
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    expect(worker.registration.update.mock.calls.length).toBeGreaterThan(before);
    await total();
  });

  it('cannot interrupt a movement being saved', async () => {
    const worker = fakeWorker();
    const fake = await opened();
    const slow = gate();
    fake.intercept = (call) => (call.url.endsWith('/upload') ? slow.held : undefined);
    await click('Añadir');
    await click('ACME');
    await user.type(screen.getByLabelText('Participaciones'), '2');
    await user.clear(screen.getByLabelText('Precio (EUR)'));
    await user.type(screen.getByLabelText('Precio (EUR)'), '10');
    await click('Revisar');
    await click('Guardar');
    await click('Cerrar');
    await worker.release();
    const update = screen.getByRole<HTMLButtonElement>('button', { name: 'Actualizar la app' });
    expect(update.disabled).toBe(true);

    await slow.release();
    await waitFor(() => expect(update.disabled).toBe(false));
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

describe('new content that cannot be shown', () => {
  const day = timestampFromDate(new Date('2025-06-02T00:00Z'));
  const content = () => screen.getByRole('main').textContent;

  /** 10500 €: cash, and 500 € of it in 10 shares still worth as much; `dong` is what the desktop adds later. */
  const holdings = (dong = false) =>
    encryptPortfolio(
      emptyClient({
        accounts: [
          { uuid: 'cash', name: 'Caja', currencyCode: 'EUR' },
          ...(dong ? [{ uuid: 'vnd', name: 'Dong', currencyCode: 'VND' }] : []),
        ],
        portfolios: [{ uuid: 'depot', name: 'Depósito', referenceAccount: 'cash' }],
        securities: [{ uuid: 'fund', name: 'Fondo', currencyCode: 'EUR', prices: [{ date: 20440n, close: 5_000_000_000n }] }],
        transactions: [
          { type: Type.DEPOSIT, account: 'cash', currencyCode: 'EUR', amount: 1_050_000n, date: day },
          { type: Type.PURCHASE, account: 'cash', portfolio: 'depot', security: 'fund', currencyCode: 'EUR', amount: 50_000n, shares: 1_000_000_000n, date: day },
          ...(dong ? [{ type: Type.DEPOSIT, account: 'vnd', currencyCode: 'VND', amount: 100_000n, date: day }] : []),
        ],
      }),
      PASSWORD,
    );

  it('takes the previous figures off, only of that file, until the desktop fixes it', async () => {
    const fake = fakeDropbox({ [BASIC]: await holdings(), [MULTI]: fixture('multi.portfolio') });
    chosen(BASIC, MULTI);
    open();
    await unlock(PASSWORD);
    expect(await total()).toBe('10.500,00 €');

    fake.files[BASIC] = await holdings(true);
    await menu('Actualizar');
    await see('No hay tipo de cambio para VND');
    expect(content()).toBe('No hay tipo de cambio para VNDReintentar');
    for (const name of ['Comparar', 'Añadir']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }

    await tab('ibkr');
    expect(await total()).toBe(MULTI_TOTAL);
    expect(screen.queryByRole('alert')).toBeNull();
    await tab('fondos');
    expect(content()).toBe('No hay tipo de cambio para VNDReintentar');

    fake.files[BASIC] = await holdings();
    await click('Reintentar');
    expect(await total()).toBe('10.500,00 €');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  const XML_MESSAGE =
    'Este fichero está en formato XML. En el escritorio guárdalo como binario, con o sin contraseña (menú Archivo > Guardar como).';
  it.each<[string, () => Promise<Uint8Array>, string]>([
    [
      'the ECB fails and no rates cover it',
      () => encryptPortfolio(deposit(200n, 'USD'), PASSWORD),
      'No se han podido obtener los tipos de cambio del BCE',
    ],
    ['not a portfolio', async () => new TextEncoder().encode('hola'), 'No es un fichero de Portfolio Performance.'],
    ['XML encrypted', async () => fixture('xml-encrypted.portfolio'), XML_MESSAGE],
    ['XML without password', async () => fixture('xml-plain.portfolio'), XML_MESSAGE],
    [
      'from a newer desktop',
      () => encryptPortfolio(emptyClient(), PASSWORD, 71),
      'Este fichero lo ha guardado una versión más nueva del escritorio. Hay que actualizar Portfolio móvil.',
    ],
  ])('takes the previous figures off when it is %s', async (_, next, message) => {
    const fake = fakeDropbox({ [BASIC]: await encryptPortfolio(deposit(100n), PASSWORD) });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    await total();

    fake.files[BASIC] = await next();
    fake.intercept = (call) => (call.url.includes('ecb') ? new Response('', { status: 500 }) : undefined);
    await menu('Actualizar');
    await see(message);
    expect(content()).toBe(`${message}Reintentar`);
  });

  it('takes the previous figures off when opening fails for any other reason', async () => {
    fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    await total();

    vi.spyOn(crypto.subtle, 'importKey').mockRejectedValueOnce(new Error('boom'));
    await menu('Actualizar');
    await see('No se ha podido abrir el fichero.');
    expect(content()).toBe('No se ha podido abrir el fichero.Reintentar');
  });

  it('keeps the previous figures while it loads', async () => {
    const fake = fakeDropbox({ [BASIC]: await encryptPortfolio(deposit(100n), PASSWORD) });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    await total();

    const late = gate();
    fake.files[BASIC] = await encryptPortfolio(deposit(200n, 'USD'), PASSWORD);
    fake.intercept = async (call) => {
      if (!call.url.includes('ecb')) return undefined;
      await late.held;
      return new Response('', { status: 500 });
    };
    await menu('Actualizar');
    await waitFor(() => expect(fake.calls.some((call) => call.url.includes('ecb'))).toBe(true), { timeout: 4000 });
    screen.getByText('Actualizando…');
    expect(await total()).toBe('1,00 €');

    await late.release();
    await see('No se han podido obtener los tipos de cambio del BCE');
    expect(screen.queryByTestId('total')).toBeNull();
  });

  it.each<[string, () => Response, string]>([
    ['an error', () => new Response('', { status: 500 }), 'Dropbox ha devuelto un error (500)'],
    [
      'that it is not there',
      () => Response.json({ error_summary: 'path/not_found/.' }, { status: 409 }),
      'No se encuentra el fichero en Dropbox.',
    ],
  ])('keeps the previous figures when Dropbox answers %s', async (_, answer, message) => {
    const fake = fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    await total();

    fake.intercept = (call) => (call.url.endsWith('/download') ? answer() : undefined);
    await menu('Actualizar');
    await see(message);
    expect(await total()).toBe(BASIC_TOTAL);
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

describe('prices from Yahoo', () => {
  const day = (date: string) => BigInt(Date.parse(date) / 86_400_000);
  const isQuotes = (call: Call) => call.url.endsWith('/quotes');
  const WAITING = 'Esperando los precios de Yahoo…';
  /** 10 ACME and 10 Umbrella, both at 100 € on 22 December. */
  const FROM_FILE = '2.000,00 €';

  function held(feed = 'YAHOO') {
    const security = (uuid: string, tickerSymbol: string) => ({
      uuid,
      name: uuid,
      currencyCode: 'EUR',
      tickerSymbol,
      feed,
      prices: [{ date: day('2025-12-22'), close: 10_000_000_000n }],
    });
    const delivery = (security: string) => ({
      type: Type.INBOUND_DELIVERY,
      portfolio: 'depot',
      security,
      currencyCode: 'EUR',
      amount: 100_000n,
      shares: 1_000_000_000n,
      date: timestampFromDate(new Date('2025-12-22T00:00Z')),
    });
    return emptyClient({
      accounts: [{ uuid: 'cash', name: 'Caja', currencyCode: 'EUR' }],
      portfolios: [{ uuid: 'depot', name: 'Depósito', referenceAccount: 'cash' }],
      securities: [security('ACME', 'ACME.DE'), security('Umbrella', 'UMB.DE')],
      transactions: [delivery('ACME'), delivery('Umbrella')],
    });
  }

  const chart = (close: number) =>
    JSON.stringify({
      chart: {
        result: [
          {
            meta: {
              currency: 'EUR',
              regularMarketTime: Date.parse('2025-12-24T10:00Z') / 1000,
              exchangeTimezoneName: 'Europe/Berlin',
              regularMarketPrice: close,
            },
            timestamp: [Date.parse('2025-12-24T08:00Z') / 1000],
            indicators: { quote: [{ close: [close] }] },
          },
        ],
      },
    });
  const answers =
    (...texts: (string | null)[]) =>
    (call: Call) =>
      isQuotes(call) ? Response.json(texts) : undefined;

  async function opened(intercept: (call: Call) => Response | undefined | Promise<Response | undefined>, client = held()) {
    const fake = fakeDropbox({ [BASIC]: await encryptPortfolio(client, PASSWORD) });
    fake.intercept = intercept;
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    return fake;
  }
  const settled = () => waitFor(() => expect(screen.queryByText(WAITING)).toBeNull());

  it('shows the figures of the file at once, and then those with the new prices', async () => {
    const late = gate();
    const fake = await opened(async (call) => {
      if (!isQuotes(call)) return undefined;
      await late.held;
      return Response.json([chart(110), chart(120)]);
    });
    expect(await total()).toBe(FROM_FILE);
    await see(WAITING);
    screen.getByText('Precios a 22/12/2025');

    await late.release();
    await waitFor(async () => expect(await total()).toBe('2.300,00 €'));
    await settled();
    screen.getByText('Precios a 24/12/2025');
    // the performance follows
    expect(screen.getByTestId('gain').textContent!.replace(/\s/g, ' ')).toContain('+300,00 €');

    const [call, ...others] = fake.calls.filter(isQuotes);
    expect(JSON.parse(call!.body)).toEqual([['ACME.DE', '1mo'], ['UMB.DE', '1mo']]);
    expect(others).toEqual([]);
    expect(fake.uploads()).toEqual([]);
  });

  it('says which prices could not be updated, and uses those of the file for them', async () => {
    const fake = await opened(answers(chart(110), null));
    await see('No se han podido actualizar los precios de Umbrella. Se usan los últimos disponibles.');
    expect(await total()).toBe('2.100,00 €');

    fake.intercept = answers(chart(110), chart(120));
    await click('Reintentar');
    await waitFor(async () => expect(await total()).toBe('2.300,00 €'));
    await settled();
    expect(screen.queryByText(/No se han podido actualizar los precios/)).toBeNull();
  });

  it.each([
    ['fails', () => new Response('', { status: 502 })],
    ['is not there', () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } })],
    ['cannot be reached', () => Promise.reject(new TypeError('offline'))],
  ])('keeps the prices of the file, with a notice, when the proxy %s', async (_, answer) => {
    await opened((call) => (isQuotes(call) ? answer() : undefined));
    await see('No se han podido actualizar los precios. Se usan los últimos disponibles.');
    expect(await total()).toBe(FROM_FILE);
  });

  it('still takes the awaited prices when a refresh meanwhile fails', async () => {
    const late = gate();
    let offline = false;
    await opened(async (call) => {
      if (offline && call.url.endsWith('/download')) throw new TypeError('offline');
      if (!isQuotes(call)) return undefined;
      await late.held;
      return Response.json([chart(110), chart(120)]);
    });
    await see(WAITING);
    offline = true;
    await menu('Actualizar');
    await button('Reintentar');
    await late.release();
    await waitFor(async () => expect(await total()).toBe('2.300,00 €'));
    await settled();
  });

  it('asks for nothing when no security takes its prices from Yahoo', async () => {
    const fake = await opened(() => undefined, held('MANUAL'));
    expect(await total()).toBe(FROM_FILE);
    expect(fake.calls.filter(isQuotes)).toEqual([]);
    expect(screen.queryByText(WAITING)).toBeNull();
  });

  it('proposes the new price for a movement, keeps the prices after saving it, and does not save them', async () => {
    const fake = await opened(answers(chart(110), chart(120)));
    await waitFor(async () => expect(await total()).toBe('2.300,00 €'));
    await click('Añadir');
    await click('ACME');
    expect(screen.getByLabelText<HTMLInputElement>('Precio (EUR)').value).toBe('110');
    await user.type(screen.getByLabelText('Participaciones'), '1');
    await click('Revisar');
    await click('Guardar');
    await see('Movimiento guardado');
    // one more share, paid from the account
    await waitFor(async () => expect(await total()).toBe('2.300,00 €'));
    expect(fake.calls.filter(isQuotes)).toHaveLength(1);

    const { client } = await openPortfolioFile(fake.files[BASIC]!, PASSWORD);
    expect(client.transactions).toHaveLength(3);
    expect(client.securities.map((security) => security.prices.length)).toEqual([1, 1]);
    expect(client.securities.some((security) => security.latest)).toBe(false);
  });
});

describe('the fingerprint', () => {
  const REMEMBER = 'Usar la huella la próxima vez';
  const OPEN = 'Abrir con huella';
  const remember = () => screen.findByLabelText<HTMLInputElement>(REMEMBER, undefined, { timeout: 4000 });
  const STORED = 'portfolio.fingerprint';
  const saved = () => waitFor(() => expect(localStorage.getItem(STORED)).toContain('passwords'));

  /** Opens a file typing its password, and asks to use the fingerprint. */
  async function enrol(password = PASSWORD) {
    await user.click(await remember());
    await unlock(password);
  }
  function reopen() {
    cleanup();
    open();
  }

  it('is not offered when the phone cannot protect the password with it', async () => {
    fakeFingerprint({ available: false });
    fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await passwordField();
    // the answer about the phone comes later than the field
    await act(async () => {});
    expect(screen.queryByLabelText(REMEMBER)).toBeNull();
    expect(screen.queryByRole('button', { name: OPEN })).toBeNull();
  });

  it('is used only if the user asks for it', async () => {
    const phone = fakeFingerprint();
    fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    expect((await remember()).checked).toBe(false);
    screen.getByText(/La contraseña no se guarda/);
    await unlock(PASSWORD);
    await total();
    expect(phone.asked).toEqual([]);
    expect(localStorage.getItem(STORED)).toBeNull();
  });

  it.each([
    ['gives the key when created', true, ['create', 'get']],
    ['gives the key only afterwards', false, ['create', 'get', 'get']],
  ])('opens the file the next time, on a phone that %s', async (_, atCreate, asked) => {
    const phone = fakeFingerprint({ atCreate });
    fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await enrol();
    expect(await total()).toBe(BASIC_TOTAL);
    await saved();
    expect(Object.values(localStorage).join()).not.toContain(PASSWORD);

    reopen();
    expect(await total()).toBe(BASIC_TOTAL);
    expect(phone.asked).toEqual(asked);
  });

  it('opens at once all the files, each with its password', async () => {
    const phone = fakeFingerprint();
    fakeDropbox({ [BASIC]: fondos, [MULTI]: await encryptPortfolio(deposit(777_700n), 'otra') });
    chosen(BASIC, MULTI);
    open();
    await enrol();
    await total();
    await saved();
    await tab('ibkr');
    // it stays chosen, and does not ask for the fingerprint again
    expect((await remember()).checked).toBe(true);
    await unlock('otra');
    expect(await total()).toBe('7.777,00 €');
    await waitFor(() => expect(Object.keys(JSON.parse(localStorage.getItem(STORED)!).passwords)).toEqual([BASIC, MULTI]));
    expect(phone.asked).toEqual(['create']);

    reopen();
    expect(await total()).toBe(BASIC_TOTAL);
    await tab('ibkr');
    expect(await total()).toBe('7.777,00 €');
    expect(phone.asked).toEqual(['create', 'get']);
  });

  it('lets type the password when the fingerprint fails', async () => {
    const phone = fakeFingerprint();
    fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await enrol();
    await total();
    await saved();

    phone.accept = false;
    reopen();
    // it asks by itself, and says nothing if that fails: some browsers do not let it
    await button(OPEN);
    await waitFor(() => expect(phone.asked).toEqual(['create', 'get']));
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
    await click(OPEN);
    await see('No se ha podido usar la huella. Inténtalo otra vez o escribe la contraseña.');
    await user.click(await remember());
    await unlock('mala');
    await see('Contraseña incorrecta');
    await unlock(PASSWORD);
    expect(await total()).toBe(BASIC_TOTAL);
  });

  it('asks for the fingerprint by itself only once', async () => {
    const phone = fakeFingerprint();
    fakeDropbox({ [BASIC]: fondos, [MULTI]: await encryptPortfolio(deposit(777_700n), 'otra') });
    chosen(BASIC, MULTI);
    open();
    await enrol();
    await total();
    await saved();
    // just given to create the key, it would not open the other file
    await tab('ibkr');
    await passwordField();
    expect(phone.asked).toEqual(['create']);

    phone.accept = false;
    reopen();
    await waitFor(() => expect(phone.asked).toEqual(['create', 'get']));
    await tab('ibkr');
    await passwordField();
    await tab('fondos');
    await passwordField();
    expect(phone.asked).toEqual(['create', 'get']);

    phone.accept = true;
    await click(OPEN);
    expect(await total()).toBe(BASIC_TOTAL);
  });

  it('asks for a password changed in the desktop once, and keeps the new one', async () => {
    const phone = fakeFingerprint();
    const fake = fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await enrol();
    await total();
    await saved();

    fake.files[BASIC] = await encryptPortfolio(deposit(777_700n), 'nueva');
    reopen();
    await see('Ninguna contraseña guardada abre este fichero. Escríbela.');
    const before = localStorage.getItem(STORED);
    await unlock('nueva');
    expect(await total()).toBe('7.777,00 €');
    await waitFor(() => expect(localStorage.getItem(STORED)).not.toBe(before));

    reopen();
    expect(await total()).toBe('7.777,00 €');
    expect(phone.asked).toEqual(['create', 'get', 'get']);
  });

  it('does not ask for it with a wrong password', async () => {
    const phone = fakeFingerprint();
    fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await enrol('mala');
    await see('Contraseña incorrecta');
    expect(phone.asked).toEqual([]);
    expect(localStorage.getItem(STORED)).toBeNull();
  });

  it('says that the password was not saved, and lets try again', async () => {
    const phone = fakeFingerprint();
    phone.accept = false;
    fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await enrol();
    await see('No se ha guardado la contraseña con la huella.');
    expect(await total()).toBe(BASIC_TOTAL);

    phone.accept = true;
    await click('Reintentar');
    await saved();
    await waitFor(() => expect(screen.queryByText(/No se ha guardado la contraseña/)).toBeNull());
  });

  it('stores nothing when it turns out that the phone gives no key', async () => {
    fakeFingerprint({ prf: false });
    fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await enrol();
    await see('Este móvil no permite guardar la contraseña con la huella.');
    expect(localStorage.getItem(STORED)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    await click('Entendido');
    expect(screen.queryByText(/Este móvil no permite/)).toBeNull();
  });

  it('is forgotten from the menu, and when disconnecting', async () => {
    fakeFingerprint();
    fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await enrol();
    await total();
    await saved();
    await menu('Dejar de usar la huella');
    expect(localStorage.getItem(STORED)).toBeNull();
    await click('Menú');
    expect(screen.queryByRole('button', { name: 'Dejar de usar la huella' })).toBeNull();
    await click('Menú');

    reopen();
    await enrol();
    await total();
    await saved();
    await menu('Desconectar Dropbox');
    expect(localStorage.getItem(STORED)).toBeNull();
  });

  it('forgets the password of a file no longer chosen', async () => {
    fakeFingerprint();
    fakeDropbox({ [BASIC]: fondos, '/Personal/otro.portfolio': fixture('basic-plain.portfolio') });
    chosen(BASIC, '/Personal/otro.portfolio');
    open();
    await enrol();
    await total();
    await saved();
    await menu('Cambiar ficheros');
    await click('Personal');
    await user.click(await screen.findByRole('checkbox', { name: /fondos\.portfolio/ }));
    await click('Usar 1 fichero');
    await total();
    expect(localStorage.getItem(STORED)).toBeNull();
  });
});

describe('coming back to the app', () => {
  const minutes = (count: number) => vi.setSystemTime(Date.now() + count * 60_000);
  const comeBack = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  const hide = (state: DocumentVisibilityState) =>
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  afterEach(() => void vi.restoreAllMocks());

  it('refreshes the open files after a while, without asking for the password again', async () => {
    const fake = fakeDropbox(two());
    chosen(BASIC, MULTI);
    open();
    await unlock(PASSWORD);
    expect(await total()).toBe(BASIC_TOTAL);
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());

    fake.files[BASIC] = await encryptPortfolio(deposit(777_700n), PASSWORD);
    minutes(5);
    await comeBack();
    await waitFor(async () => expect(await total()).toBe('7.777,00 €'));
    expect(fake.downloads(BASIC)).toHaveLength(2);
    expect(fake.downloads(MULTI)).toHaveLength(2);

    // and counts again from there
    minutes(4);
    await comeBack();
    expect(fake.downloads(BASIC)).toHaveLength(2);
  });

  it('does nothing after a moment, nor when leaving', async () => {
    const fake = fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    await unlock(PASSWORD);
    await total();

    minutes(4);
    await comeBack();
    minutes(10);
    hide('hidden');
    await comeBack();
    expect(fake.downloads(BASIC)).toHaveLength(1);
  });

  it('does not disturb the password being typed', async () => {
    const fake = fakeDropbox({ [BASIC]: fondos });
    chosen(BASIC);
    open();
    const field = (await passwordField()) as HTMLInputElement;
    await user.type(field, 'contra');
    minutes(10);
    await comeBack();
    expect(fake.downloads(BASIC)).toHaveLength(1);
    expect(((await passwordField()) as HTMLInputElement).value).toBe('contra');
  });

  it('keeps the movement being added', async () => {
    const fake = fakeDropbox({ [PLAIN]: fixture('basic-plain.portfolio') });
    chosen(PLAIN);
    open();
    await total();
    await click('Añadir');
    await click('ACME');
    await user.type(screen.getByLabelText('Participaciones'), '7');
    minutes(10);
    await comeBack();
    await waitFor(() => expect(fake.downloads(PLAIN)).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText('Actualizando…')).toBeNull());
    expect(screen.getByLabelText<HTMLInputElement>('Participaciones').value).toBe('7');
  });
});

describe('a slow or unavailable ECB', () => {
  const RATES_KEY = `portfolio.rates:${BASIC}`;
  const BCE_ERROR = 'No se han podido obtener los tipos de cambio del BCE';
  const notice = (day: string) =>
    `No se han podido actualizar los tipos de cambio. Se usan los del BCE hasta el ${day}.`;

  type Series = Record<string, [string, string][]>;
  const isEcb = (call: Call) => call.url.includes('ecb.europa.eu');
  /** Like the real service: the whole history, unless a period is asked for. */
  const ecb = (series: Series) => (call: Call) => {
    if (!isEcb(call)) return undefined;
    const url = new URL(call.url);
    const start = url.searchParams.get('startPeriod');
    const rows = /\/D\.(.+)\.EUR\./
      .exec(url.pathname)![1]!
      .split('+')
      .flatMap((currency) =>
        (series[currency] ?? [])
          .filter(([day]) => !start || day >= start)
          .map(([day, rate]) => `${currency},${day},${rate}`),
      );
    return new Response(['CURRENCY,TIME_PERIOD,OBS_VALUE', ...rows].join('\n'));
  };
  const usd = (rate: string): Series => ({ USD: [['2025-06-02', rate], ['2025-12-23', rate]] });
  // 100 US$ at each rate
  const AT_125 = '80,00 €';
  const AT_2 = '50,00 €';

  const hanging = (call: Call) => (isEcb(call) ? hang(call) : undefined);
  const failing = (call: Call) => (isEcb(call) ? new Response('', { status: 500 }) : undefined);

  let dollars: Uint8Array;
  beforeAll(async () => {
    dollars = await encryptPortfolio(deposit(10_000n, 'USD'), PASSWORD);
  });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2025, 11, 24, 12));
    fakeAbortTimeout();
  });
  afterEach(() => void vi.restoreAllMocks());

  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const WAITING = 'Esperando los tipos de cambio del BCE…';
  const updating = () => screen.queryByText(/^Actualizando…$|^Esperando los tipos/);
  const settled = () => waitFor(() => expect(updating()).toBeNull());

  async function reopen(app?: ReturnType<typeof open>) {
    app?.unmount();
    const next = open();
    await unlock(PASSWORD);
    return next;
  }

  /** The app opened once with the rates at 1.25, which stay stored, and then closed. */
  async function openedBefore(file = dollars, series = usd('1.25')) {
    const fake = fakeDropbox({ [BASIC]: file });
    fake.intercept = ecb(series);
    chosen(BASIC);
    const app = await reopen();
    await total();
    await settled();
    app.unmount();
    return fake;
  }

  it('gives up a first opening after 60 s and lets try again', async () => {
    const fake = fakeDropbox({ [BASIC]: dollars });
    fake.intercept = hanging;
    chosen(BASIC);
    await reopen();
    await waitFor(() => expect(fake.calls.filter(isEcb)).toHaveLength(1));

    await pass(59_000);
    screen.getByText('Cargando…');
    expect(screen.queryByRole('alert')).toBeNull();
    await pass(1_000);
    await see(BCE_ERROR);
    expect(screen.queryByTestId('total')).toBeNull();
    expect(screen.queryByText(/Se usan los del BCE/)).toBeNull();

    fake.intercept = ecb(usd('1.25'));
    await click('Reintentar');
    expect(await total()).toBe(AT_125);
  });

  it('shows the file at once with the stored rates, and then with the new ones', async () => {
    const fake = await openedBefore();
    const late = gate();
    fake.intercept = async (call) => {
      if (!isEcb(call)) return undefined;
      await late.held;
      return ecb(usd('2'))(call);
    };
    await reopen();

    expect(await total()).toBe(AT_125);
    // the file itself is already up to date
    screen.getByText(WAITING);
    expect(screen.queryByText('Actualizando…')).toBeNull();
    expect(screen.queryByText(/Se usan los del BCE/)).toBeNull();
    await late.release();
    await waitFor(async () => expect(await total()).toBe(AT_2));
    await settled();
    expect(screen.queryByText(/Se usan los del BCE/)).toBeNull();

    // and those are the stored ones now
    fake.intercept = hanging;
    cleanup();
    await reopen();
    expect(await total()).toBe(AT_2);
  });

  it('keeps the stored figures, with a notice, when the ECB never answers, until an update succeeds', async () => {
    const fake = await openedBefore();
    fake.intercept = hanging;
    await reopen();
    expect(await total()).toBe(AT_125);
    // the file itself is already up to date
    screen.getByText(WAITING);
    expect(screen.queryByText('Actualizando…')).toBeNull();
    await waitFor(() => expect(fake.calls.filter(isEcb)).toHaveLength(2));

    await pass(60_000);
    await see(notice('23/12/2025'));
    expect(await total()).toBe(AT_125);
    expect(updating()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    const late = gate();
    fake.intercept = async (call) => {
      if (!isEcb(call)) return undefined;
      await late.held;
      return ecb(usd('2'))(call);
    };
    await click('Reintentar');
    await see(WAITING);
    // still true while nothing newer has arrived
    screen.getByText(notice('23/12/2025'));
    await late.release();
    await waitFor(async () => expect(await total()).toBe(AT_2));
    expect(screen.queryByText(/Se usan los del BCE/)).toBeNull();
  });

  it('gives the notice also when only unused accounts have the currency', async () => {
    const client = deposit(100n);
    client.accounts.push(...emptyClient({ accounts: [{ uuid: 'idle', name: 'Sin usar', currencyCode: 'USD' }] }).accounts);
    const fake = await openedBefore(await encryptPortfolio(client, PASSWORD));
    fake.intercept = failing;
    await reopen();

    await see(notice('23/12/2025'));
  });

  it.each([
    ['the last day of a discontinued currency', { HRK: [['2022-12-30', '7.5']] }, '23/12/2025'],
    ['the oldest of the last days still published', { HRK: [['2022-12-30', '7.5']], GBP: [['2025-12-22', '0.8']] }, '22/12/2025'],
  ] as [string, Series, string][])('dates the notice without %s', async (_, others, day) => {
    const client = deposit(10_000n, 'USD');
    client.accounts.push(
      ...emptyClient({
        accounts: [
          { uuid: 'kuna', name: 'Kuna', currencyCode: 'HRK' },
          { uuid: 'pound', name: 'Libra', currencyCode: 'GBP' },
        ],
      }).accounts,
    );
    const fake = await openedBefore(await encryptPortfolio(client, PASSWORD), { ...usd('1.25'), ...others });
    fake.intercept = failing;
    await reopen();

    await see(notice(day));
    expect(await total()).toBe(AT_125);
  });

  it('waits, and then fails, when the stored rates miss a currency', async () => {
    const fake = await openedBefore();
    const client = deposit(10_000n, 'USD');
    client.accounts.push({ ...client.accounts[0]!, uuid: 'pound', currencyCode: 'GBP' });
    fake.files[BASIC] = await encryptPortfolio(client, PASSWORD);
    fake.intercept = hanging;
    await reopen();
    await waitFor(() => expect(fake.calls.filter(isEcb)).toHaveLength(2));
    screen.getByText('Cargando…');
    expect(screen.queryByTestId('total')).toBeNull();

    await pass(60_000);
    await see(BCE_ERROR);
    expect(screen.queryByTestId('total')).toBeNull();
    expect(screen.queryByText(/Se usan los del BCE/)).toBeNull();
  });

  it('shows at once, with the stored rates, a file that now starts earlier', async () => {
    const fake = await openedBefore();
    const client = deposit(10_000n, 'USD');
    client.transactions[0]!.date = timestampFromDate(new Date('2012-06-01T10:00Z'));
    fake.files[BASIC] = await encryptPortfolio(client, PASSWORD);
    fake.intercept = hanging;
    await reopen();

    expect(await total()).toBe(AT_125);
  });

  it('stores only the rates and what they cover', async () => {
    await openedBefore();
    expect(JSON.parse(localStorage.getItem(RATES_KEY)!)).toEqual({
      asked: ['USD'],
      // 2025-06-02, and 2025-12-23 204 days later
      ecb: { USD: '20241:1.25 204:1.25' },
    });
  });

  it.each([
    '{',
    'null',
    '{"asked":["USD"],"ecb":{"USD":"20241:x"}}',
    // the previous format
    '{"asked":["USD"],"from":20241,"ecb":{"USD":[{"day":20241,"rate":"1.25"}]}}',
  ])(
    'works as with no stored rates when they read %s',
    async (stored) => {
      const fake = fakeDropbox({ [BASIC]: dollars });
      fake.intercept = hanging;
      chosen(BASIC);
      localStorage.setItem(RATES_KEY, stored);
      await reopen();
      await waitFor(() => expect(fake.calls.filter(isEcb)).toHaveLength(1));
      expect(screen.queryByTestId('total')).toBeNull();

      await pass(60_000);
      await see(BCE_ERROR);
    },
  );

  it('works as with no stored rates when they do not fit', async () => {
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key.startsWith('portfolio.rates:')) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });
    const fake = await openedBefore();
    fake.intercept = failing;
    await reopen();

    await see(BCE_ERROR);
    expect(screen.queryByTestId('total')).toBeNull();
  });

  it('asks nothing and notices nothing for a file that needs no ECB rate', async () => {
    const fake = fakeDropbox({ [BASIC]: fondos });
    fake.intercept = hanging;
    chosen(BASIC);
    const app = await reopen();
    await total();
    await reopen(app);

    expect(await total()).toBe(BASIC_TOTAL);
    expect(updating()).toBeNull();
    expect(screen.queryByText(/Se usan los del BCE/)).toBeNull();
    expect(fake.calls.filter(isEcb)).toEqual([]);
  });

  it('forgets the stored rates of a file no longer chosen, and all of them on disconnecting', async () => {
    const fake = fakeDropbox({ [BASIC]: dollars, [MULTI]: dollars });
    fake.intercept = ecb(usd('1.25'));
    chosen(BASIC, MULTI);
    await reopen();
    await total();
    const keys = () => Object.keys(localStorage).filter((key) => key.startsWith('portfolio.rates:'));
    await waitFor(() => expect(keys().sort()).toEqual([`portfolio.rates:${MULTI}`, RATES_KEY]));

    await menu('Cambiar ficheros');
    await click('Personal');
    await user.click(await screen.findByRole('checkbox', { name: /fondos/ }));
    await click('Usar 1 fichero');
    await waitFor(() => expect(keys()).toEqual([`portfolio.rates:${MULTI}`]));

    await menu('Desconectar Dropbox');
    await button('Conectar con Dropbox');
    expect(keys()).toEqual([]);
  });

  it('drops a late answer, which neither shows nor gets stored', async () => {
    const fake = await openedBefore();
    const late = gate();
    fake.intercept = async (call) => {
      if (!isEcb(call)) return undefined;
      await late.held;
      return ecb(usd('4'))(call);
    };
    await reopen();
    await total();
    await waitFor(() => expect(fake.calls.filter(isEcb)).toHaveLength(2));
    fake.intercept = ecb(usd('2'));
    await menu('Actualizar');
    await waitFor(async () => expect(await total()).toBe(AT_2));

    await late.release();
    await pass(300);
    expect(await total()).toBe(AT_2);
    expect(JSON.parse(localStorage.getItem(RATES_KEY)!).ecb).toEqual({ USD: '20241:2 204:2' });
  });

  describe('rates that are only in memory', () => {
    const full = () => {
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
        if (key.startsWith('portfolio.rates:')) throw new DOMException('full', 'QuotaExceededError');
        setItem.call(this, key, value);
      });
    };

    /** Reloads and waits for the update to end. */
    async function refresh(fake: ReturnType<typeof fakeDropbox>) {
      const before = fake.calls.filter(isEcb).length;
      await menu('Actualizar');
      await waitFor(() => expect(fake.calls.filter(isEcb).length).toBeGreaterThan(before));
      await settled();
    }

    it('keep the file visible when they could not be stored', async () => {
      full();
      const fake = fakeDropbox({ [MULTI]: fixture('multi.portfolio') });
      chosen(MULTI);
      await reopen();
      expect(await total()).toBe(MULTI_TOTAL);
      await settled();

      fake.intercept = failing;
      await refresh(fake);
      await see(notice('31/12/2025'));
      expect(await total()).toBe(MULTI_TOTAL);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('are preferred to older stored ones', async () => {
      const fake = await openedBefore();
      full();
      fake.intercept = ecb(usd('2'));
      await reopen();
      await waitFor(async () => expect(await total()).toBe(AT_2));
      await settled();

      fake.intercept = failing;
      await refresh(fake);
      expect(await total()).toBe(AT_2);
    });

    it('are not preferred to stored ones that cover more', async () => {
      const fake = await openedBefore();
      fake.intercept = hanging;
      fake.files[BASIC] = await encryptPortfolio(deposit(100n), PASSWORD);
      await reopen();
      expect(await total()).toBe('1,00 €');

      fake.files[BASIC] = dollars;
      fake.intercept = failing;
      await refresh(fake);
      await see(notice('23/12/2025'));
      expect(await total()).toBe(AT_125);
    });
  });

  describe('with a movement being added', () => {
    /** 100 US$ in one account; 1000 € in the other, to buy with. */
    const trading = () => {
      const client = deposit(10_000n, 'USD');
      client.accounts.push(...emptyClient({ accounts: [{ uuid: 'euros', name: 'Euros', currencyCode: 'EUR' }] }).accounts);
      client.portfolios.push(
        ...emptyClient({ portfolios: [{ uuid: 'depot', name: 'Depósito', referenceAccount: 'euros' }] }).portfolios,
      );
      client.securities.push(...emptyClient({ securities: [{ uuid: 'fund', name: 'Fondo', currencyCode: 'EUR' }] }).securities);
      client.transactions.push({
        ...client.transactions[0]!,
        uuid: 'second',
        account: 'euros',
        currencyCode: 'EUR',
        amount: 100_000n,
      });
      return encryptPortfolio(client, PASSWORD);
    };
    const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);

    async function fill() {
      await click('Añadir');
      await click('Fondo');
      await user.type(field('Participaciones'), '2');
      await user.type(field('Precio (EUR)'), '10');
    }

    it('keeps the draft when the new rates arrive', async () => {
      const fake = await openedBefore(await trading());
      const late = gate();
      fake.intercept = async (call) => {
        if (!isEcb(call)) return undefined;
        await late.held;
        return ecb(usd('2'))(call);
      };
      await reopen();
      await total();
      await fill();

      await late.release();
      await settled();
      expect(field('Participaciones').value).toBe('2');
      expect(field('Precio (EUR)').value).toBe('10');
      await click('Cerrar');
      // 1000 € and 100 US$ at 2
      expect(await total()).toBe('1.050,00 €');
    });

    it('shows what is saved while the first rates are still awaited, with the stored ones', async () => {
      const fake = await openedBefore(await trading());
      fake.intercept = hanging;
      await reopen();
      await total();
      await fill();
      await click('Revisar');
      await click('Guardar');
      await see('Movimiento guardado');

      await click('Cerrar');
      const accounts = await screen.findByRole('region', { name: 'Cuentas' });
      await waitFor(() => expect(accounts.textContent!.replace(/\s/g, ' ')).toContain('980,00 €'));
    });

    it('saves with the stored rates on screen when those in memory cover less', async () => {
      const content = await trading();
      const fake = await openedBefore(content);
      fake.intercept = hanging;
      fake.files[BASIC] = await encryptPortfolio(deposit(100n), PASSWORD);
      await reopen();
      await total();

      fake.files[BASIC] = content;
      fake.intercept = failing;
      await menu('Actualizar');
      await see(notice('23/12/2025'));
      await fill();
      await click('Revisar');
      await click('Guardar');
      await see('Movimiento guardado');
      await settled();
      await click('Cerrar');
      // 1000 € between cash and the shares just bought, and 100 US$ at 1.25
      expect(await total()).toBe('1.080,00 €');
    });

    it('still updates, and keeps the notice until then, after saving', async () => {
      const fake = await openedBefore(await trading());
      fake.intercept = failing;
      await reopen();
      await see(notice('23/12/2025'));
      await fill();
      await click('Revisar');

      const late = gate();
      fake.intercept = async (call) => {
        if (!isEcb(call)) return undefined;
        await late.held;
        return ecb(usd('2'))(call);
      };
      await click('Guardar');
      await see('Movimiento guardado');
      screen.getByText(notice('23/12/2025'));
      await late.release();
      await waitFor(() => expect(screen.queryByText(/Se usan los del BCE/)).toBeNull());
      await click('Cerrar');
      // 1000 € between cash and the shares just bought, and 100 US$ at 2
      await waitFor(async () => expect(await total()).toBe('1.050,00 €'));
    });
  });
});
