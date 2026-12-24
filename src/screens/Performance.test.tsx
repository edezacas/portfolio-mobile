// @vitest-environment jsdom
import { create } from '@bufbuild/protobuf';
import { render, screen, within } from '@testing-library/react';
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
const region = (name: string) => screen.findByRole('region', { name }, { timeout: 4000 });
const figure = async (name: string) =>
  within(await region(name))
    .getByTestId('figure')
    .textContent!.replace(/\s/g, ' ');
const figures = async () => [await figure('Rentabilidad (%)'), await figure('Ganancia (EUR)')];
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
  await click('Rendimiento');
}

describe('performance screen', () => {
  // the values of multi.json for the intervals that end on 2025-12-24
  it('shows the last performance and gain of the desktop, one year by default', async () => {
    await openScreen({ [FIRST]: fixture('multi.portfolio') });
    expect(await figures()).toEqual(['+1,13 %', '+337,38 €']);
    expect(pressed()).toEqual(['1A']);
    expect(within(await region('Ganancia (EUR)')).getByText(/sin ingresos ni retiradas/)).toBeTruthy();
    expect(screen.getAllByRole('img').map((chart) => chart.getAttribute('aria-label')!.replace(/\s/g, ' '))).toEqual([
      'Rentabilidad (%). Rentabilidad: de 0,00 % el 07/01/2025 a +1,13 % el 24/12/2025',
      'Ganancia (EUR). Ganancia: de 0,00 € el 07/01/2025 a +337,38 € el 24/12/2025',
    ]);

    await click('1M');
    expect(await figures()).toEqual(['+1,64 %', '+449,18 €']);
    expect(pressed()).toEqual(['1M']);
  });

  it('dates the prices like the holdings: the newest among what is held today', async () => {
    await openScreen({ [FIRST]: await datedPortfolio() });
    await screen.findByText('Precios a 10/12/2025');
    await click('Cartera');
    await screen.findByText('Precios a 10/12/2025');
  });

  it('shows no price date with nothing held today', async () => {
    await openScreen({ [FIRST]: await datedPortfolio({ held: false }) });
    await region('Rentabilidad (%)');
    expect(screen.queryByText(/Precios a/)).toBeNull();
  });

  it('offers the periods in order', async () => {
    await openScreen({ [FIRST]: fixture('multi.portfolio') });
    await region('Rentabilidad (%)');
    const buttons = within(screen.getByRole('group', { name: 'Periodo' })).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['1M', '6M', 'Este año', '1A', '3A', 'Todo']);
  });

  it('keeps the period when changing screen or file', async () => {
    await openScreen({ [FIRST]: fixture('multi.portfolio'), [SECOND]: fixture('multi.portfolio') });
    await click('1M');
    await click('Cartera');
    await click('Rendimiento');
    expect(pressed()).toEqual(['1M']);

    await user.click(screen.getByRole('tab', { name: 'copia' }));
    expect(await figures()).toEqual(['+1,64 %', '+449,18 €']);
    expect(pressed()).toEqual(['1M']);

    await click('Comparar');
    expect(pressed()).toEqual(['1M']);
  });

  it('says so instead of drawing empty charts when there are no transactions', async () => {
    await openScreen({ [FIRST]: await encryptPortfolio(create(PClientSchema, { baseCurrency: 'EUR' }), PASSWORD) });
    await screen.findByText(/todavía no tiene operaciones/i);
    expect(screen.queryByRole('img')).toBeNull();
    await click('Comparar');
    await screen.findByText(/todavía no tiene operaciones/i);
    expect(screen.queryByRole('img')).toBeNull();
  });
});
