// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { formatDay } from './formatters';
import { isNear, LineChart, type Series } from './LineChart';

// 2025-01-06 is day 20094
const DAY = 20094;
const series = (name: string, from: number, values: number[]): Series => ({
  name,
  color: 'red',
  days: values.map((_, index) => from + index),
  values,
});
function Chart({ series }: { series: Series[] }) {
  const [day, setDay] = useState<number>();
  return (
    <>
      <LineChart label="Precios" unit={1} format={(value) => `v${value}`} series={series} day={day} onDay={setDay} />
      <output>{day !== undefined && formatDay(day)}</output>
    </>
  );
}
const chart = (...lines: Series[]) => render(<Chart series={lines} />);
const reading = () => screen.getByRole('status').textContent;
const svg = () => screen.getByRole('img');
/** The points of each drawn line. */
const points = () =>
  [...svg().querySelectorAll('path')].map((path) =>
    [...path.getAttribute('d')!.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map(([, x, y]) => [Number(x), Number(y)]),
  );
const late = () => chart(series('Uno', DAY, [1, 2, 3, 4, 5]), series('Dos', DAY + 2, [30, 40, 50, 60, 70]));

describe('LineChart', () => {
  it('places each day by date, also for a series that starts and ends later', () => {
    late();
    const [one, two] = points();
    expect(two![0]![0]).toBeCloseTo(one![2]![0]!, 6);
    expect(two!.at(-1)![0]!).toBeGreaterThan(one!.at(-1)![0]!);
  });

  it('tells the day under the keyboard, moving with the arrows', async () => {
    const user = userEvent.setup();
    late();
    expect(reading()).toBe('');
    svg().focus();

    await user.keyboard('{ArrowLeft}');
    expect(reading()).toBe('12/01/2025');
    await user.keyboard('{ArrowLeft>4}');
    expect(reading()).toBe('08/01/2025');
    await user.keyboard('{ArrowLeft}');
    expect(reading()).toBe('07/01/2025');
    await user.keyboard('{ArrowRight}');
    expect(reading()).toBe('08/01/2025');
    await user.keyboard('{ArrowLeft>9}');
    expect(reading()).toBe('06/01/2025');
    await user.keyboard('{ArrowRight>9}');
    expect(reading()).toBe('12/01/2025');
  });

  it('tells the day under the pointer', () => {
    chart(series('Uno', DAY, [1, 2]), series('Dos', DAY + 1, [30, 40]));
    vi.spyOn(svg(), 'getBoundingClientRect').mockReturnValue({ left: 100, width: 360 } as DOMRect);

    fireEvent.pointerMove(svg(), { clientX: 0 });
    expect(reading()).toBe('06/01/2025');
    fireEvent.pointerMove(svg(), { clientX: 305 });
    expect(reading()).toBe('07/01/2025');
    fireEvent.pointerDown(svg(), { clientX: 900 });
    expect(reading()).toBe('08/01/2025');
  });

  it('sums itself up with the first and the last value of each series', () => {
    late();
    expect(svg().getAttribute('aria-label')).toBe(
      'Precios. Uno: de v1 el 06/01/2025 a v5 el 10/01/2025. Dos: de v30 el 08/01/2025 a v70 el 12/01/2025',
    );
  });

  it('leaves values that are not finite out of the line, the scale and the summary', () => {
    chart(series('Uno', DAY, [1, 3, NaN, Infinity, -Infinity]), series('Dos', DAY, [NaN, NaN]));

    expect(points().map((line) => line.length)).toEqual([2]);
    expect(svg().outerHTML).not.toMatch(/NaN|Infinity/);
    expect(svg().getAttribute('aria-label')).toBe('Precios. Uno: de v1 el 06/01/2025 a v3 el 07/01/2025');
  });

  describe('fitted to its values', () => {
    const fitted = (values: number[], props: Partial<Parameters<typeof LineChart>[0]> = {}) =>
      render(
        <LineChart
          plain
          fit
          height={250}
          label="Precio"
          unit={1}
          format={String}
          series={[series('Uno', DAY, values)]}
          day={undefined}
          onDay={() => {}}
          {...props}
        />,
      );
    const heights = () => points()[0]!.map(([, y]) => y!);

    it('takes the whole height, without going down to zero', () => {
      fitted([100, 110, 105]);
      const [first, top, middle] = heights();
      expect(top).toBeLessThan(25);
      expect(first).toBeGreaterThan(200);
      expect(middle).toBeCloseTo((first! + top!) / 2, 6);
    });

    it('makes room for the level it is compared with', () => {
      fitted([100, 110], { level: 95 });
      const level = Number(svg().querySelector('line.level')!.getAttribute('y1'));
      const [first, top] = heights();
      // from 110 down to 95 there is half as much again as down to 100
      expect((level - top!) / (first! - top!)).toBeCloseTo(1.5, 6);
      expect(level).toBeLessThan(250);
    });

    it('puts the marks on the line, within the edges, and leaves out those of other days', () => {
      fitted([100, 110, 105], {
        marks: [{ day: DAY, hollow: false }, { day: DAY + 1, hollow: true }, { day: DAY + 9, hollow: false }],
      });
      const marks = [...svg().querySelectorAll('circle')];
      expect(marks.map((mark) => Number(mark.getAttribute('cy')))).toEqual(heights().slice(0, 2));
      expect(marks.map((mark) => mark.classList.contains('hollow'))).toEqual([false, true]);
      expect(Number(marks[0]!.getAttribute('cx'))).toBeGreaterThan(0);
    });

    it('keeps a usable scale when the price does not move', () => {
      fitted([100, 100]);
      expect(svg().outerHTML).not.toMatch(/NaN|Infinity/);
    });
  });

  it('tells whether a level is near enough to leave half of the height to the values', () => {
    expect(isNear(91, [100, 110])).toBe(true);
    expect(isNear(119, [100, 110])).toBe(true);
    expect(isNear(89, [100, 110])).toBe(false);
    expect(isNear(121, [100, 110])).toBe(false);
  });

  it.each([
    ['a flat series', [0, 0, 0]],
    ['a flat series away from zero', [5, 5, 5]],
    ['a single point', [0]],
    ['no finite value', [NaN]],
  ])('keeps a usable scale with %s', (_, values) => {
    chart(series('Uno', DAY, values));
    expect(svg().outerHTML).not.toMatch(/NaN|Infinity/);
    expect(svg().querySelectorAll('line').length).toBeGreaterThanOrEqual(3);
    for (const [x, y] of points().flat()) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(200);
    }
  });
});
