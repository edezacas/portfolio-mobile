import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { formatDay } from './formatters';

export interface Series {
  name: string;
  color: string;
  /** ascending epoch days, one per value */
  days: number[];
  /** those not finite are left out */
  values: number[];
}

const HEIGHT = 200;
const TOP = 8;
const BOTTOM = 20;
const RIGHT = 4;
/** Widest a character of the tick labels gets. */
const CHARACTER = 6.5;

export function LineChart({
  label,
  series,
  format,
  formatTick = format,
  unit,
}: {
  label: string;
  series: Series[];
  format: (value: number) => string;
  formatTick?: (value: number) => string;
  /** the smallest span of the value axis, so that a flat series has a scale */
  unit: number;
}) {
  const [width, containerRef] = useWidth();
  const [active, setActive] = useState<number>();

  const firstDay = Math.min(...series.map((line) => line.days[0]!));
  const lastDay = Math.max(...series.map((line) => line.days.at(-1)!));
  const lines = series.map((line) => ({
    ...line,
    points: line.days.flatMap((day, index) => {
      const value = line.values[index]!;
      return Number.isFinite(value) ? [{ day, value }] : [];
    }),
  }));

  const ticks = valueTicks(lines.flatMap((line) => line.points.map((point) => point.value)), unit);
  const low = ticks[0]!;
  const high = ticks.at(-1)!;
  const left = Math.max(...ticks.map((tick) => formatTick(tick).length)) * CHARACTER + 6;
  const plot = width - left - RIGHT;
  const x = (day: number) => left + (lastDay === firstDay ? 0.5 : (day - firstDay) / (lastDay - firstDay)) * plot;
  const y = (value: number) => TOP + ((high - value) / (high - low)) * (HEIGHT - TOP - BOTTOM);

  // the range may have changed since the day was chosen
  const day = active === undefined ? undefined : Math.min(lastDay, Math.max(firstDay, active));

  const summary = lines.flatMap(({ name, points }) => {
    if (points.length === 0) return [];
    const at = (point: (typeof points)[number]) => `${format(point.value)} el ${formatDay(point.day)}`;
    return [`${name}: de ${at(points[0]!)} a ${at(points.at(-1)!)}`];
  });

  const dates: [number, 'start' | 'middle' | 'end'][] = [[firstDay, 'start']];
  if (lastDay - firstDay > 1 && width >= 240) dates.push([Math.round((firstDay + lastDay) / 2), 'middle']);
  if (lastDay > firstDay) dates.push([lastDay, 'end']);

  function point(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const position = (event.clientX - box.left - left) / plot;
    setActive(Math.round(firstDay + Math.min(1, Math.max(0, position)) * (lastDay - firstDay)));
  }

  function move(event: KeyboardEvent) {
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    setActive(day === undefined ? lastDay : Math.min(lastDay, Math.max(firstDay, day + step)));
  }

  return (
    <div className="chart" ref={containerRef}>
      <svg
        role="img"
        aria-label={[label, ...summary].join('. ')}
        tabIndex={0}
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        onPointerDown={point}
        onPointerMove={point}
        // a finger leaves when lifted, and the reading has to stay
        onPointerLeave={(event) => event.pointerType === 'mouse' && setActive(undefined)}
        onPointerCancel={() => setActive(undefined)}
        onKeyDown={move}
        onBlur={() => setActive(undefined)}
      >
        {ticks.map((tick) => (
          <line key={tick} className={tick === 0 ? 'zero' : undefined} x1={left} x2={width - RIGHT} y1={y(tick)} y2={y(tick)} />
        ))}
        {ticks.map((tick) => (
          <text key={tick} className="tick" x={left - 4} y={y(tick) + 4} textAnchor="end">
            {formatTick(tick)}
          </text>
        ))}
        {dates.map(([date, anchor]) => (
          <text key={date} x={x(date)} y={HEIGHT - 4} textAnchor={anchor}>
            {formatDay(date)}
          </text>
        ))}
        {lines.map(
          ({ name, color, points }, index) =>
            points.length > 0 && (
              <path
                key={`${index} ${name}`}
                stroke={color}
                // a closed path of one point draws a dot
                d={
                  points.map((p, i) => `${i ? 'L' : 'M'}${x(p.day)},${y(p.value)}`).join('') +
                  (points.length === 1 ? 'Z' : '')
                }
              />
            ),
        )}
        {day !== undefined && <line className="cursor" x1={x(day)} x2={x(day)} y1={TOP} y2={HEIGHT - BOTTOM} />}
      </svg>

      {/* on the side away from the day it describes */}
      <div role="status" className="tooltip" style={day !== undefined && x(day) > width / 2 ? { left } : { right: RIGHT }}>
        {day !== undefined && (
          <>
            <strong>{formatDay(day)}</strong>
            <ul>
              {lines.map(({ name, color, points }, index) => {
                const found = points.find((p) => p.day === day);
                return (
                  <li key={`${index} ${name}`} className="key">
                    <span className="swatch" style={{ background: color }} />
                    <span className="ellipsis">{name}</span>
                    <span className="number">{found ? format(found.value) : '—'}</span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

/** About four round steps that cover the values and zero. */
function valueTicks(values: number[], unit: number): number[] {
  let low = values.reduce((a, b) => Math.min(a, b), 0);
  let high = values.reduce((a, b) => Math.max(a, b), 0);
  if (high - low < unit) {
    const centre = (low + high) / 2;
    low = centre - unit / 2;
    high = centre + unit / 2;
  }
  const rough = (high - low) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = magnitude * [1, 2, 5, 10].find((factor) => factor * magnitude >= rough)!;
  const first = Math.floor(low / step);
  // adding 0 turns -0 into 0
  return Array.from({ length: Math.ceil(high / step) - first + 1 }, (_, index) => (first + index) * step + 0);
}

/** The width of the element the returned ref is given to. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry!.contentRect.width > 0) setWidth(entry!.contentRect.width);
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);

  return [width, ref] as const;
}
