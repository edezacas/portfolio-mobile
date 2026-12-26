// @vitest-environment jsdom
import { create } from '@bufbuild/protobuf';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { PClientSchema } from '../format/client_pb';
import { datedPortfolio, encryptPortfolio, fakeDropbox, fixture, PASSWORD, storeConnection } from '../testing/fakeDropbox';

const FIRST = '/Otros/ibkr.portfolio';
const SECOND = '/Otros/copia.portfolio';
const user = userEvent.setup();

beforeEach(() => {
  vi.stubEnv('VITE_DROPBOX_APP_KEY', 'key-1');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2025, 11, 24, 12));
});

const click = async (name: string) => user.click(await screen.findByRole('button', { name }, { timeout: 4000 }));
const text = async (id: string) =>
  (await screen.findByTestId(id, undefined, { timeout: 4000 })).textContent!.replace(/\s/g, ' ');
const gain = () => text('gain');
const switchTo = (name: string) => user.selectOptions(screen.getByLabelText('Fichero'), name);
const pressed = () =>
  within(screen.getByRole('group', { name: 'Periodo' }))
    .getAllByRole('button')
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.textContent);

async function openScreen(files: Record<string, Uint8Array>) {
  fakeDropbox(files);
  storeConnection(...Object.keys(files));
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  await user.type(await screen.findByLabelText('Contraseña', undefined, { timeout: 4000 }), PASSWORD);
  await click('Abrir');
}

describe('home screen', () => {
  // the values of multi.json for the intervals that end on 2025-12-24
  it('shows the last performance and gain of the desktop, this year by default', async () => {
    await openScreen({ [FIRST]: fixture('multi.portfolio') });
    expect(await gain()).toBe('+337,38 € +1,13 % este año');
    expect(pressed()).toEqual(['Este año']);
    expect(screen.getByRole('img').getAttribute('aria-label')!.replace(/\s/g, ' ')).toBe(
      'Rentabilidad (%). Rentabilidad: de 0,00 % el 07/01/2025 a +1,13 % el 24/12/2025',
    );

    await click('1M');
    expect(await gain()).toBe('+449,18 € +1,64 % en el último mes');
    expect(pressed()).toEqual(['1M']);
  });

  it('reads the gain up to a day of the chart, without touching the total, until the period changes', async () => {
    await openScreen({ [FIRST]: fixture('multi.portfolio') });
    await gain();
    screen.getByRole('img').focus();
    await user.keyboard('{ArrowLeft}');
    expect(await gain()).toBe('+337,38 € +1,13 % hasta el 24/12/2025');
    await user.keyboard('{ArrowLeft>400}');
    expect(await gain()).toBe('0,00 € 0,00 % hasta el 07/01/2025');
    expect(await text('total')).toBe('27.862,37 €');

    await click('1M');
    expect(await gain()).toBe('+449,18 € +1,64 % en el último mes');
  });

  it('gives each position its share of the total', async () => {
    await openScreen({ [FIRST]: fixture('multi.portfolio') });
    const broker = await screen.findByRole('region', { name: /Broker A/ }, { timeout: 4000 });
    const rows = within(broker).getAllByRole('listitem').map((row) => row.textContent!.replace(/\s/g, ' '));
    // 850,02 € and 604,27 € of 27.862,37 €
    expect(rows.find((row) => row.startsWith('Alpha SE'))).toContain('3,1 %');
    expect(rows.find((row) => row.startsWith('Beta Inc'))).toContain('2,2 %');
  });

  describe('return of each position', () => {
    // the values of multi.json for the intervals that end on 2025-12-24
    const row = async (portfolio: RegExp, name: string) => {
      const region = await screen.findByRole('region', { name: portfolio }, { timeout: 4000 });
      return within(region).getByText(name).closest('li')!;
    };
    const content = (element: HTMLElement) => element.textContent!.replace(/\s/g, ' ');

    it('is that of the period, in the currency of the file', async () => {
      await openScreen({ [FIRST]: fixture('multi.portfolio') });
      expect(content(await row(/Broker A/, 'Beta Inc'))).toContain('+13,84 %');
      // that of the security over the whole file
      expect(content(await row(/Broker B/, 'Beta Inc'))).toContain('+13,84 %');
      await click('1M');
      expect(content(await row(/Broker A/, 'Beta Inc'))).toContain('+11,82 %');
    });

    it('goes last, away from the weight, with an arrow up or down', async () => {
      await openScreen({ [FIRST]: fixture('multi.portfolio') });
      const details = (item: HTMLElement) => item.querySelector<HTMLElement>('.details')!;
      const falls = (item: HTMLElement) => details(item).querySelector('.return svg')!.classList.contains('down');

      const beta = await row(/Broker A/, 'Beta Inc');
      expect(content(details(beta))).toMatch(/^2,2 %10,25 × .*\+13,84 %$/);
      expect(falls(beta)).toBe(false);
      const epsilon = await row(/Broker B/, 'Epsilon Corp');
      expect(content(details(epsilon))).toMatch(/-0,55 %$/);
      expect(falls(epsilon)).toBe(true);
    });
  });

  it('hides the amounts and the shares, also the next time, until asked to show them', async () => {
    await openScreen({ [FIRST]: fixture('multi.portfolio') });
    await gain();
    await click('Ocultar importes');
    cleanup();
    await openScreen({ [FIRST]: fixture('multi.portfolio') });
    expect(await text('total')).toBe('•••• €');
    expect(await gain()).toBe('•••• € +1,13 % este año');
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent!.replace(/\s/g, ' '));
    expect(rows.find((row) => row.startsWith('Beta Inc'))).toMatch(/^Beta Inc•••• €2,2 %•••• × \d.*\+13,84 %$/);
    // the subtotals and balances too: the only amounts left are the market prices
    const page = screen.getByRole('main').textContent!.replace(/\s/g, ' ');
    expect(page.replace(/× [\d.,]+/g, '')).not.toMatch(/\d (€|US\$|£|GBP)/);

    await click('Mostrar importes');
    expect(await text('total')).toBe('27.862,37 €');
    expect(localStorage.getItem('portfolio.amountsHidden')).toBeNull();
  });

  it('dates the prices: the newest among what is held today', async () => {
    await openScreen({ [FIRST]: await datedPortfolio() });
    await screen.findByText('Precios a 10/12/2025', undefined, { timeout: 4000 });
  });

  it('shows no price date with nothing held today', async () => {
    await openScreen({ [FIRST]: await datedPortfolio({ held: false }) });
    await gain();
    expect(screen.queryByText(/Precios a/)).toBeNull();
  });

  it('offers the periods in order', async () => {
    await openScreen({ [FIRST]: fixture('multi.portfolio') });
    await gain();
    const buttons = within(screen.getByRole('group', { name: 'Periodo' })).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['1M', '6M', 'Este año', '1A', '3A', 'Todo']);
  });

  it('keeps the period when changing screen or file', async () => {
    await openScreen({ [FIRST]: fixture('multi.portfolio'), [SECOND]: fixture('multi.portfolio') });
    await click('1M');
    await switchTo('copia');
    expect(await gain()).toBe('+449,18 € +1,64 % en el último mes');
    expect(pressed()).toEqual(['1M']);

    await click('Comparar');
    expect(pressed()).toEqual(['1M']);
    await click('6M');
    await click('Cerrar comparación');
    expect(pressed()).toEqual(['6M']);
  });

  it('says so instead of drawing empty charts when there are no transactions', async () => {
    await openScreen({ [FIRST]: await encryptPortfolio(create(PClientSchema, { baseCurrency: 'EUR' }), PASSWORD) });
    await screen.findByText(/todavía no tiene operaciones/i, undefined, { timeout: 4000 });
    expect(screen.queryByRole('img')).toBeNull();
    await click('Comparar');
    await screen.findByText(/todavía no tiene operaciones/i);
    expect(screen.queryByRole('img')).toBeNull();
  });
});
