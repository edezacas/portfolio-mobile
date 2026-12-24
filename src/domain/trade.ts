import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import {
  PTransaction_Type as Type,
  PTransactionSchema,
  PTransactionUnit_Type as Unit,
  type PAccount,
  type PClient,
  type PPortfolio,
  type PSecurity,
  type PTransaction,
} from '../format/client_pb';
import { securityHolding, shareEntries } from './holdings';
import { priceCursor } from './prices';
import { divide, UnsupportedCurrencyError, type Converter, type Rate } from './rates';

export interface TradeInput {
  type: 'buy' | 'sell';
  portfolio?: PPortfolio;
  account?: PAccount;
  security?: PSecurity;
  /** epoch day */
  day?: number;
  shares: Rate | null;
  /** in the security's currency */
  price: Rate | null;
  /** in the account's currency; omitted means none, null means the text could not be read */
  fees?: Rate | null;
  taxes?: Rate | null;
  /** from the security's currency into the account's, only read when they differ */
  exchangeRate?: Rate | null;
}

export interface TradeError {
  field:
    | 'portfolio'
    | 'account'
    | 'security'
    | 'day'
    | 'shares'
    | 'price'
    | 'fees'
    | 'taxes'
    | 'exchangeRate'
    | 'total';
  code: 'required' | 'future' | 'invalid' | 'negative' | 'not-positive' | 'too-many-decimals';
}

const SHARE_DECIMALS = 8;
const AMOUNT_DECIMALS = 2;
const RATE_DECIMALS = 10;
const NONE: Rate = { unscaled: 0n, scale: 0 };

export function parseDecimal(text: string): Rate | null {
  const match = /^(\d+)(?:[.,](\d+))?$/.exec(text);
  if (!match) return null;
  const [, integer, fraction = ''] = match;
  return { unscaled: BigInt(integer + fraction), scale: fraction.length };
}

/** The same number with at most `max` decimals, or null if it needs more. */
function limitDecimals({ unscaled, scale }: Rate, max: number): Rate | null {
  while (scale > max && unscaled % 10n === 0n) {
    unscaled /= 10n;
    scale--;
  }
  return scale > max ? null : { unscaled, scale };
}

/** As an integer with exactly `decimals` decimals; 0 while missing or unusable. */
function toFixed(value: Rate | null | undefined, decimals: number): bigint {
  const limited = value && limitDecimals(value, decimals);
  return limited ? limited.unscaled * 10n ** BigInt(decimals - limited.scale) : 0n;
}

const toNumber = (value: Rate | null | undefined) => (value ? Number(`${value.unscaled}e-${value.scale}`) : 0);

const needsRate = ({ account, security }: TradeInput) =>
  !!account && !!security && account.currencyCode !== security.currencyCode;

/** In cents: `gross` in the security's currency, the others in the account's. */
export function tradeTotals(input: TradeInput) {
  // floating point on purpose: the desktop rounds these products as doubles
  const shares = Number(toFixed(input.shares, SHARE_DECIMALS));
  const gross = Math.round((shares * toNumber(input.price) * 100) / 1e8);
  const convertedGross = BigInt(Math.round((needsRate(input) ? toNumber(input.exchangeRate) : 1) * gross));

  const costs = toFixed(input.fees, AMOUNT_DECIMALS) + toFixed(input.taxes, AMOUNT_DECIMALS);
  const net = input.type === 'buy' ? convertedGross + costs : convertedGross - costs;
  return { gross: BigInt(gross), convertedGross, total: net > 0n ? net : 0n };
}

/** `today` is the user's current epoch day. */
export function validateTrade(input: TradeInput, today: number): TradeError[] {
  const errors: TradeError[] = [];
  const fail = (field: TradeError['field'], code: TradeError['code']) => errors.push({ field, code });

  for (const field of ['portfolio', 'account', 'security'] as const) {
    if (!input[field]) fail(field, 'required');
  }
  if (!Number.isInteger(input.day)) fail('day', 'required');
  else if (input.day! > today) fail('day', 'future');

  function positive(field: 'shares' | 'price' | 'exchangeRate', max: number) {
    const value = input[field];
    if (!value) fail(field, 'required');
    else if (value.unscaled <= 0n) fail(field, 'not-positive');
    else if (!limitDecimals(value, max)) fail(field, 'too-many-decimals');
  }
  positive('shares', SHARE_DECIMALS);
  positive('price', Infinity);
  if (needsRate(input)) positive('exchangeRate', RATE_DECIMALS);

  for (const field of ['fees', 'taxes'] as const) {
    const value = input[field] === undefined ? NONE : input[field];
    if (!value) fail(field, 'invalid');
    else if (value.unscaled < 0n) fail(field, 'negative');
    else if (!limitDecimals(value, AMOUNT_DECIMALS)) fail(field, 'too-many-decimals');
  }

  if (errors.length === 0) {
    // no converted value without a gross value, so this covers both
    const { convertedGross, total } = tradeTotals(input);
    if (convertedGross <= 0n || total <= 0n) fail('total', 'not-positive');
  }
  return errors;
}

/** Java's BigDecimal as the desktop stores it: unscaled value in big-endian two's complement. */
function decimalValue({ unscaled, scale }: Rate) {
  let hex = unscaled.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  // a set high bit would read as a negative number
  if (parseInt(hex[0]!, 16) >= 8) hex = `00${hex}`;
  const value = Uint8Array.from(hex.match(/../g)!, (byte) => parseInt(byte, 16));
  return { scale, precision: unscaled.toString().length, value };
}

export function buildTransaction(input: TradeInput, now: Date): PTransaction {
  // the day limit depends on the user's today, which only the caller of validateTrade knows
  const errors = validateTrade(input, Infinity);
  if (errors.length) throw new Error(`Invalid trade: ${errors.map((error) => error.field).join(', ')}`);

  const { gross, convertedGross, total } = tradeTotals(input);
  const currencyCode = input.account!.currencyCode;
  const units = [
    { type: Unit.FEE, amount: toFixed(input.fees, AMOUNT_DECIMALS), currencyCode },
    { type: Unit.TAX, amount: toFixed(input.taxes, AMOUNT_DECIMALS), currencyCode },
  ].filter((unit) => unit.amount !== 0n);
  const forex = needsRate(input) && {
    type: Unit.GROSS_VALUE,
    amount: convertedGross,
    currencyCode,
    fxAmount: gross,
    fxCurrencyCode: input.security!.currencyCode,
    fxRateToBase: decimalValue(limitDecimals(input.exchangeRate!, RATE_DECIMALS)!),
  };
  const updatedAt = timestampFromDate(now);

  return create(PTransactionSchema, {
    uuid: crypto.randomUUID(),
    otherUuid: crypto.randomUUID(),
    type: input.type === 'buy' ? Type.PURCHASE : Type.SALE,
    portfolio: input.portfolio!.uuid,
    account: input.account!.uuid,
    security: input.security!.uuid,
    shares: toFixed(input.shares, SHARE_DECIMALS),
    amount: total,
    currencyCode,
    // local midnight stored as if it were UTC
    date: { seconds: BigInt(input.day!) * 86_400n },
    units: forex ? [...units, forex] : units,
    updatedAt,
    otherUpdatedAt: updatedAt,
  });
}

export function tradeDefaults(
  client: PClient,
  converter: Converter,
  selection: {
    type: 'buy' | 'sell';
    portfolioUuid: string;
    securityUuid: string;
    day: number;
    /** another account than the portfolio's reference account */
    accountUuid?: string;
  },
) {
  const { type, portfolioUuid, securityUuid, day } = selection;
  const accountUuid =
    selection.accountUuid ?? client.portfolios.find((portfolio) => portfolio.uuid === portfolioUuid)?.referenceAccount;
  const account = client.accounts.find((candidate) => candidate.uuid === accountUuid);
  const security = client.securities.find((candidate) => candidate.uuid === securityUuid)!;
  const currency = security.currencyCode ?? '';

  const holding = securityHolding(security, converter.with(currency));
  for (const entry of shareEntries(client)) {
    if (entry.portfolio === portfolioUuid && entry.security === securityUuid && entry.day <= day) holding.add(entry);
  }
  // like the desktop, a sale of a position values it, which also works without any price
  const price = type === 'sell' && holding.shares !== 0n ? holding.value(day).price.value : priceCursor(security)(day).value;

  return {
    account,
    price: price === 0n ? null : { unscaled: price, scale: 8 },
    exchangeRate:
      account && account.currencyCode !== currency
        ? defaultRate(converter.with(account.currencyCode), day, currency)
        : null,
    /** x1e8 */
    shares: holding.shares,
  };
}

/** Null if there are no rates for the currency, so that the user has to type one. */
function defaultRate(converter: Converter, day: number, currency: string): Rate | null {
  let rate: Rate;
  try {
    rate = converter.rate(day, currency);
  } catch (error) {
    if (error instanceof UnsupportedCurrencyError) return null;
    throw error;
  }
  // pence and cross rates come with more decimals than a movement accepts
  const excess = rate.scale - RATE_DECIMALS;
  if (excess <= 0) return rate;
  return { unscaled: divide(rate.unscaled, 10n ** BigInt(excess), 'down'), scale: RATE_DECIMALS };
}

export function tradableSecurities(client: PClient): PSecurity[] {
  return client.securities
    .filter((security) => security.currencyCode && !security.targetCurrencyCode && !security.isRetired)
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}
