import { useMemo, useState } from 'react';
import { benchmarkSeries, desktopBenchmarks } from '../domain/benchmark';
import { lastPriceDay } from '../domain/prices';
import { missingRate } from '../domain/rates';
import { formatDay, formatPercent } from '../ui/formatters';
import { LineChart } from '../ui/LineChart';
import { PeriodSelector } from '../ui/PeriodSelector';
import type { ScreenProps } from '../usePortfolioFiles';
import { NO_TRANSACTIONS, usePerformance, usePricesDay } from './Performance';

/** With the portfolio, one line per series colour. */
const SLOTS = 7;

/** The chosen uuids; the position of each gives its colour, so removing one leaves a hole. */
type Choice = (string | null)[];

export function CompareScreen({ file, period, onPeriod }: ScreenProps) {
  const { client, converter, path } = file;
  const perf = usePerformance(file, period);
  const pricesDay = usePricesDay(file);
  const key = `portfolio.benchmarks:${path}`;
  const [stored, setStored] = useState(() => storedChoice(key));
  const [search, setSearch] = useState('');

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

  const portfolio = {
    name: path.split('/').at(-1)!.replace(/\.portfolio$/i, ''),
    color: 'var(--series-1)',
    days: perf.days,
    values: perf.accumulated,
    priceDay: pricesDay,
    note: undefined,
  };
  const lines = [portfolio, ...benchmarks!];
  // a single point is what a benchmark without prices in the period gets
  const drawable = (line: { days: number[] }) => line === portfolio || line.days.length > 1;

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
      <PeriodSelector period={period} onPeriod={onPeriod} />
      <section aria-labelledby="comparison">
        <header className="heading">
          <h2 id="comparison">Rentabilidad comparada (%)</h2>
        </header>
        <div className="card panel">
          <LineChart
            label="Rentabilidad comparada (%)"
            series={lines.filter(drawable)}
            format={formatPercent}
            formatTick={(value) => formatPercent(value, 0)}
            unit={0.01}
          />
          <ul className="legend" aria-label="Leyenda">
            {lines.map((line, index) => (
              <li key={index} className="key">
                <span className="swatch" style={{ background: line.color }} />
                <span className="name ellipsis">{line.name}</span>
                {drawable(line) ? (
                  <span className="number">{formatPercent(line.values.findLast(Number.isFinite)!)}</span>
                ) : (
                  <span className="number secondary">{line.note}</span>
                )}
                {drawable(line) && line.priceDay !== undefined && (
                  <span className="priced secondary">precio a {formatDay(line.priceDay)}</span>
                )}
              </li>
            ))}
          </ul>
          {count === 0 && <p className="secondary">Elige abajo con qué comparar la cartera.</p>}
        </div>
      </section>

      <section aria-labelledby="benchmarks">
        <header className="heading">
          <h2 id="benchmarks">Referencias</h2>
          <span className="secondary">
            {count} de {SLOTS}
          </span>
        </header>
        <div className="card panel">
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
        </div>
      </section>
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
