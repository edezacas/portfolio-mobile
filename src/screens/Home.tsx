import { use, useMemo, useState } from 'react';
import { holdings, type Holdings } from '../domain/holdings';
import { AmountsHidden, useMask } from '../ui/amounts';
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
import { DURING, PeriodSelector } from '../ui/PeriodSelector';
import type { ScreenProps } from '../usePortfolioFiles';
import { NO_TRANSACTIONS, usePerformance, useSecurityReturn } from './usePerformance';

interface HomeProps extends ScreenProps {
  /** Shows a security on its own. */
  onPosition(uuid: string): void;
}

export function Home({ file, period, onPeriod, onPosition }: HomeProps) {
  const { client, converter } = file;
  const mask = useMask();
  const today = todayDay();
  const held = useMemo(() => holdings(client, converter, today), [client, converter, today]);

  return (
    <>
      <p className="total" data-testid="total">
        {mask(formatMoney(held.total, client.baseCurrency))}
      </p>
      <Gain file={file} period={period} onPeriod={onPeriod} />
      {held.pricesDay !== undefined && <p className="priced secondary">Precios a {formatDay(held.pricesDay)}</p>}
      <Positions held={held} file={file} period={period} onPosition={onPosition} />
    </>
  );
}

/** What the period has earned, up to today or to the day chosen in the chart. */
function Gain({ file, period, onPeriod }: ScreenProps) {
  const result = usePerformance(file, period);
  const [day, setDay] = useState<number>();
  const mask = useMask();
  if (!result) return <p>{NO_TRANSACTIONS}</p>;

  const { days, accumulated, cash } = result;
  // the period may have moved on since the day was chosen
  const chosen = day === undefined ? -1 : days.indexOf(day);

  return (
    <>
      <p className="gain" data-testid="gain" aria-live="polite">
        <strong>{mask(formatSignedMoney(cash.at(chosen)!, file.client.baseCurrency))}</strong>{' '}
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

type PositionsProps = Pick<HomeProps, 'file' | 'period' | 'onPosition'> & { held: Holdings };

function Positions({ held: { total, pricesDay, portfolios, accounts }, file, period, onPosition }: PositionsProps) {
  const currency = file.client.baseCurrency;
  const hidden = use(AmountsHidden);
  const mask = useMask();
  const base = (cents: bigint) => mask(formatMoney(cents, currency));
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
                  <button
                    type="button"
                    className="open ellipsis"
                    aria-label={`Ver ${position.name}`}
                    onClick={() => onPosition(position.uuid)}
                  >
                    {position.name}
                  </button>
                  <span className="number">{base(position.baseValue)}</span>
                  <span className="details secondary">
                    {/* a share of nothing, or of a debt, says nothing */}
                    {total > 0n && (
                      <span className="figure">
                        <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M10 5a8.5 8.5 0 1 0 9 9h-9z" />
                          <path d="M14.5 2.5a7 7 0 0 1 7 7h-7z" />
                        </svg>
                        {formatWeight(weight(position.baseValue))}
                      </span>
                    )}
                    {/* without the shares, the price could be taken for the one that was paid */}
                    {!hidden && (
                      <>
                        <span>
                          {formatShares(position.shares)} × {formatPrice(position.price, position.currency || currency)}
                        </span>
                        {position.priceDay < pricesDay! && <span>{formatDay(position.priceDay)}</span>}
                      </>
                    )}
                    <Return file={file} period={period} uuid={position.uuid} />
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
                <span className="number">{mask(formatMoney(account.balance, account.currency))}</span>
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

function Return({ file, period, uuid }: Pick<HomeProps, 'file' | 'period'> & { uuid: string }) {
  const accumulated = useSecurityReturn(file, period, uuid, file.client.baseCurrency);
  const text = formatPercent(accumulated);
  return (
    <span className="figure return">
      {/* as it reads: one that rounds to zero has no sign */}
      {/^[+-]/.test(text) && (
        <svg className={accumulated < 0 ? 'icon down' : 'icon'} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 17l6-6 4 4 8-8M15 7h6v6" />
        </svg>
      )}
      {text}
    </span>
  );
}
