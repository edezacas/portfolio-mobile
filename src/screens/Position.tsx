import { useMemo, useState } from 'react';
import { transactionDay } from '../domain/holdings';
import { position } from '../domain/position';
import { PTransaction_Type as Type, type PClient, type PSecurity } from '../format/client_pb';
import {
  formatDay,
  formatMoney,
  formatPercent,
  formatPrice,
  formatShares,
  formatSignedMoney,
  todayDay,
} from '../ui/formatters';
import { DURING, PeriodSelector } from '../ui/PeriodSelector';
import type { ScreenProps } from '../usePortfolioFiles';
import { useSecurityGain, useSecurityReturn } from './usePerformance';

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

/** A security of the file over all portfolios: what is held of it, what it has earned and its movements. */
export function Position({ security, file, period, onPeriod }: ScreenProps & { security: PSecurity }) {
  const { client, converter } = file;
  const { uuid } = security;
  const base = client.baseCurrency;
  const foreign = security.currencyCode && security.currencyCode !== base ? security.currencyCode : undefined;
  const [currency, setCurrency] = useState(base);
  const today = todayDay();
  const held = useMemo(
    () => position(client, converter.with(currency), uuid, today),
    [client, converter, currency, uuid, today],
  );
  const gain = useSecurityGain(file, period, uuid, currency);
  const accumulated = useSecurityReturn(file, period, uuid, currency);

  return (
    <>
      <p className="total" data-testid="total">
        {formatMoney(held.value, currency)}
      </p>
      <p className="gain" data-testid="gain" aria-live="polite">
        <strong>{formatSignedMoney(gain, currency)}</strong> <strong>{formatPercent(accumulated)}</strong>{' '}
        <span className="secondary">{DURING[period]}</span>
      </p>
      <PeriodSelector period={period} onPeriod={onPeriod} />
      {foreign && (
        <div className="tools">
          <div role="group" aria-label="Moneda" className="switch">
            {[base, foreign].map((code) => (
              <button key={code} type="button" aria-pressed={code === currency} onClick={() => setCurrency(code)}>
                {code}
              </button>
            ))}
          </div>
        </div>
      )}
      <dl className="rows">
        <div>
          <dt>Participaciones</dt>
          <dd>{formatShares(held.shares)}</dd>
        </div>
        <div>
          <dt>Precio actual ({formatDay(held.priceDay)})</dt>
          <dd>{formatPrice(held.price, currency)}</dd>
        </div>
        <div>
          <dt>Comprado</dt>
          <dd>{formatMoney(held.cost, currency)}</dd>
        </div>
        <div>
          <dt>Precio medio de compra</dt>
          <dd>{held.costPerShare === undefined ? '—' : formatPrice(held.costPerShare, currency)}</dd>
        </div>
      </dl>
      <Movements client={client} uuid={uuid} />
    </>
  );
}

function Movements({ client, uuid }: { client: PClient; uuid: string }) {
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
            <li key={movement.uuid} className="row">
              <span>{TYPES[movement.type]}</span>
              <span className="number">{formatMoney(movement.amount, movement.currencyCode)}</span>
              <span className="details secondary">
                <span>{formatDay(transactionDay(movement))}</span>
                {!!shares && <span>{formatShares(shares)} uds.</span>}
                {portfolios.size > 1 && where.length > 0 && <span>{where.join(' → ')}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
