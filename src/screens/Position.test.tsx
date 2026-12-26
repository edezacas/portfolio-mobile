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
  it('shows what is held, what it cost and what it has earned in the period', async () => {
    await openPosition('Beta Inc');
    expect(plain(screen.getByTestId('total'))).toBe('3.139,25 €');
    expect(plain(screen.getByTestId('gain'))).toBe('+356,48 € +13,84 % este año');
    expect(figures()).toEqual({
      Participaciones: '53,25',
      'Precio actual (23/12/2025)': '59,1547 €',
      Comprado: '2.827,52 €',
      'Precio medio de compra': '53,099 €',
    });

    await click('1M');
    expect(plain(screen.getByTestId('gain'))).toBe('+331,76 € +11,82 % en el último mes');
    expect(figures().Comprado).toBe('2.827,52 €');
  });

  it('changes every figure to the currency of the security', async () => {
    await openPosition('Beta Inc');
    await click('USD');
    expect(plain(screen.getByTestId('total'))).toBe('3.407,34 US$');
    expect(plain(screen.getByTestId('gain'))).toBe('+426,72 US$ +15,69 % este año');
    expect(figures()).toEqual({
      Participaciones: '53,25',
      'Precio actual (23/12/2025)': '63,9877 US$',
      Comprado: '3.042,64 US$',
      'Precio medio de compra': '57,1388 US$',
    });
    await click('EUR');
    expect(plain(screen.getByTestId('total'))).toBe('3.139,25 €');
  });

  it('offers no other currency for a security of the currency of the file', async () => {
    await openPosition('Alpha SE');
    expect(screen.queryByRole('group', { name: 'Moneda' })).toBeNull();
  });

  it('lists every movement, the newest first, in its own currency and with its portfolio', async () => {
    await openPosition('Beta Inc');
    expect(movements()).toEqual([
      'Dividendo43,21 US$01/08/2025',
      'Entrega (saliente)150,00 US$15/07/20252,5 uds.Broker B',
      'Traspaso290,00 US$07/04/20255 uds.Broker A → Broker B',
      'Compra805,00 €10/02/202515,25 uds.Broker A',
      'Compra2.300,00 US$03/02/202540,5 uds.Broker B',
    ]);
  });

  it('does not repeat the portfolio when there is only one', async () => {
    await openPosition('Gamma plc');
    expect(movements()).toEqual(['Compra1.460,00 €17/02/2025100,12345678 uds.']);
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
