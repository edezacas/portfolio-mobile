import { use, useMemo, useState } from 'react';
import { transactionDay } from '../domain/holdings';
import { position, type SecurityPosition } from '../domain/position';
import { PTransaction_Type as Type, type PClient, type PSecurity } from '../format/client_pb';
import { AmountsHidden, useMask } from '../ui/amounts';
import {
  formatDay,
  formatMoney,
  formatPercent,
  formatPrice,
  formatShares,
  formatSignedMoney,
  todayDay,
} from '../ui/formatters';
import { isNear, LineChart } from '../ui/LineChart';
import { DURING, PeriodSelector } from '../ui/PeriodSelector';
import type { ScreenProps } from '../usePortfolioFiles';
import { useSecurityGain, useSecurityPrices, useSecurityReturn } from './usePerformance';

/** The names of the desktop. */
const TYPES: Partial<Record<Type, string>> = {
  [Type.PURCHASE]: 'Compra',
  [Type.SALE]: 'Venta',
  [Type.INBOUND_DELIVERY]: 'Entrega (entrante)',
  [Type.OUTBOUND_DELIVERY]: 'Entrega (saliente)',
  [Type.SECURITY_TRANSFER]: 'Traspaso',
  [Type.DIVIDEND]: 'Dividendo',
  [Type.TAX]: 'Impuestos',
  [Type.TAX_REFUND]: 'Devolución de impuestos',
  [Type.FEE]: 'Comisiones',
  [Type.FEE_REFUND]: 'Reembolso de comisiones',
};

/** How a movement is pointed out, in the chart and in the list. */
const MARKS: Partial<Record<Type, string>> = { [Type.PURCHASE]: 'mark', [Type.SALE]: 'mark hollow' };

/** A security of the file over all portfolios: its price, what is held of it, what it has earned and its movements. */
export function Position({ security, file, period, onPeriod }: ScreenProps & { security: PSecurity }) {
  const { client, converter } = file;
  const { uuid } = security;
  const base = client.baseCurrency;
  const foreign = security.currencyCode && security.currencyCode !== base ? security.currencyCode : undefined;
  const [currency, setCurrency] = useState(base);
  const mask = useMask();
  const today = todayDay();
  const held = useMemo(
    () => position(client, converter.with(currency), uuid, today),
    [client, converter, currency, uuid, today],
  );
  const gain = useSecurityGain(file, period, uuid, currency);
  const accumulated = useSecurityReturn(file, period, uuid, currency);
  const shares = mask(formatShares(held.shares));

  return (
    <>
      {foreign && (
        <div role="group" aria-label="Moneda" className="switch">
          {[base, foreign].map((code) => (
            <button key={code} type="button" aria-pressed={code === currency} onClick={() => setCurrency(code)}>
              {code}
            </button>
          ))}
        </div>
      )}
      <Price security={security} file={file} period={period} onPeriod={onPeriod} held={held} currency={currency} />
      <section aria-labelledby="held" className="card held">
        <header className="heading">
          <h2 id="held">Tu posición</h2>
          <span className="secondary">
            {shares} {shares === '1' ? 'participación' : 'participaciones'}
          </span>
        </header>
        <p className="value" data-testid="total">
          {mask(formatMoney(held.value, currency))}
        </p>
        <p className="gain" data-testid="gain" aria-live="polite">
          <strong>{mask(formatSignedMoney(gain, currency))}</strong> <strong>{formatPercent(accumulated)}</strong>{' '}
          <span className="secondary">{DURING[period]}</span>
        </p>
        <dl>
          <div>
            <dt className="secondary">Comprado</dt>
            <dd>{mask(formatMoney(held.cost, currency))}</dd>
          </div>
          <div>
            <dt className="secondary">Precio medio</dt>
            <dd>{held.costPerShare === undefined ? '—' : mask(formatPrice(held.costPerShare, currency))}</dd>
          </div>
        </dl>
      </section>
      <Movements client={client} uuid={uuid} />
    </>
  );
}

type PriceProps = ScreenProps & { security: PSecurity; held: SecurityPosition; currency: string };

/** The price today, or on the day chosen in the chart, and how it has moved in the period. */
function Price({ security, file, period, onPeriod, held, currency }: PriceProps) {
  const history = useSecurityPrices(file, period, security, currency);
  const [day, setDay] = useState<number>();
  const hidden = use(AmountsHidden);

  const first = history[0];
  // the period may have moved on since the day was chosen
  const chosen = history.find((entry) => entry.day === day);
  const { price, priceDay } = chosen ?? held;

  const values = history.map((entry) => Number(entry.price));
  const average = held.costPerShare === undefined ? undefined : Number(held.costPerShare);
  // far from the prices it would flatten them, and its height among them gives it away
  const level = !hidden && average !== undefined && isNear(average, values) ? average : undefined;
  // the day of a purchase tells its price
  const marked = hidden ? [] : file.client.transactions.flatMap((transaction) => {
    const { type } = transaction;
    const on = transactionDay(transaction);
    if (transaction.security !== security.uuid || !MARKS[type] || !first || on < first.day) return [];
    return [{ day: on, hollow: type === Type.SALE }];
  });

  return (
    <>
      <div data-testid="price" aria-live="polite">
        <p className="secondary quoted">Precio a {formatDay(priceDay)}</p>
        <p className="total">{formatPrice(price, currency)}</p>
        {first && first.price > 0n && (
          <p className="gain">
            <strong>{formatPercent(Number(price) / Number(first.price) - 1)}</strong>{' '}
            <span className="secondary">{chosen ? 'hasta ese día' : DURING[period]}</span>
          </p>
        )}
      </div>
      {first && (
        <>
          <LineChart
            plain
            fit
            height={250}
            label="Evolución del precio"
            series={[{ name: security.name, color: 'var(--series-1)', days: history.map((entry) => entry.day), values }]}
            format={(value) => formatPrice(BigInt(value), currency)}
            unit={Math.max(1, Number(held.price) / 100)}
            level={level}
            marks={marked}
            day={day}
            onDay={setDay}
          />
          <ul aria-label="Leyenda" className="marks secondary">
            {marked.some(({ hollow }) => !hollow) && (
              <li>
                <span className="mark" />
                Compra
              </li>
            )}
            {marked.some(({ hollow }) => hollow) && (
              <li>
                <span className="mark hollow" />
                Venta
              </li>
            )}
            {level !== undefined && (
              <li>
                <span className="dashes" />
                Tu precio medio
              </li>
            )}
          </ul>
        </>
      )}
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

function Movements({ client, uuid }: { client: PClient; uuid: string }) {
  const hidden = use(AmountsHidden);
  const mask = useMask();
  const movements = client.transactions
    .filter((transaction) => transaction.security === uuid)
    .sort((a, b) => Number((b.date?.seconds ?? 0n) - (a.date?.seconds ?? 0n)));
  const names = new Map(client.portfolios.map((portfolio) => [portfolio.uuid, portfolio.name]));
  const portfolios = new Set(movements.flatMap(({ portfolio, otherPortfolio }) => [portfolio, otherPortfolio]));
  portfolios.delete(undefined);

  return (
    <section aria-labelledby="movements">
      <header className="heading">
        <h2 id="movements">Transacciones</h2>
      </header>
      <ul className="list">
        {movements.map((movement) => {
          // a dividend may name shares too, but does not move them
          const shares = movement.portfolio ? movement.shares : undefined;
          const where = [movement.portfolio, movement.otherPortfolio].flatMap((id) => (id ? [names.get(id)] : []));
          return (
            <li key={movement.uuid} className="row marked">
              <span className={MARKS[movement.type] ?? 'mark other'} />
              <span>
                {TYPES[movement.type]}
                {!!shares && <span className="secondary units"> {mask(formatShares(shares))} uds.</span>}
              </span>
              <span className="number">{mask(formatMoney(movement.amount, movement.currencyCode))}</span>
              <span className="details secondary">
                {!hidden && <span>{formatDay(transactionDay(movement))}</span>}
                {portfolios.size > 1 && where.length > 0 && <span>{where.join(' → ')}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
