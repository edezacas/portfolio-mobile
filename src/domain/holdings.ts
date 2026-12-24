import {
  PTransaction_Type as Type,
  PTransactionUnit_Type as Unit,
  type PClient,
  type PSecurity,
  type PTransaction,
} from '../format/client_pb';
import { marketValue, priceCursor, roundSignificant, type Price } from './prices';
import { divide, type Converter } from './rates';

export interface Position {
  uuid: string;
  name: string;
  shares: bigint;
  price: bigint;
  priceDay: number;
  currency: string;
  value: bigint;
  baseValue: bigint;
}

export interface Holdings {
  portfolios: { uuid: string; name: string; positions: Position[]; subtotal: bigint }[];
  accounts: { uuid: string; name: string; currency: string; balance: bigint; baseValue: bigint }[];
  total: bigint;
  pricesDay: number | undefined;
}

export interface ShareEntry {
  day: number;
  portfolio: string;
  security: string;
  shares: bigint;
  currency: string;
  /** amount without the fees and taxes */
  gross: bigint;
  /** `gross` in the security's currency, when the transaction carries it */
  forexGross: bigint | undefined;
}

export const transactionDay = (transaction: PTransaction) =>
  Math.floor(Number(transaction.date?.seconds ?? 0n) / 86_400);

/** The changes of the share holdings, ordered as the desktop orders transactions. */
export function shareEntries(client: PClient): ShareEntry[] {
  const entries: ShareEntry[] = [];

  const ordered = [...client.transactions].sort(
    (a, b) => Number((a.date?.seconds ?? 0n) - (b.date?.seconds ?? 0n)) || Number(a.amount - b.amount),
  );
  for (const transaction of ordered) {
    const { type, amount, units } = transaction;
    const costs = units
      .filter((unit) => unit.type === Unit.FEE || unit.type === Unit.TAX)
      .reduce((sum, unit) => sum + unit.amount, 0n);
    const forexGross = units.find((unit) => unit.type === Unit.GROSS_VALUE)?.fxAmount;
    const entry = (portfolio: string | undefined, sign: bigint, gross: bigint, forex = forexGross) =>
      entries.push({
        day: transactionDay(transaction),
        portfolio: portfolio!,
        security: transaction.security!,
        shares: sign * (transaction.shares ?? 0n),
        currency: transaction.currencyCode,
        gross,
        forexGross: forex,
      });

    switch (type) {
      case Type.PURCHASE:
      case Type.INBOUND_DELIVERY:
        entry(transaction.portfolio, 1n, amount - costs);
        break;
      case Type.SALE:
      case Type.OUTBOUND_DELIVERY:
        entry(transaction.portfolio, -1n, amount + costs);
        break;
      case Type.SECURITY_TRANSFER:
        entry(transaction.portfolio, -1n, amount + costs);
        // the units belong to the source side only
        entry(transaction.otherPortfolio, 1n, amount, undefined);
        break;
    }
  }

  return entries;
}

export interface AccountEntry {
  day: number;
  account: string;
  change: bigint;
}

export function accountEntries(client: PClient): AccountEntry[] {
  const entries: AccountEntry[] = [];

  for (const transaction of client.transactions) {
    const { type, amount } = transaction;
    const entry = (account: string | undefined, change: bigint) =>
      entries.push({ day: transactionDay(transaction), account: account!, change });

    switch (type) {
      case Type.DEPOSIT:
      case Type.INTEREST:
      case Type.DIVIDEND:
      case Type.TAX_REFUND:
      case Type.FEE_REFUND:
      case Type.SALE:
        entry(transaction.account, amount);
        break;
      case Type.REMOVAL:
      case Type.INTEREST_CHARGE:
      case Type.TAX:
      case Type.FEE:
      case Type.PURCHASE:
        entry(transaction.account, -amount);
        break;
      case Type.CASH_TRANSFER: {
        const received = transaction.units.find((unit) => unit.type === Unit.GROSS_VALUE)?.fxAmount;
        entry(transaction.account, -amount);
        entry(transaction.otherAccount, received ?? amount);
        break;
      }
    }
  }

  return entries.sort((a, b) => a.day - b.day);
}

/** The price per share of a transaction, x1e8 in the security's currency. */
function transactionPrice(entry: ShareEntry, currency: string, converter: Converter): Price {
  const shares = entry.shares < 0n ? -entry.shares : entry.shares;
  if (shares === 0n) return { value: 0n, day: entry.day };

  const gross =
    entry.currency === currency
      ? entry.gross
      : (entry.forexGross ?? converter.with(currency).convert(entry.day, entry.currency, entry.gross));

  // 10 significant digits first, then whole units with ties to even; the extra decimals keep the digits
  const decimals = 10n ** 10n;
  const significant = roundSignificant((gross * 10n ** 14n * decimals) / shares, 10);
  return { value: divide(significant, decimals, 'even'), day: entry.day };
}

/** The shares held of one security and what it takes to value them. */
export function securityHolding(security: PSecurity, converter: Converter) {
  const price = priceCursor(security);
  const currency = security.currencyCode ?? '';
  let last: ShareEntry | undefined;
  let shares = 0n;

  return {
    add(entry: ShareEntry) {
      shares += entry.shares;
      last = entry;
    },
    get shares() {
      return shares;
    },
    value(day: number) {
      let current = price(day);
      if (current.value === 0n && last) current = transactionPrice(last, currency, converter);
      const value = marketValue(shares, current.value);
      return { price: current, currency, value, baseValue: converter.convert(day, currency, value) };
    },
  };
}

export function holdings(client: PClient, converter: Converter, day: number): Holdings {
  const securities = new Map(client.securities.map((security) => [security.uuid, security]));
  const entries = shareEntries(client).filter((entry) => entry.day <= day);

  function positions(own: ShareEntry[]): Position[] {
    const held = new Map<string, ReturnType<typeof securityHolding>>();
    for (const entry of own) {
      let holding = held.get(entry.security);
      if (!holding) held.set(entry.security, (holding = securityHolding(securities.get(entry.security)!, converter)));
      holding.add(entry);
    }

    return client.securities.flatMap(({ uuid, name }) => {
      const holding = held.get(uuid);
      if (!holding || holding.shares === 0n) return [];
      const { price, currency, value, baseValue } = holding.value(day);
      return [{ uuid, name, shares: holding.shares, price: price.value, priceDay: price.day, currency, value, baseValue }];
    });
  }

  const portfolios = client.portfolios.flatMap(({ uuid, name }) => {
    const own = positions(entries.filter((entry) => entry.portfolio === uuid));
    return own.length ? [{ uuid, name, positions: own, subtotal: sum(own) }] : [];
  });

  const balances = new Map<string, bigint>();
  for (const entry of accountEntries(client)) {
    if (entry.day <= day) balances.set(entry.account, (balances.get(entry.account) ?? 0n) + entry.change);
  }
  const accounts = client.accounts.flatMap(({ uuid, name, currencyCode }) => {
    const balance = balances.get(uuid) ?? 0n;
    if (balance === 0n) return [];
    return [{ uuid, name, currency: currencyCode, balance, baseValue: converter.convert(day, currencyCode, balance) }];
  });

  const priceDays = portfolios.flatMap((portfolio) => portfolio.positions.map((position) => position.priceDay));

  return {
    portfolios,
    accounts,
    // over all portfolios at once, so that each security is rounded only once
    total: sum(accounts) + sum(positions(entries)),
    pricesDay: priceDays.length ? Math.max(...priceDays) : undefined,
  };
}

const sum = (items: { baseValue: bigint }[]) => items.reduce((total, item) => total + item.baseValue, 0n);
