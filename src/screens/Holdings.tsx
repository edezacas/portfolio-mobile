import { useMemo } from 'react';
import { holdings } from '../domain/holdings';
import type { OpenFile } from '../usePortfolioFiles';
import { formatDay, formatMoney, formatPrice, formatShares, todayDay } from '../ui/formatters';

export function Holdings({ file }: { file: OpenFile }) {
  const { client, converter } = file;
  const today = todayDay();
  const { total, pricesDay, portfolios, accounts } = useMemo(
    () => holdings(client, converter, today),
    [client, converter, today],
  );
  const base = (cents: bigint) => formatMoney(cents, client.baseCurrency);

  return (
    <>
      <div className="summary">
        <p className="total" data-testid="total">
          {base(total)}
        </p>
        {pricesDay !== undefined && <p className="secondary">Precios a {formatDay(pricesDay)}</p>}
      </div>

      {portfolios.map((portfolio) => (
        <section key={portfolio.uuid} aria-labelledby={`portfolio-${portfolio.uuid}`}>
          <header className="heading">
            <h2 id={`portfolio-${portfolio.uuid}`} className="ellipsis">
              {portfolio.name}
            </h2>
            <span className="number">{base(portfolio.subtotal)}</span>
          </header>
          <ul className="list card">
            {[...portfolio.positions]
              .sort((a, b) => Number(b.baseValue - a.baseValue))
              .map((position) => (
                <li key={position.uuid} className="row">
                  <span className="ellipsis">{position.name}</span>
                  <span className="number">{base(position.baseValue)}</span>
                  <span className="details secondary">
                    <span>
                      {formatShares(position.shares)} ×{' '}
                      {formatPrice(position.price, position.currency || client.baseCurrency)}
                    </span>
                    {position.priceDay < pricesDay! && <span>{formatDay(position.priceDay)}</span>}
                  </span>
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
          <ul className="list card">
            {accounts.map((account) => (
              <li key={account.uuid} className="row">
                <span className="ellipsis">{account.name}</span>
                <span className="number">{formatMoney(account.balance, account.currency)}</span>
                {account.currency !== client.baseCurrency && (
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
