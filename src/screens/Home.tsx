import { useMemo, useState } from 'react';
import { holdings, type Holdings, type Position } from '../domain/holdings';
import type { Period } from '../domain/period';
import {
  formatDay,
  formatMoney,
  formatPercent,
  formatPrice,
  formatShares,
  formatSignedMoney,
  formatWeight,
  todayDay,
} from '../ui/formatters';
import { LineChart } from '../ui/LineChart';
import { PeriodSelector } from '../ui/PeriodSelector';
import type { OpenFile, ScreenProps } from '../usePortfolioFiles';
import { NO_TRANSACTIONS, usePerformance, useSecurityReturn } from './usePerformance';

const DURING: Record<Period, string> = {
  '1M': 'en el último mes',
  '6M': 'en los últimos 6 meses',
  YTD: 'este año',
  '1A': 'en el último año',
  '3A': 'en los últimos 3 años',
  ALL: 'desde el principio',
};

export function Home({ file, period, onPeriod }: ScreenProps) {
  const { client, converter } = file;
  const today = todayDay();
  const held = useMemo(() => holdings(client, converter, today), [client, converter, today]);

  return (
    <>
      <p className="total" data-testid="total">
        {formatMoney(held.total, client.baseCurrency)}
      </p>
      <Gain file={file} period={period} onPeriod={onPeriod} />
      {held.pricesDay !== undefined && <p className="priced secondary">Precios a {formatDay(held.pricesDay)}</p>}
      <Positions held={held} file={file} period={period} />
    </>
  );
}

/** What the period has earned, up to today or to the day chosen in the chart. */
function Gain({ file, period, onPeriod }: ScreenProps) {
  const result = usePerformance(file, period);
  const [day, setDay] = useState<number>();
  if (!result) return <p>{NO_TRANSACTIONS}</p>;

  const { days, accumulated, cash } = result;
  // the period may have moved on since the day was chosen
  const chosen = day === undefined ? -1 : days.indexOf(day);

  return (
    <>
      <p className="gain" data-testid="gain" aria-live="polite">
        <strong>{formatSignedMoney(cash.at(chosen)!, file.client.baseCurrency)}</strong>{' '}
        <strong>{formatPercent(accumulated.at(chosen)!)}</strong>{' '}
        <span className="secondary">{chosen < 0 ? DURING[period] : `hasta el ${formatDay(day!)}`}</span>
      </p>
      <LineChart
        plain
        label="Rentabilidad (%)"
        series={[{ name: 'Rentabilidad', color: 'var(--series-1)', days, values: accumulated }]}
        format={formatPercent}
        unit={0.01}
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
    </>
  );
}

interface PositionsProps {
  held: Holdings;
  file: OpenFile;
  period: Period;
}

function Positions({ held: { total, pricesDay, portfolios, accounts }, file, period }: PositionsProps) {
  const currency = file.client.baseCurrency;
  const base = (cents: bigint) => formatMoney(cents, currency);
  const weight = (cents: bigint) => Number(cents) / Number(total);
  const largest = Math.max(...portfolios.flatMap(({ positions }) => positions.map((position) => Number(position.baseValue))));

  return (
    <>
      {portfolios.map((portfolio) => (
        <section key={portfolio.uuid} aria-labelledby={`portfolio-${portfolio.uuid}`}>
          <header className="heading">
            <h2 id={`portfolio-${portfolio.uuid}`} className="ellipsis">
              {portfolio.name}
            </h2>
            <span className="number">{base(portfolio.subtotal)}</span>
          </header>
          <ul className="list">
            {[...portfolio.positions]
              .sort((a, b) => Number(b.baseValue - a.baseValue))
              .map((position) => (
                <li key={position.uuid} className="row">
                  <span className="ellipsis">{position.name}</span>
                  <span className="number">{base(position.baseValue)}</span>
                  <span className="details secondary">
                    <span>
                      {formatShares(position.shares)} × {formatPrice(position.price, position.currency || currency)}
                    </span>
                    {position.priceDay < pricesDay! && <span>{formatDay(position.priceDay)}</span>}
                    <span className="figures">
                      {/* a share of nothing, or of a debt, says nothing */}
                      {total > 0n && <span>{formatWeight(weight(position.baseValue))}</span>}
                      <Return file={file} period={period} position={position} />
                    </span>
                  </span>
                  {largest > 0 && (
                    <span className="bar" aria-hidden="true">
                      <span style={{ width: `${Math.max(0, (Number(position.baseValue) / largest) * 100)}%` }} />
                    </span>
                  )}
                </li>
              ))}
          </ul>
        </section>
      ))}

      {accounts.length > 0 && (
        <section aria-labelledby="accounts">
          <header className="heading">
            <h2 id="accounts">Cuentas</h2>
          </header>
          <ul className="list">
            {accounts.map((account) => (
              <li key={account.uuid} className="row">
                <span className="ellipsis">{account.name}</span>
                <span className="number">{formatMoney(account.balance, account.currency)}</span>
                {account.currency !== currency && (
                  <span className="details secondary end">{base(account.baseValue)}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {portfolios.length === 0 && accounts.length === 0 && <p>Este fichero no tiene posiciones ni saldos.</p>}
    </>
  );
}

/** What a position has earned in the period; touching it changes to the currency of the security and back. */
function Return({ file, period, position }: { file: OpenFile; period: Period; position: Position }) {
  const base = file.client.baseCurrency;
  const [own, setOwn] = useState(false);
  const foreign = position.currency !== '' && position.currency !== base;
  const [shown, other] = own && foreign ? [position.currency, base] : [base, position.currency];
  const percent = formatPercent(useSecurityReturn(file, period, position.uuid, shown));

  if (!foreign) return <span>{percent}</span>;
  return (
    <button
      type="button"
      className="return"
      aria-label={`${percent} ${shown}, ver en ${other}`}
      onClick={() => setOwn(!own)}
    >
      {percent} {shown}
    </button>
  );
}
