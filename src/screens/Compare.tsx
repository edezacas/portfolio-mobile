import { use, useMemo, useRef, useState } from 'react';
import { benchmarkSeries, desktopBenchmarks } from '../domain/benchmark';
import { holdings } from '../domain/holdings';
import { lastPriceDay } from '../domain/prices';
import { missingRate } from '../domain/rates';
import { AmountsHidden, useMask } from '../ui/amounts';
import { chartImage, download, type Label } from '../ui/chartImage';
import { currencySymbol, formatDay, formatPercent, formatSignedMoney, todayDay } from '../ui/formatters';
import { LineChart } from '../ui/LineChart';
import { PeriodSelector } from '../ui/PeriodSelector';
import { Sheet } from '../ui/Sheet';
import type { ScreenProps } from '../usePortfolioFiles';
import { NO_TRANSACTIONS, usePerformance } from './usePerformance';

/** With the portfolio, one line per series colour. */
const SLOTS = 7;

/** The chosen uuids; the position of each gives its colour, so removing one leaves a hole. */
type Choice = (string | null)[];

export function CompareScreen({ file, period, onPeriod }: ScreenProps) {
  const { client, converter, path } = file;
  const perf = usePerformance(file, period);
  const today = todayDay();
  // undefined with nothing held
  const pricesDay = useMemo(() => holdings(client, converter, today).pricesDay, [client, converter, today]);
  const key = `portfolio.benchmarks:${path}`;
  const [stored, setStored] = useState(() => storedChoice(key));
  const [search, setSearch] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [inMoney, setInMoney] = useState(false);
  const [day, setDay] = useState<number>();
  const hidden = use(AmountsHidden);
  const mask = useMask();
  const chartRef = useRef<HTMLDivElement>(null);

  const securities = useMemo(
    () => client.securities.filter((security) => !security.isRetired).sort((a, b) => a.name.localeCompare(b.name, 'es')),
    [client],
  );
  const byUuid = new Map(securities.map((security) => [security.uuid, security]));
  // what is stored may name securities that the file no longer has
  const choice: Choice = (stored ?? desktopBenchmarks(client).filter((uuid) => byUuid.has(uuid)))
    .slice(0, SLOTS)
    .map((uuid) => (uuid !== null && byUuid.has(uuid) ? uuid : null));
  const count = choice.filter((uuid) => uuid !== null).length;

  const benchmarks = useMemo(
    () =>
      perf &&
      choice.flatMap((uuid, slot) => {
        if (uuid === null) return [];
        const security = byUuid.get(uuid)!;
        const line = { name: security.name, color: `var(--series-${slot + 2})` };
        if (missingRate(converter, security.currencyCode)) {
          return [{ ...line, days: [], values: [], priceDay: undefined, note: 'sin tipo de cambio' }];
        }
        const { days, accumulated } = benchmarkSeries(perf, client, converter, uuid);
        const priceDay = lastPriceDay(security, perf.days.at(-1)!);
        return [{ ...line, days, values: accumulated, priceDay, note: 'sin precios en el periodo' }];
      }),
    [perf, client, converter, choice.join()],
  );

  if (!perf) return <p>{NO_TRANSACTIONS}</p>;

  const currency = client.baseCurrency;
  const money = (cents: number, decimals?: number) =>
    mask(formatSignedMoney(BigInt(Math.round(cents)), currency, decimals));
  const format = inMoney ? money : formatPercent;
  const label = inMoney ? `Ganancia (${currency})` : 'Rentabilidad comparada (%)';

  const portfolio = {
    name: path.split('/').at(-1)!.replace(/\.portfolio$/i, ''),
    color: 'var(--series-1)',
    days: perf.days,
    values: inMoney ? perf.cash.map(Number) : perf.accumulated,
    priceDay: pricesDay,
    note: undefined,
  };
  // the benchmarks have no gain, only performance
  const lines = inMoney ? [portfolio] : [portfolio, ...benchmarks!];
  type Line = (typeof lines)[number];
  // a single point is what a benchmark without prices in the period gets
  const drawable = (line: Line) => line === portfolio || line.days.length > 1;

  /** On the day being read, or the last one there is. */
  function reading({ days, values }: Line) {
    const value = day === undefined ? values.findLast(Number.isFinite) : values[days.indexOf(day)];
    return value !== undefined && Number.isFinite(value) ? format(value) : '—';
  }

  const labels = lines.map((line): Label => {
    const drawn = drawable(line);
    return {
      name: line.name,
      color: line.color,
      figure: drawn ? reading(line) : line.note!,
      drawn,
      priced: drawn && line.priceDay !== undefined ? `precio a ${formatDay(line.priceDay)}` : undefined,
    };
  });
  const until = day ?? perf.days.at(-1)!;

  async function saveImage() {
    const chart = chartRef.current!.querySelector('svg')!;
    const title = [label, period === 'ALL' ? 'Todo' : period, `hasta el ${formatDay(until)}`].join(' • ');
    const image = await chartImage(title, labels, chart);
    const date = new Date(until * 86_400_000).toISOString().slice(0, 10);
    if (image) download(image, `${portfolio.name} ${date}.png`);
  }

  function toggle(uuid: string) {
    const next = [...choice];
    const slot = next.indexOf(uuid);
    if (slot >= 0) next[slot] = null;
    else if (next.includes(null)) next[next.indexOf(null)] = uuid;
    else next.push(uuid);
    while (next.length && next.at(-1) === null) next.pop();
    localStorage.setItem(key, JSON.stringify(next));
    setStored(next);
  }

  const matches = securities.filter((security) => plain(security.name).includes(plain(search)));

  return (
    <>
      <div className="comparison">
        <div className="readings">
          <p className="secondary" aria-live="polite">
            Hasta el {formatDay(until)}
          </p>
          <ul className="legend" aria-label="Leyenda">
            {labels.map(({ name, color, figure, drawn, priced }, index) => (
              <li key={index} className="key">
                <span className="swatch" style={{ background: color }} />
                <span className="name ellipsis">{name}</span>
                <span className={drawn ? 'number' : 'number secondary'}>{figure}</span>
                {priced && <span className="priced secondary">{priced}</span>}
              </li>
            ))}
          </ul>
          {inMoney && (
            <p className="secondary">Ganancia del periodo, sin ingresos ni retiradas; no es el valor de la cartera.</p>
          )}
          {!inMoney && count === 0 && (
            <p className="secondary">Elige en «Cambiar referencias» con qué comparar la cartera.</p>
          )}
        </div>
        <div ref={chartRef}>
          <LineChart
            label={label}
            series={lines.filter(drawable)}
            format={format}
            // a mask on every line of the scale would only be in the way
            formatTick={(value) => (inMoney && hidden ? '' : format(value, 0))}
            unit={inMoney ? 1000 : 0.01}
            day={day}
            onDay={setDay}
          />
          <PeriodSelector
            period={period}
            onPeriod={(next) => {
              setDay(undefined);
              onPeriod(next);
            }}
          />

          <div className="tools">
            {!inMoney && (
              <button type="button" onClick={() => setChoosing(true)}>
                Cambiar referencias
              </button>
            )}
            <button type="button" className="save" aria-label="Guardar como imagen" onClick={saveImage}>
              <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
              </svg>
            </button>
            <div role="group" aria-label="Unidad" className="switch">
              <button type="button" aria-pressed={!inMoney} onClick={() => setInMoney(false)}>
                %
              </button>
              <button type="button" aria-pressed={inMoney} onClick={() => setInMoney(true)}>
                {currencySymbol(currency)}
              </button>
            </div>
          </div>
        </div>
      </div>

      {choosing && (
        <Sheet
          label="Referencias"
          onClose={() => {
            setSearch('');
            setChoosing(false);
          }}
        >
          <header className="title">
            <h2>Referencias</h2>
            <span className="secondary">
              {count} de {SLOTS}
            </span>
          </header>
          <input
            type="search"
            aria-label="Buscar valor"
            placeholder="Buscar valor"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <ul className="list choices">
            {matches.map((security) => {
              const checked = choice.includes(security.uuid);
              return (
                <li key={security.uuid}>
                  <label className="entry">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!checked && count >= SLOTS}
                      onChange={() => toggle(security.uuid)}
                    />
                    <span className="ellipsis">{security.name}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </Sheet>
      )}
    </>
  );
}

/** Undefined until the user has chosen for this file. */
function storedChoice(key: string): Choice | undefined {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    return Array.isArray(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
}

/** Lower case and without accents, to search. */
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
