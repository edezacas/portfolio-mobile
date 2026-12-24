// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LineChart, type Series } from './LineChart';

// 2025-01-06 is day 20094
const DAY = 20094;
const series = (name: string, from: number, values: number[]): Series => ({
  name,
  color: 'red',
  days: values.map((_, index) => from + index),
  values,
});
const chart = (...lines: Series[]) =>
  render(<LineChart label="Precios" unit={1} format={(value) => `v${value}`} series={lines} />);
const tooltip = () => screen.getByRole('status').textContent;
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

  it('shows the values of the day under the keyboard, moving with the arrows', async () => {
    const user = userEvent.setup();
    late();
    expect(tooltip()).toBe('');
    svg().focus();

    await user.keyboard('{ArrowLeft}');
    expect(tooltip()).toBe('12/01/2025Uno—Dosv70');
    await user.keyboard('{ArrowLeft>4}');
    expect(tooltip()).toBe('08/01/2025Unov3Dosv30');
    await user.keyboard('{ArrowLeft}');
    expect(tooltip()).toBe('07/01/2025Unov2Dos—');
    await user.keyboard('{ArrowRight}');
    expect(tooltip()).toBe('08/01/2025Unov3Dosv30');
    await user.keyboard('{ArrowLeft>9}');
    expect(tooltip()).toBe('06/01/2025Unov1Dos—');
    await user.keyboard('{ArrowRight>9}');
    expect(tooltip()).toBe('12/01/2025Uno—Dosv70');
  });

  it('shows the day under the pointer', () => {
    chart(series('Uno', DAY, [1, 2]), series('Dos', DAY + 1, [30, 40]));
    vi.spyOn(svg(), 'getBoundingClientRect').mockReturnValue({ left: 100, width: 360 } as DOMRect);

    fireEvent.pointerMove(svg(), { clientX: 0 });
    expect(tooltip()).toBe('06/01/2025Unov1Dos—');
    fireEvent.pointerMove(svg(), { clientX: 305 });
    expect(tooltip()).toBe('07/01/2025Unov2Dosv30');
    fireEvent.pointerDown(svg(), { clientX: 900 });
    expect(tooltip()).toBe('08/01/2025Uno—Dosv40');
  });

  it('sums itself up with the first and the last value of each series', () => {
    late();
    expect(svg().getAttribute('aria-label')).toBe(
      'Precios. Uno: de v1 el 06/01/2025 a v5 el 10/01/2025. Dos: de v30 el 08/01/2025 a v70 el 12/01/2025',
    );
  });

  it('leaves values that are not finite out of the line, the scale and the figures', async () => {
    const user = userEvent.setup();
    chart(series('Uno', DAY, [1, 3, NaN, Infinity, -Infinity]), series('Dos', DAY, [NaN, NaN]));

    expect(points().map((line) => line.length)).toEqual([2]);
    expect(svg().outerHTML).not.toMatch(/NaN|Infinity/);
    expect(svg().getAttribute('aria-label')).toBe('Precios. Uno: de v1 el 06/01/2025 a v3 el 07/01/2025');
    svg().focus();
    await user.keyboard('{ArrowLeft}');
    expect(tooltip()).toBe('10/01/2025Uno—Dos—');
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
