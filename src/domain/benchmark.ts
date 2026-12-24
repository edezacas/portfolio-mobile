import type { PClient } from '../format/client_pb';
import type { Performance } from './performance';
import { historicPrices, priceCursor } from './prices';
import type { Converter } from './rates';

const CHART_KEY = 'PerformanceChartView-PICKER';
const BENCHMARK_PREFIX = '[b]Security';

/** The price of a security as a series comparable with the portfolio's accumulated performance. */
export function benchmarkSeries(
  perf: Performance,
  client: PClient,
  converter: Converter,
  securityUuid: string,
): { days: number[]; accumulated: number[] } {
  const security = client.securities.find((candidate) => candidate.uuid === securityUuid);
  if (!security) throw new Error(`Valor desconocido: ${securityUuid}`);

  const firstAssets = perf.days[perf.totals.findIndex((total) => total !== 0n)];
  const periodStart = perf.days[0]!;
  const periodEnd = perf.days.at(-1)!;
  const empty = { days: [firstAssets ?? periodStart], accumulated: [0] };

  const prices = historicPrices(security);
  if (prices.length === 0) return empty;
  // `latest` extends the range of the history
  const latestDay = security.latest ? [Number(security.latest.date)] : [];
  const priceDays = [...prices.map((price) => price.day), ...latestDay];

  let start = firstAssets ?? periodEnd;
  if (start > periodStart) start -= 1;
  start = Math.max(start, Math.min(...priceDays));
  const end = Math.min(periodEnd, Math.max(...priceDays));
  if (start > end) return empty;

  const price = priceCursor(security);
  const currency = security.currencyCode;
  const valueOn = (day: number) => {
    const { value } = price(day);
    return Number(currency ? converter.convert(day, currency, value) : value);
  };

  const adjustment = perf.accumulated[start - periodStart]!;
  const days = [start];
  const accumulated = [adjustment];
  let previous = valueOn(start);
  for (let day = start + 1; day <= end; day++) {
    const value = valueOn(day);
    const delta = (value - previous) / previous;
    accumulated.push((accumulated.at(-1)! + 1 - adjustment) * (delta + 1) - 1 + adjustment);
    days.push(day);
    previous = value;
  }
  return { days, accumulated };
}

/** The securities the desktop's performance chart compares with, in its order. */
export function desktopBenchmarks(client: PClient): string[] {
  const charts = (client.settings?.configurationSets ?? [])
    .filter((set) => set.key === CHART_KEY)
    .map((set) => set.data.split(',').map((item) => item.split(';')));
  const chart = charts.find((series) => series.some(([id]) => id!.startsWith(BENCHMARK_PREFIX)));
  const known = new Set(client.securities.map((security) => security.uuid));

  return (chart ?? []).flatMap(([id, , , , , visible]) => {
    if (!id!.startsWith(BENCHMARK_PREFIX) || visible === 'false') return [];
    const uuid = id!.slice(BENCHMARK_PREFIX.length);
    return known.has(uuid) ? [uuid] : [];
  });
}
