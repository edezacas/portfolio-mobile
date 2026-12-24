// Appends movements to a fixture with the app's code and checks that the desktop core reads them back:
//   npm run test:desktop   (needs docker)
import { deepStrictEqual } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runnerImport } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const load = async (path) => (await runnerImport(join(root, path))).module;
const { openPortfolioFile, appendTransaction } = await load('src/format/portfolioFile.ts');
const { buildTransaction, parseDecimal, validateTrade } = await load('src/domain/trade.ts');

const PASSWORD = 'contraseña-ñ1';
const epochDay = (date) => Date.parse(`${date}T00:00Z`) / 86_400_000;
const byName = (list, name) => list.find((item) => item.name === name);
const optional = (text) => (text === undefined ? undefined : parseDecimal(text));

await verify('multi.portfolio', 'Broker A', 'Cuenta EUR', [
  {
    type: 'buy',
    security: 'Alpha SE',
    date: '2025-12-22',
    shares: '10',
    price: '104,50',
    fees: '5',
    expected: { type: 'BUY', amount: 105000, shares: 1_000_000_000, units: [['FEE', 500]] },
  },
  {
    type: 'buy',
    security: 'Beta Inc',
    date: '2025-12-23',
    shares: '2',
    price: '100',
    exchangeRate: '0,9365',
    expected: {
      type: 'BUY',
      amount: 18730,
      shares: 200_000_000,
      units: [['GROSS_VALUE', 18730, 20000, 'USD', 0.9365]],
    },
  },
  {
    type: 'sell',
    security: 'Gamma plc',
    date: '2025-12-23',
    shares: '10,5',
    price: '1234,5',
    fees: '5',
    taxes: '20',
    exchangeRate: '0,0119',
    expected: {
      type: 'SELL',
      amount: 12925,
      shares: 1_050_000_000,
      units: [
        ['FEE', 500],
        ['TAX', 2000],
        ['GROSS_VALUE', 15425, 1296225, 'GBX', 0.0119],
      ],
    },
  },
]);

await verify('basic-plain.portfolio', 'Broker', 'Cash', [
  {
    type: 'buy',
    security: 'ACME',
    date: '2026-01-07',
    shares: '2',
    price: '100',
    fees: '1',
    expected: { type: 'BUY', amount: 20100, shares: 200_000_000, units: [['FEE', 100]] },
  },
]);

/** Appends the movements to the fixture and compares what the desktop reads before and after. */
async function verify(name, portfolioName, accountName, movements) {
  const fixture = join(root, 'test/fixtures', name);
  let file = await openPortfolioFile(new Uint8Array(await readFile(fixture)), PASSWORD);
  const portfolio = byName(file.client.portfolios, portfolioName);
  const account = byName(file.client.accounts, accountName);

  let bytes;
  for (const movement of movements) {
    const input = {
      type: movement.type,
      portfolio,
      account,
      security: byName(file.client.securities, movement.security),
      day: epochDay(movement.date),
      shares: parseDecimal(movement.shares),
      price: parseDecimal(movement.price),
      fees: optional(movement.fees),
      taxes: optional(movement.taxes),
      exchangeRate: optional(movement.exchangeRate),
    };
    deepStrictEqual(validateTrade(input, input.day), []);
    movement.transaction = buildTransaction(input, new Date());
    ({ file, bytes } = await appendTransaction(file, movement.transaction));
  }

  const directory = await mkdtemp(join(tmpdir(), 'verify-write-'));
  try {
    const written = join(directory, 'written.portfolio');
    await writeFile(written, bytes);
    const [before, after] = await Promise.all([dump(fixture), dump(written)]);
    console.log(name);
    check(before, after, { portfolio, account, movements });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function dump(path) {
  const { stdout } = await promisify(execFile)(join(root, 'oracle/run.sh'), ['dump', path, PASSWORD], {
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

function check(before, after, { portfolio, account, movements }) {
  const added = new Set(movements.flatMap(({ transaction }) => [transaction.uuid, transaction.otherUuid]));
  const withoutAdded = (owners) =>
    owners.map((owner) => ({ ...owner, transactions: owner.transactions.filter((t) => !added.has(t.uuid)) }));
  deepStrictEqual(
    { ...after, accounts: withoutAdded(after.accounts), portfolios: withoutAdded(after.portfolios) },
    before,
    'what was already there changed',
  );

  const listed = (owners, uuid) => {
    const owner = owners.find((candidate) => candidate.uuid === uuid);
    return (transactionUuid) => owner.transactions.filter((t) => t.uuid === transactionUuid);
  };
  for (const { transaction, date, security, expected } of movements) {
    const { uuid, otherUuid } = transaction;
    const common = {
      type: expected.type,
      date: `${date}T00:00`,
      currency: 'EUR',
      amount: expected.amount,
      security: byName(before.securities, security).uuid,
    };
    deepStrictEqual(listed(after.portfolios, portfolio.uuid)(uuid), [
      {
        ...common,
        uuid,
        shares: expected.shares,
        units: expected.units.map(([type, amount, forexAmount, forexCurrency, rate]) => ({
          type,
          amount,
          currency: 'EUR',
          ...(forexCurrency && { forexAmount, forexCurrency, rate }),
        })),
        crossUuid: otherUuid,
        crossOwner: account.uuid,
      },
    ]);
    deepStrictEqual(listed(after.accounts, account.uuid)(otherUuid), [
      { ...common, uuid: otherUuid, shares: 0, units: [], crossUuid: uuid, crossOwner: portfolio.uuid },
    ]);
    console.log(`ok ${expected.type} ${security}: ${expected.amount / 100} EUR`);
  }
  console.log('the previous transactions are unchanged');
}
