// @vitest-environment jsdom
import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { PClientSchema, PTransaction_Type as Type } from '../format/client_pb';
import { encryptPortfolio, fakeDropbox, fixture, PASSWORD, storeConnection } from '../testing/fakeDropbox';

const FIRST = '/Otros/ibkr.portfolio';
const SECOND = '/Otros/copia.portfolio';
const multi = () => ({ [FIRST]: fixture('multi.portfolio') });
const uuid = (index: number) => `00000000-0000-0000-0000-${String(index).padStart(12, '0')}`;
const user = userEvent.setup();

beforeEach(() => {
  vi.stubEnv('VITE_DROPBOX_APP_KEY', 'key-1');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2025, 11, 24, 12));
});

const click = async (name: string) => user.click(await screen.findByRole('button', { name }, { timeout: 4000 }));
const legend = async () =>
  within(await screen.findByRole('list', { name: 'Leyenda' }, { timeout: 4000 }))
    .getAllByRole('listitem')
    .map((item) => item.textContent!.replace(/\s/g, ' '));
/** The colour slot of each line of the legend. */
const colours = () =>
  Object.fromEntries(
    within(screen.getByRole('list', { name: 'Leyenda' }))
      .getAllByRole('listitem')
      .map((item) => [
        item.querySelector('.name')!.textContent,
        item.querySelector<HTMLElement>('.swatch')!.style.background,
      ]),
  );
const drawn = () => [...screen.getByRole('img').querySelectorAll('path')].map((path) => path.getAttribute('stroke'));
const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
const toggle = async (...names: string[]) => {
  for (const name of names) await user.click(box(name));
};
const names = () => screen.queryAllByRole('checkbox').map((input) => input.closest('label')!.textContent);

async function openScreen(files: Record<string, Uint8Array>) {
  fakeDropbox(files);
  storeConnection(...Object.keys(files));
  const view = render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  await user.type(await screen.findByLabelText('Contraseña', undefined, { timeout: 4000 }), PASSWORD);
  await click('Abrir');
  await click('Comparar');
  await screen.findByRole('list', { name: 'Leyenda' }, { timeout: 4000 });
  return view;
}

/** One deposit and these securities, without any desktop chart. */
const withSecurities = (...securities: { name: string; retired?: boolean; prices?: [string, bigint][] }[]) =>
  encryptPortfolio(
    create(PClientSchema, {
      baseCurrency: 'EUR',
      accounts: [{ uuid: 'cash', name: 'Caja', currencyCode: 'EUR' }],
      transactions: [
        { type: Type.DEPOSIT, account: 'cash', currencyCode: 'EUR', amount: 100n, date: timestampFromDate(new Date('2025-06-02T10:00Z')) },
      ],
      securities: securities.map(({ name, retired, prices }, index) => ({
        uuid: uuid(index + 1),
        name,
        isRetired: retired,
        prices: (prices ?? []).map(([date, close]) => ({ date: BigInt(Date.parse(date) / 86_400_000), close })),
      })),
    }),
    PASSWORD,
  );

describe('compare screen', () => {
  // the values of multi.json for the intervals that end on 2025-12-24
  it('compares with the benchmarks of the desktop at first', async () => {
    await openScreen(multi());
    expect(await legend()).toEqual(['ibkr+1,13 %', 'Índice-1,57 %']);
    expect(colours()).toEqual({ ibkr: 'var(--series-1)', Índice: 'var(--series-2)' });
    expect(drawn()).toEqual(['var(--series-1)', 'var(--series-2)']);
    expect(box('Índice').checked).toBe(true);
    expect(box('Beta Inc').checked).toBe(false);

    await click('1M');
    expect(await legend()).toEqual(['ibkr+1,64 %', 'Índice-0,77 %']);
    await toggle('Beta Inc', 'Delta NV');
    expect(await legend()).toEqual(['ibkr+1,64 %', 'Índice-0,77 %', 'Beta Inc+12,20 %', 'Delta NV-3,86 %']);
  });

  it('remembers the choice of each file, only as uuids, also when it is empty', async () => {
    const view = await openScreen({ ...multi(), [SECOND]: fixture('multi.portfolio') });
    await toggle('Beta Inc');
    await click('Cartera');
    await click('Comparar');
    expect(Object.keys(colours())).toEqual(['ibkr', 'Índice', 'Beta Inc']);

    await user.click(screen.getByRole('tab', { name: 'copia' }));
    await screen.findByText('copia', { selector: '.name' });
    expect(Object.keys(colours())).toEqual(['copia', 'Índice']);
    await toggle('Índice');
    expect(Object.keys(colours())).toEqual(['copia']);
    screen.getByText(/Elige.*con qué comparar/);

    const stored = Object.entries({ ...localStorage }).filter(([key]) => key.startsWith('portfolio.benchmarks'));
    expect(Object.fromEntries(stored.map(([key, value]) => [key, JSON.parse(value)]))).toEqual({
      [`portfolio.benchmarks:${FIRST}`]: [uuid(4), uuid(2)],
      [`portfolio.benchmarks:${SECOND}`]: [],
    });

    view.unmount();
    render(<App />);
    await user.type(await screen.findByLabelText('Contraseña', undefined, { timeout: 4000 }), PASSWORD);
    await click('Abrir');
    await click('Comparar');
    expect(await legend()).toEqual(['ibkr+1,13 %', 'Índice-1,57 %', 'Beta Inc-0,06 %']);
    await user.click(screen.getByRole('tab', { name: 'copia' }));
    await screen.findByText('copia', { selector: '.name' });
    expect(await legend()).toEqual(['copia+1,13 %']);
  });

  it('keeps the colour of each benchmark and gives a new one the first free colour', async () => {
    await openScreen(multi());
    await toggle('Beta Inc', 'Delta NV');
    await toggle('Índice');
    const kept = { ibkr: 'var(--series-1)', 'Beta Inc': 'var(--series-3)', 'Delta NV': 'var(--series-4)' };
    expect(colours()).toEqual(kept);
    expect(drawn()).toEqual(['var(--series-1)', 'var(--series-3)', 'var(--series-4)']);

    await click('Rendimiento');
    await click('Comparar');
    expect(colours()).toEqual(kept);

    await toggle('Alpha SE', 'Gamma plc');
    expect(colours()).toEqual({ ...kept, 'Alpha SE': 'var(--series-2)', 'Gamma plc': 'var(--series-5)' });
  });

  it('offers every security that is not retired, searchable, up to 7 at once', async () => {
    const securities = Array.from({ length: 8 }, (_, index) => ({ name: `Valor ${index + 1}` }));
    await openScreen({ [FIRST]: await withSecurities(...securities, { name: 'Índice viejo', retired: true }, { name: 'Índice' }) });
    expect(names()).toEqual(['Índice', ...securities.map(({ name }) => name)]);

    await user.type(screen.getByRole('searchbox'), 'indi');
    expect(names()).toEqual(['Índice']);
    await user.clear(screen.getByRole('searchbox'));

    await toggle(...securities.slice(0, 7).map(({ name }) => name));
    expect(await legend()).toHaveLength(8);
    expect(box('Valor 8').disabled).toBe(true);
    expect(box('Valor 7').disabled).toBe(false);
    await toggle('Valor 1');
    expect(box('Valor 8').disabled).toBe(false);
  });

  it('does not draw a benchmark without prices in the period, nor values that are not finite', async () => {
    await openScreen({
      [FIRST]: await withSecurities(
        { name: 'Sin precios' },
        { name: 'Antiguo', prices: [['2024-01-02', 100n]] },
        { name: 'A cero', prices: [['2025-06-02', 100n], ['2025-06-03', 0n], ['2025-12-01', 100n]] },
      ),
    });
    await toggle('Sin precios', 'Antiguo', 'A cero');
    expect((await legend()).slice(1)).toEqual([
      'Sin preciossin precios en el periodo',
      'Antiguosin precios en el periodo',
      'A cero-100,00 %',
    ]);
    expect(drawn()).toEqual(['var(--series-1)', 'var(--series-4)']);
    expect(document.body.textContent).not.toMatch(/NaN|∞|Infinity/);
  });

  it('drops the chosen benchmarks that are gone or retired, keeping the others in their place', async () => {
    localStorage.setItem(`portfolio.benchmarks:${FIRST}`, JSON.stringify(['gone', uuid(1), uuid(2)]));
    await openScreen({ [FIRST]: await withSecurities({ name: 'Viejo', retired: true }, { name: 'Vivo' }) });
    expect(colours()).toEqual({ ibkr: 'var(--series-1)', Vivo: 'var(--series-4)' });
  });
});
