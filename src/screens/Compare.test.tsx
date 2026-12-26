// @vitest-environment jsdom
import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { PClientSchema, PTransaction_Type as Type } from '../format/client_pb';
import { openPortfolioFile } from '../format/portfolioFile';
import { datedPortfolio, encryptPortfolio, fakeDropbox, fixture, PASSWORD, storeConnection } from '../testing/fakeDropbox';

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
    // the name and the figure; the price date is checked apart
    .map((item) => `${item.querySelector('.name')!.textContent}${item.querySelector('.number')!.textContent}`.replace(/\s/g, ' '));
/** The price date of each line of the legend. */
const priceDates = () =>
  Object.fromEntries(
    within(screen.getByRole('list', { name: 'Leyenda' }))
      .getAllByRole('listitem')
      .map((item) => [item.querySelector('.name')!.textContent, item.querySelector('.priced')?.textContent]),
  );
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
/** Opens the choice of benchmarks, over the comparison. */
const references = () => click('Cambiar referencias');
const toggle = async (...names: string[]) => {
  await references();
  for (const name of names) await user.click(box(name));
  await click('Cerrar');
};
const switchTo = async (name: string) => {
  await click('Cerrar comparación');
  await user.selectOptions(screen.getByLabelText('Fichero'), name);
  await click('Comparar');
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
  it('draws a benchmark whose currency only has rates in the file', async () => {
    const day = (date: string) => BigInt(Date.parse(date) / 86_400_000);
    const client = create(PClientSchema, {
      baseCurrency: 'EUR',
      accounts: [{ uuid: 'cash', name: 'Caja', currencyCode: 'EUR' }],
      transactions: [
        { type: Type.DEPOSIT, account: 'cash', currencyCode: 'EUR', amount: 100n, date: timestampFromDate(new Date('2025-06-02T10:00Z')) },
      ],
      securities: [
        {
          uuid: 'twd',
          name: 'Taiwan',
          currencyCode: 'TWD',
          prices: [
            { date: day('2025-06-02'), close: 100_000_000n },
            { date: day('2025-12-01'), close: 150_000_000n },
          ],
        },
        { uuid: 'fx', name: 'EUR/TWD', currencyCode: 'EUR', targetCurrencyCode: 'TWD', prices: [{ date: day('2025-06-02'), close: 3_200_000_000n }] },
      ],
    });
    await openScreen({ [FIRST]: await encryptPortfolio(client, PASSWORD) });
    await toggle('Taiwan');
    expect((await legend())[1]).toBe('Taiwan+50,00 %');
  });

  // the values of multi.json for the intervals that end on 2025-12-24
  it('compares with the benchmarks of the desktop at first', async () => {
    await openScreen(multi());
    expect(await legend()).toEqual(['ibkr+1,13 %', 'Índice-1,57 %']);
    expect(colours()).toEqual({ ibkr: 'var(--series-1)', Índice: 'var(--series-2)' });
    expect(drawn()).toEqual(['var(--series-1)', 'var(--series-2)']);
    await references();
    expect(box('Índice').checked).toBe(true);
    expect(box('Beta Inc').checked).toBe(false);
    await click('Cerrar');

    await click('1M');
    expect(await legend()).toEqual(['ibkr+1,64 %', 'Índice-0,77 %']);
    await toggle('Beta Inc', 'Delta NV');
    expect(await legend()).toEqual(['ibkr+1,64 %', 'Índice-0,77 %', 'Beta Inc+12,20 %', 'Delta NV-3,86 %']);
  });

  it('remembers the choice of each file, only as uuids, also when it is empty', async () => {
    const view = await openScreen({ ...multi(), [SECOND]: fixture('multi.portfolio') });
    await toggle('Beta Inc');
    await click('Cerrar comparación');
    await click('Comparar');
    expect(Object.keys(colours())).toEqual(['ibkr', 'Índice', 'Beta Inc']);

    await switchTo('copia');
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
    await switchTo('copia');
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

    await click('Cerrar comparación');
    await click('Comparar');
    expect(colours()).toEqual(kept);

    await toggle('Alpha SE', 'Gamma plc');
    expect(colours()).toEqual({ ...kept, 'Alpha SE': 'var(--series-2)', 'Gamma plc': 'var(--series-5)' });
  });

  it('offers every security that is not retired, searchable, up to 7 at once', async () => {
    const securities = Array.from({ length: 8 }, (_, index) => ({ name: `Valor ${index + 1}` }));
    await openScreen({ [FIRST]: await withSecurities(...securities, { name: 'Índice viejo', retired: true }, { name: 'Índice' }) });
    await references();
    expect(names()).toEqual(['Índice', ...securities.map(({ name }) => name)]);

    await user.type(screen.getByRole('searchbox'), 'indi');
    expect(names()).toEqual(['Índice']);
    await click('Cerrar');

    await toggle(...securities.slice(0, 7).map(({ name }) => name));
    expect(await legend()).toHaveLength(8);
    await references();
    expect(box('Valor 8').disabled).toBe(true);
    expect(box('Valor 7').disabled).toBe(false);
    await user.click(box('Valor 1'));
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

  it('reads every line on a day of the chart', async () => {
    await openScreen({
      [FIRST]: await withSecurities({ name: 'Tardío', prices: [['2025-06-10', 100n], ['2025-06-12', 150n]] }),
    });
    await toggle('Tardío');
    screen.getByText('Hasta el 24/12/2025');
    screen.getByRole('img').focus();
    // from 24/12/2025 back to 12/06/2025
    await user.keyboard('{ArrowLeft>196}');
    screen.getByText('Hasta el 12/06/2025');
    expect(await legend()).toEqual(['ibkr0,00 %', 'Tardío+50,00 %']);
    await user.keyboard('{ArrowLeft>400}');
    expect((await legend())[1]).toBe('Tardío—');

    await click('6M');
    screen.getByText('Hasta el 24/12/2025');
  });

  // the gain of multi.json for the interval that ends on 2025-12-24
  it('shows only the gain of the portfolio in euros, which the benchmarks do not have', async () => {
    await openScreen(multi());
    await click('€');
    expect(await legend()).toEqual(['ibkr+337,38 €']);
    expect(drawn()).toEqual(['var(--series-1)']);
    screen.getByText(/sin ingresos ni retiradas/);
    expect(screen.queryByRole('button', { name: 'Cambiar referencias' })).toBeNull();

    await click('%');
    expect(await legend()).toEqual(['ibkr+1,13 %', 'Índice-1,57 %']);
  });

  it('hides the gain also in the scale and the description of the chart, but not the returns', async () => {
    await openScreen(multi());
    await click('Ocultar importes');
    expect(await legend()).toEqual(['ibkr+1,13 %', 'Índice-1,57 %']);
    await click('€');
    expect(await legend()).toEqual(['ibkr•••• €']);
    const chart = screen.getByRole('img');
    expect(chart.getAttribute('aria-label')!.replace(/\s/g, ' ')).toBe(
      'Ganancia (EUR). ibkr: de •••• € el 07/01/2025 a •••• € el 24/12/2025',
    );
    expect(chart.textContent).not.toContain('€');
  });

  it('dates each drawn line with its own last price', async () => {
    await openScreen({ [FIRST]: await datedPortfolio() });
    await toggle('Referencia', 'Con último', 'Último viejo', 'Con futuro');
    expect(priceDates()).toEqual({
      ibkr: 'precio a 10/12/2025',
      Referencia: 'precio a 02/11/2025',
      'Con último': 'precio a 22/12/2025',
      'Último viejo': 'precio a 12/12/2025',
      'Con futuro': 'precio a 15/12/2025',
    });

    // its last price is before the period, so it is not drawn
    await click('1M');
    expect(priceDates().Referencia).toBeUndefined();
    expect(priceDates()['Con último']).toBe('precio a 22/12/2025');
  });

  it('gives the portfolio no price date with nothing held today', async () => {
    await openScreen({ [FIRST]: await datedPortfolio({ held: false }) });
    expect(priceDates()).toEqual({ ibkr: undefined });
  });

  it('says that a benchmark has no exchange rate and draws the others', async () => {
    const { client } = await openPortfolioFile(fixture('multi.portfolio'), PASSWORD);
    const { securities } = create(PClientSchema, {
      securities: [
        {
          uuid: 'twd',
          name: 'Taiwan',
          currencyCode: 'TWD',
          prices: [
            { date: 20241n, close: 100n },
            { date: 20440n, close: 200n },
          ],
        },
        { uuid: 'thb', name: 'Siam', currencyCode: 'THB' },
      ],
    });
    client.securities.push(...securities);
    await openScreen({ [FIRST]: await encryptPortfolio(client, PASSWORD) });
    await toggle('Taiwan', 'Siam');

    expect(await legend()).toEqual(['ibkr+1,13 %', 'Índice-1,57 %', 'Taiwansin tipo de cambio', 'Siamsin tipo de cambio']);
    expect(drawn()).toEqual(['var(--series-1)', 'var(--series-2)']);
    expect(priceDates().Taiwan).toBeUndefined();
  });

  it('drops the chosen benchmarks that are gone or retired, keeping the others in their place', async () => {
    localStorage.setItem(`portfolio.benchmarks:${FIRST}`, JSON.stringify(['gone', uuid(1), uuid(2)]));
    await openScreen({ [FIRST]: await withSecurities({ name: 'Viejo', retired: true }, { name: 'Vivo' }) });
    expect(colours()).toEqual({ ibkr: 'var(--series-1)', Vivo: 'var(--series-4)' });
  });
});
