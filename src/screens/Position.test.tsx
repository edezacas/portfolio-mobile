// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { fakeDropbox, fixture, PASSWORD, storeConnection } from '../testing/fakeDropbox';

const FILE = '/Otros/ibkr.portfolio';
const user = userEvent.setup();
const slow = { timeout: 4000 };
const plain = (element: HTMLElement) => element.textContent!.replace(/\s/g, ' ');

beforeEach(() => {
  vi.stubEnv('VITE_DROPBOX_APP_KEY', 'key-1');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2025, 11, 24, 12));
});

const click = async (name: string) => user.click(await screen.findByRole('button', { name }, slow));

async function openPosition(name: string) {
  fakeDropbox({ [FILE]: fixture('multi.portfolio') });
  storeConnection(FILE);
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  await user.type(await screen.findByLabelText('Contraseña', undefined, slow), PASSWORD);
  await click('Abrir');
  await user.click((await screen.findAllByRole('button', { name: `Ver ${name}` }, slow))[0]!);
  await screen.findByRole('heading', { name, level: 1 }, slow);
}

/** What the screen says next to each label. */
const figures = () =>
  Object.fromEntries(
    screen.getAllByRole('term').map((term) => [plain(term), plain(term.nextElementSibling as HTMLElement)]),
  );
const movements = () =>
  within(screen.getByRole('region', { name: 'Transacciones' })).getAllByRole('listitem').map(plain);

// the figures are those of multi.json on 2025-12-24, over both portfolios
describe('position screen', () => {
  it('shows the price, what is held, what it cost and what it has earned in the period', async () => {
    await openPosition('Beta Inc');
    expect(plain(screen.getByTestId('price'))).toBe('Precio a 23/12/202559,1547 €-0,06 % este año');
    expect(plain(screen.getByTestId('total'))).toBe('3.139,25 €');
    expect(plain(screen.getByTestId('gain'))).toBe('+356,48 € +13,84 % este año');
    expect(screen.getByText('53,25 participaciones')).toBeTruthy();
    expect(figures()).toEqual({ Comprado: '2.827,52 €', 'Precio medio': '53,099 €' });

    await click('1M');
    expect(plain(screen.getByTestId('price'))).toBe('Precio a 23/12/202559,1547 €+12,20 % en el último mes');
    expect(plain(screen.getByTestId('gain'))).toBe('+331,76 € +11,82 % en el último mes');
    expect(figures().Comprado).toBe('2.827,52 €');
  });

  it('changes every figure to the currency of the security', async () => {
    await openPosition('Beta Inc');
    await click('USD');
    expect(plain(screen.getByTestId('price'))).toBe('Precio a 23/12/202563,9877 US$+4,95 % este año');
    expect(plain(screen.getByTestId('total'))).toBe('3.407,34 US$');
    expect(plain(screen.getByTestId('gain'))).toBe('+426,72 US$ +15,69 % este año');
    expect(figures()).toEqual({ Comprado: '3.042,64 US$', 'Precio medio': '57,1388 US$' });
    await click('EUR');
    expect(plain(screen.getByTestId('total'))).toBe('3.139,25 €');
  });

  it('draws the price of the period, in the chosen currency', async () => {
    await openPosition('Beta Inc');
    const summary = () => screen.getByRole('img').getAttribute('aria-label')!.replace(/\s/g, ' ');
    expect(summary()).toBe('Evolución del precio. Beta Inc: de 59,1925 € el 07/01/2025 a 59,1547 € el 24/12/2025');
    await click('1M');
    await click('USD');
    expect(summary()).toBe('Evolución del precio. Beta Inc: de 60,3149 US$ el 24/11/2025 a 63,9877 US$ el 24/12/2025');
  });

  it('reads the price of a day in the chart, and only the price', async () => {
    await openPosition('Beta Inc');
    // from 24/12/2025 back to Sunday 10/08/2025, whose price is the one of the Friday
    screen.getByRole('img').focus();
    await user.keyboard('{ArrowLeft>137}');
    expect(plain(screen.getByTestId('price'))).toBe('Precio a 08/08/202548,7201 €-17,69 % hasta ese día');
    expect(plain(screen.getByTestId('total'))).toBe('3.139,25 €');
    expect(plain(screen.getByTestId('gain'))).toBe('+356,48 € +13,84 % este año');

    await click('6M');
    expect(plain(screen.getByTestId('price'))).toMatch(/^Precio a 23\/12\/202559,1547 €.* en los últimos 6 meses$/);
  });

  it('explains only what the chart has', async () => {
    await openPosition('Alpha SE');
    const key = () => within(screen.getByRole('list', { name: 'Leyenda' })).getAllByRole('listitem').map(plain);
    expect(key()).toEqual(['Compra', 'Venta', 'Tu precio medio']);
    await click('1M');
    expect(key()).not.toContain('Compra');
    expect(key()).not.toContain('Venta');
  });

  it('hides what is held and moved, but not the price nor the returns', async () => {
    await openPosition('Beta Inc');
    await click('Ocultar importes');
    expect(plain(screen.getByTestId('price'))).toBe('Precio a 23/12/202559,1547 €-0,06 % este año');
    expect(plain(screen.getByTestId('total'))).toBe('•••• €');
    expect(plain(screen.getByTestId('gain'))).toBe('•••• € +13,84 % este año');
    expect(screen.getByText('•••• participaciones')).toBeTruthy();
    expect(figures()).toEqual({ Comprado: '•••• €', 'Precio medio': '•••• €' });
    // nor what tells the price of a purchase
    expect(document.querySelector('.chart .level, .chart circle')).toBeNull();
    expect(within(screen.getByRole('list', { name: 'Leyenda' })).queryAllByRole('listitem')).toEqual([]);
    expect(movements().slice(0, 2)).toEqual([
      'Dividendo•••• US$',
      'Entrega (saliente) •••• uds.•••• US$Broker B',
    ]);
  });

  it('has no chart for a security without prices', async () => {
    await openPosition('Epsilon Corp');
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByRole('group', { name: 'Periodo' })).toBeTruthy();
    expect(plain(screen.getByTestId('price'))).not.toContain('%');
  });

  it('offers no other currency for a security of the currency of the file', async () => {
    await openPosition('Alpha SE');
    expect(screen.queryByRole('group', { name: 'Moneda' })).toBeNull();
  });

  it('lists every movement, the newest first, in its own currency and with its portfolio', async () => {
    await openPosition('Beta Inc');
    expect(movements()).toEqual([
      'Dividendo43,21 US$01/08/2025',
      'Entrega (saliente) 2,5 uds.150,00 US$15/07/2025Broker B',
      'Traspaso 5 uds.290,00 US$07/04/2025Broker A → Broker B',
      'Compra 15,25 uds.805,00 €10/02/2025Broker A',
      'Compra 40,5 uds.2.300,00 US$03/02/2025Broker B',
    ]);
  });

  it('does not repeat the portfolio when there is only one', async () => {
    await openPosition('Gamma plc');
    expect(movements()).toEqual(['Compra 100,12345678 uds.1.460,00 €17/02/2025']);
  });

  it('goes back to the list with its cross and with the back button of the phone', async () => {
    await openPosition('Beta Inc');
    expect(screen.queryByRole('button', { name: 'Añadir' })).toBeNull();
    await click('Cerrar posición');
    await user.click((await screen.findAllByRole('button', { name: 'Ver Alpha SE' }))[0]!);
    await screen.findByRole('heading', { name: 'Alpha SE', level: 1 });
    history.back();
    await screen.findByRole('button', { name: 'Añadir' });
    expect(screen.queryByRole('heading', { name: 'Alpha SE', level: 1 })).toBeNull();
  });

  it('closes the comparison with the back button too', async () => {
    await openPosition('Beta Inc');
    await click('Cerrar posición');
    await click('Comparar');
    await screen.findByRole('heading', { name: 'Rendimiento comparado' });
    history.back();
    await screen.findByRole('button', { name: 'Comparar' });
  });
});
