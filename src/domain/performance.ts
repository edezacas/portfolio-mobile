import { PTransaction_Type as Type, type PClient } from '../format/client_pb';
import { accountEntries, securityHolding, shareEntries, transactionDay } from './holdings';
import type { Converter } from './rates';

export interface Performance {
  days: number[];
  /** accounts and securities in the base currency */
  totals: bigint[];
  /** time-weighted return since the first day, 0.1 = 10 % */
  accumulated: number[];
  /** gain since the first day in the base currency */
  cash: bigint[];
}

export function performance(client: PClient, converter: Converter, startDay: number, endDay: number): Performance {
  const days = Array.from({ length: Math.max(1, endDay - startDay + 1) }, (_, index) => startDay + index);

  const inbound = days.map(() => 0n);
  const outbound = days.map(() => 0n);
  for (const transaction of client.transactions) {
    const { type, currencyCode, amount } = transaction;
    const flows =
      type === Type.DEPOSIT || type === Type.INBOUND_DELIVERY
        ? inbound
        : type === Type.REMOVAL || type === Type.OUTBOUND_DELIVERY
          ? outbound
          : undefined;
    const day = transactionDay(transaction);
    const index = day - startDay;
    if (flows && index >= 0 && index < days.length) flows[index]! += converter.convert(day, currencyCode, amount);
  }

  const currencies = new Map(client.accounts.map((account) => [account.uuid, account.currencyCode]));
  const balances = new Map<string, bigint>();
  const held = new Map(
    client.securities.map((security) => [security.uuid, securityHolding(security, converter)]),
  );
  const cashChanges = accountEntries(client);
  const shareChanges = shareEntries(client);
  let nextCash = 0;
  let nextShare = 0;

  const totals = days.map((day) => {
    for (; nextCash < cashChanges.length && cashChanges[nextCash]!.day <= day; nextCash++) {
      const { account, change } = cashChanges[nextCash]!;
      balances.set(account, (balances.get(account) ?? 0n) + change);
    }
    for (; nextShare < shareChanges.length && shareChanges[nextShare]!.day <= day; nextShare++) {
      held.get(shareChanges[nextShare]!.security)!.add(shareChanges[nextShare]!);
    }

    let total = 0n;
    for (const [account, balance] of balances) total += converter.convert(day, currencies.get(account)!, balance);
    for (const holding of held.values()) {
      if (holding.shares !== 0n) total += holding.value(day).baseValue;
    }
    return total;
  });

  const accumulated = [0];
  const cash = [0n];
  let invested = totals[0]!;
  for (let index = 1; index < days.length; index++) {
    const before = totals[index - 1]! + inbound[index]!;
    const delta = before === 0n ? 0 : Number(totals[index]! + outbound[index]!) / Number(before) - 1;
    accumulated.push((accumulated[index - 1]! + 1) * (delta + 1) - 1);
    invested += inbound[index]! - outbound[index]!;
    cash.push(totals[index]! - invested);
  }

  return { days, totals, accumulated, cash };
}

export function firstTransactionDay(client: PClient): number | undefined {
  return client.transactions.reduce<number | undefined>(
    (first, transaction) => Math.min(first ?? Infinity, transactionDay(transaction)),
    undefined,
  );
}
