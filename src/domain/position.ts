import {
  PTransaction_Type as Type,
  PTransactionUnit_Type as Unit,
  type PClient,
  type PSecurity,
  type PTransaction,
} from '../format/client_pb';
import { holdings, securityHolding, shareEntries, transactionDay } from './holdings';
import { firstPriceDay, priceCursor } from './prices';
import { divide, type Converter } from './rates';

/** What is held of a security over all portfolios, in the currency of the converter. */
export interface SecurityPosition {
  shares: bigint;
  /** x1e8 */
  price: bigint;
  priceDay: number;
  value: bigint;
  /** what the shares still held cost, first in first out, with fees and taxes */
  cost: bigint;
  /** x1e8; undefined without shares */
  costPerShare: bigint | undefined;
}

export function position(client: PClient, converter: Converter, uuid: string, day: number): SecurityPosition {
  const only = onlySecurity(client, uuid);
  const holding = securityHolding(only.securities[0]!, converter);
  for (const entry of shareEntries(only)) if (entry.day <= day) holding.add(entry);
  const { price, currency, baseValue } = holding.value(day);

  const lots = purchasesHeld(only, converter, day);
  const cost = lots.reduce((sum, lot) => sum + lot.amount, 0);
  const shares = lots.reduce((sum, lot) => sum + lot.shares, 0);

  return {
    shares: holding.shares,
    price: converter.convert(price.day, currency, price.value),
    priceDay: price.day,
    value: baseValue,
    cost: BigInt(cost),
    costPerShare: shares === 0 ? undefined : BigInt(Math.round((cost / shares) * 100_000_000 * 1_000_000)),
  };
}

export interface DayPrice {
  day: number;
  /** x1e8, in the currency of the converter */
  price: bigint;
  /** the day it is of, earlier when that one has none */
  priceDay: number;
}

/** The last known price on each day of a period, from the first one that has any. */
export function priceHistory(security: PSecurity, converter: Converter, startDay: number, endDay: number): DayPrice[] {
  const priceOn = priceCursor(security);
  const history: DayPrice[] = [];
  for (let day = Math.max(startDay, firstPriceDay(security)); day <= endDay; day++) {
    const price = priceOn(day);
    history.push({
      day,
      price: converter.convert(price.day, security.currencyCode ?? '', price.value),
      priceDay: price.day,
    });
  }
  return history;
}

/** The money earned after the first day, up to the last one: also with what was sold, and after fees and taxes. */
export function securityGain(client: PClient, converter: Converter, uuid: string, startDay: number, endDay: number) {
  const only = onlySecurity(client, uuid);
  // the desktop rounds the value of each portfolio apart
  const value = (day: number) =>
    holdings(only, converter, day).portfolios.reduce((sum, portfolio) => sum + portfolio.subtotal, 0n);

  let gain = value(endDay) - value(startDay);
  for (const transaction of only.transactions) {
    const day = transactionDay(transaction);
    if (day <= startDay || day > endDay) continue;
    const amount = converter.convert(day, transaction.currencyCode, transaction.amount);
    switch (transaction.type) {
      case Type.PURCHASE:
      case Type.INBOUND_DELIVERY:
      case Type.FEE:
      case Type.TAX:
        gain -= amount;
        break;
      case Type.SALE:
      case Type.OUTBOUND_DELIVERY:
      case Type.DIVIDEND:
      case Type.FEE_REFUND:
      case Type.TAX_REFUND:
        gain += amount;
        break;
    }
  }
  return gain;
}

/** Without accounts, whose balances do not belong to the security. */
const onlySecurity = (client: PClient, uuid: string): PClient => ({
  ...client,
  accounts: [],
  securities: client.securities.filter((security) => security.uuid === uuid),
  transactions: client.transactions.filter((transaction) => transaction.security === uuid),
});

/** What is left of a purchase. In floating point, as in the desktop, to round like it. */
interface Lot {
  portfolio: string;
  shares: number;
  amount: number;
}

function purchasesHeld(client: PClient, converter: Converter, day: number): Lot[] {
  const currency = client.securities[0]!.currencyCode;
  const lots: Lot[] = [];

  /** Takes shares out of the oldest lots of a portfolio, and hands over each part with the lot it comes from. */
  function take(portfolio: string, shares: number, taken: (part: Lot, from: Lot) => void) {
    for (const lot of [...lots]) {
      if (shares <= 0) return;
      if (lot.portfolio !== portfolio || lot.shares === 0) continue;
      const part = Math.min(shares, lot.shares);
      const amount = Math.round((part / lot.shares) * lot.amount);
      lot.shares -= part;
      lot.amount -= amount;
      shares -= part;
      taken({ portfolio, shares: part, amount }, lot);
    }
  }

  const ordered = client.transactions.filter((transaction) => transactionDay(transaction) <= day).sort(byDesktopOrder);
  for (const transaction of ordered) {
    const portfolio = transaction.portfolio!;
    const shares = Number(transaction.shares ?? 0n);
    switch (transaction.type) {
      case Type.PURCHASE:
      case Type.INBOUND_DELIVERY:
        lots.push({ portfolio, shares, amount: Number(paid(transaction, currency, converter)) });
        break;
      case Type.SALE:
      case Type.OUTBOUND_DELIVERY:
        take(portfolio, shares, () => {});
        break;
      case Type.SECURITY_TRANSFER:
        // keeps its place in the queue
        take(portfolio, shares, (part, from) =>
          lots.splice(lots.indexOf(from) + 1, 0, { ...part, portfolio: transaction.otherPortfolio! }),
        );
        break;
    }
  }
  return lots;
}

/** The amount of a purchase, at its own exchange rate when it is asked in the currency of the security. */
function paid(transaction: PTransaction, securityCurrency: string | undefined, converter: Converter): bigint {
  const { amount, currencyCode, units } = transaction;
  const rate = units.find((unit) => unit.type === Unit.GROSS_VALUE)?.fxRateToBase;
  if (currencyCode === converter.termCurrency || securityCurrency !== converter.termCurrency || !rate) {
    return converter.convert(transactionDay(transaction), currencyCode, amount);
  }
  const unscaled = rate.value.reduce((number, byte) => number * 256n + BigInt(byte), 0n);
  const inverse = divide(10n ** BigInt(10 + rate.scale), unscaled, 'down');
  return divide(amount * inverse, 10n ** 10n, 'down');
}

const DAY_SECONDS = 86_400;
const seconds = (transaction: PTransaction) => Number(transaction.date?.seconds ?? 0n);
const hasTime = (transaction: PTransaction) => seconds(transaction) % DAY_SECONDS >= 60;
const incoming = ({ type }: PTransaction) =>
  type === Type.PURCHASE || type === Type.INBOUND_DELIVERY ? 1 : type === Type.SECURITY_TRANSFER ? 2 : 3;

/** By time; on the same day, without it, what comes in goes before what goes out. */
function byDesktopOrder(a: PTransaction, b: PTransaction) {
  const sameDay = transactionDay(a) === transactionDay(b);
  if (sameDay && !(hasTime(a) && hasTime(b))) return incoming(a) - incoming(b);
  return seconds(a) - seconds(b);
}
