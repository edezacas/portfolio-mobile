import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { formatDay } from './formatters';

export interface Series {
  name: string;
  color: string;
  /** ascending epoch days, one per value */
  days: number[];
  /** those not finite are left out */
  values: number[];
}

export interface Mark {
  day: number;
  hollow: boolean;
}

/** Widest a character of the tick labels gets. */
const CHARACTER = 6.5;

export function LineChart({
  label,
  series,
  format,
  formatTick = format,
  unit,
  day: chosen,
  onDay,
  plain = false,
  height: usual = plain ? 130 : 380,
  fit = false,
  level,
  marks = [],
}: {
  label: string;
  series: Series[];
  format: (value: number) => string;
  formatTick?: (value: number) => string;
  /** the smallest span of the value axis, so that a flat series has a scale */
  unit: number;
  /** the day being read, marked in the chart */
  day: number | undefined;
  onDay: (day: number | undefined) => void;
  /** only the lines, from edge to edge */
  plain?: boolean;
  /** with the phone upright; on its side the styles fit it to the screen */
  height?: number;
  /** the scale covers only the values, not zero */
  fit?: boolean;
  /** a value to compare them with, which the scale covers too */
  level?: number;
  /** days to point out on the first line */
  marks?: Mark[];
}) {
  const [{ width, height }, containerRef] = useSize(usual);
  const top = 8;
  const bottom = plain ? 8 : 20;
  const right = plain ? 0 : 4;

  const firstDay = Math.min(...series.map((line) => line.days[0]!));
  const lastDay = Math.max(...series.map((line) => line.days.at(-1)!));
  const lines = series.map((line) => ({
    ...line,
    points: line.days.flatMap((day, index) => {
      const value = line.values[index]!;
      return Number.isFinite(value) ? [{ day, value }] : [];
    }),
  }));

  const values = lines.flatMap((line) => line.points.map((point) => point.value));
  if (level !== undefined) values.push(level);
  const ticks = fit ? range(values, unit) : valueTicks(values, unit);
  const low = ticks[0]!;
  const high = ticks.at(-1)!;
  const left = plain ? 0 : Math.max(...ticks.map((tick) => formatTick(tick).length)) * CHARACTER + 6;
  const plot = width - left - right;
  const x = (day: number) => left + (lastDay === firstDay ? 0.5 : (day - firstDay) / (lastDay - firstDay)) * plot;
  const y = (value: number) => top + ((high - value) / (high - low)) * (height - top - bottom);

  const spots = marks.flatMap((mark) => {
    const at = lines[0]?.points.find((point) => point.day === mark.day);
    return at ? [{ ...mark, ...at }] : [];
  });
  // smaller when there are many, as with a purchase every month
  const radius = Math.max(2, Math.min(4.5, plot / spots.length / 3));

  // the range may have changed since the day was chosen
  const day = chosen === undefined ? undefined : Math.min(lastDay, Math.max(firstDay, chosen));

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
    onDay(Math.round(firstDay + Math.min(1, Math.max(0, position)) * (lastDay - firstDay)));
  }

  function move(event: KeyboardEvent) {
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    onDay(day === undefined ? lastDay : Math.min(lastDay, Math.max(firstDay, day + step)));
  }

  return (
    <div
      className={plain ? 'chart plain' : 'chart'}
      style={{ '--height': `${usual}px` } as CSSProperties}
      ref={containerRef}
    >
      <svg
        role="img"
        aria-label={[label, ...summary].join('. ')}
        tabIndex={0}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        onPointerDown={point}
        onPointerMove={point}
        // a finger leaves when lifted, and the reading has to stay
        onPointerLeave={(event) => event.pointerType === 'mouse' && onDay(undefined)}
        onPointerCancel={() => onDay(undefined)}
        onKeyDown={move}
        onBlur={() => onDay(undefined)}
      >
        {!plain && (
          <>
            {ticks.map((tick) => (
              <line key={tick} className={tick === 0 ? 'zero' : undefined} x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} />
            ))}
            {ticks.map((tick) => (
              <text key={tick} className="tick" x={left - 4} y={y(tick) + 4} textAnchor="end">
                {formatTick(tick)}
              </text>
            ))}
            {dates.map(([date, anchor]) => (
              <text key={date} x={x(date)} y={height - 4} textAnchor={anchor}>
                {formatDay(date)}
              </text>
            ))}
          </>
        )}
        {plain &&
          lines.map(
            ({ name, color, points }) =>
              points.length > 1 && (
                <polygon
                  key={name}
                  fill={color}
                  points={[
                    `${x(points[0]!.day)},${height}`,
                    ...points.map((p) => `${x(p.day)},${y(p.value)}`),
                    `${x(points.at(-1)!.day)},${height}`,
                  ].join(' ')}
                />
              ),
          )}
        {level !== undefined && <line className="level" x1={left} x2={width - right} y1={y(level)} y2={y(level)} />}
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
        {spots.map((spot, index) => (
          <circle
            key={index}
            className={spot.hollow ? 'hollow' : undefined}
            // whole also at the edges
            cx={Math.min(width - radius - 1, Math.max(radius + 1, x(spot.day)))}
            cy={y(spot.value)}
            r={radius}
          />
        ))}
        {day !== undefined && <line className="cursor" x1={x(day)} x2={x(day)} y1={top} y2={height - bottom} />}
      </svg>
    </div>
  );
}

/** Whether a level leaves at least half of the height to the values when the scale covers it too. */
export function isNear(level: number, values: number[]): boolean {
  const low = values.reduce((a, b) => Math.min(a, b), Infinity);
  const high = values.reduce((a, b) => Math.max(a, b), -Infinity);
  return level >= low - (high - low) && level <= high + (high - low);
}

/** The lowest and the highest value, at least `unit` apart. */
function range(values: number[], unit: number): [number, number] {
  const low = values.reduce((a, b) => Math.min(a, b));
  const high = values.reduce((a, b) => Math.max(a, b));
  if (high - low >= unit) return [low, high];
  const centre = (low + high) / 2;
  return [centre - unit / 2, centre + unit / 2];
}

/** About four round steps that cover the values and zero. */
function valueTicks(values: number[], unit: number): number[] {
  const [low, high] = range([0, ...values], unit);
  const rough = (high - low) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = magnitude * [1, 2, 5, 10].find((factor) => factor * magnitude >= rough)!;
  const first = Math.floor(low / step);
  // adding 0 turns -0 into 0
  return Array.from({ length: Math.ceil(high / step) - first + 1 }, (_, index) => (first + index) * step + 0);
}

/** The size of the element the returned ref is given to. */
function useSize(height: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 360, height });

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);

  return [size, ref] as const;
}
