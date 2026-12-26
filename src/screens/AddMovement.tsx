import { useState, type FormEvent } from 'react';
import { MissingReferenceError, saveTransaction } from '../data/saveTransaction';
import { buildTransaction, parseDecimal, tradableSecurities, tradeDefaults, tradeTotals, validateTrade, type TradeError, type TradeInput } from '../domain/trade';
import { missingRate } from '../domain/rates';
import { ConflictError, DropboxError } from '../dropbox/files';
import type { PTransaction } from '../format/client_pb';
import { PortfolioFileError } from '../format/portfolioFile';
import { useMask } from '../ui/amounts';
import { formatDay, formatInput, formatMoney, formatPrice, formatShares, todayDay } from '../ui/formatters';
import type { OpenFile } from '../usePortfolioFiles';

interface Form {
  type: 'buy' | 'sell';
  /** '' for the first one */
  portfolio: string;
  /** '' for the portfolio's reference account */
  account: string;
  security: string;
  date: string;
  shares: string;
  price: string;
  fees: string;
  taxes: string;
  rate: string;
  /** the defaults no longer replace what the user has typed */
  priceTyped: boolean;
  rateTyped: boolean;
}

/** The movement being added to a file. Kept outside the screen, which may be left while saving. */
export interface Draft {
  form?: Form;
  /** set from the summary on: saving again sends the same transaction */
  pending?: {
    transaction: PTransaction;
    summary: [string, string][];
    warning?: string;
    saving?: boolean;
    /** a save may or may not have reached Dropbox */
    unknown?: boolean;
    error?: string;
  };
  saved?: boolean;
}

const OVERSELLING = 'Vas a vender más participaciones de las que tienes.';

const emptyForm = (): Form => ({
  type: 'buy',
  portfolio: '',
  account: '',
  security: '',
  date: new Date(todayDay() * 86_400_000).toISOString().slice(0, 10),
  shares: '',
  price: '',
  fees: '',
  taxes: '',
  rate: '',
  priceTyped: false,
  rateTyped: false,
});

const dayOf = (date: string) => (date ? Date.parse(date) / 86_400_000 : undefined);

/** Fees and taxes: omitted when empty, null when unreadable. */
const optional = (text: string) => (text.trim() ? parseDecimal(text.trim()) : undefined);

/** What the form refers to in this version of the file. */
function resolve({ client }: OpenFile, form: Form) {
  const portfolios = client.portfolios.filter((portfolio) => !portfolio.isRetired);
  const portfolio = portfolios.find((candidate) => candidate.uuid === form.portfolio) ?? portfolios[0];
  const account =
    client.accounts.find((candidate) => candidate.uuid === form.account) ??
    client.accounts.find((candidate) => candidate.uuid === portfolio?.referenceAccount);
  const security = tradableSecurities(client).find((candidate) => candidate.uuid === form.security);
  return { portfolios, portfolio, account, security };
}

function defaults(file: OpenFile, form: Form) {
  const { portfolio, account, security } = resolve(file, form);
  const day = dayOf(form.date);
  if (!portfolio || !security || day === undefined) return undefined;
  return tradeDefaults(file.client, file.converter, {
    type: form.type,
    portfolioUuid: portfolio.uuid,
    securityUuid: security.uuid,
    day,
    accountUuid: account?.uuid,
  });
}

/** The form after choosing something, with the price and rate that go with it. */
function select(file: OpenFile, form: Form, change: Partial<Form>): Form {
  const next = { ...form, ...change };
  if (change.portfolio !== undefined) next.account = '';
  if (next.security !== form.security) next.priceTyped = next.rateTyped = false;
  if (resolve(file, next).account?.currencyCode !== resolve(file, form).account?.currencyCode) next.rateTyped = false;

  const found = defaults(file, next);
  if (!next.priceTyped) next.price = found?.price ? formatInput(found.price) : '';
  if (!next.rateTyped) next.rate = found?.exchangeRate ? formatInput(found.exchangeRate) : '';
  return next;
}

function tradeInput(file: OpenFile, form: Form): TradeInput {
  const { portfolio, account, security } = resolve(file, form);
  return {
    type: form.type,
    portfolio,
    account,
    security,
    day: dayOf(form.date),
    shares: parseDecimal(form.shares.trim()),
    price: parseDecimal(form.price.trim()),
    fees: optional(form.fees),
    taxes: optional(form.taxes),
    exchangeRate: parseDecimal(form.rate.trim()),
  };
}

const NUMBERS = {
  shares: 'Participaciones',
  price: 'Precio',
  fees: 'Comisión',
  taxes: 'Impuestos',
  exchangeRate: 'Tipo de cambio',
};

const MESSAGES: Record<Exclude<TradeError['code'], 'invalid'>, Partial<Record<TradeError['field'], string>>> = {
  required: {
    portfolio: 'Elige la cartera',
    account: 'Elige la cuenta',
    security: 'Elige el valor',
    day: 'Indica la fecha',
    shares: 'Indica las participaciones',
    price: 'Indica el precio',
    exchangeRate: 'Indica el tipo de cambio',
  },
  future: { day: 'La fecha no puede ser futura' },
  // parseDecimal reads no sign, so nothing typed here can be negative
  negative: {},
  'not-positive': {
    shares: 'Las participaciones deben ser mayores que cero',
    price: 'El precio debe ser mayor que cero',
    exchangeRate: 'El tipo de cambio debe ser mayor que cero',
    total: 'El total debe ser mayor que cero',
  },
  'too-many-decimals': {
    shares: 'Las participaciones tienen demasiados decimales',
    fees: 'La comisión tiene demasiados decimales',
    taxes: 'Los impuestos tienen demasiados decimales',
    exchangeRate: 'El tipo de cambio tiene demasiados decimales',
  },
};

function describeError({ field, code }: TradeError, form: Form): string {
  const text = field === 'exchangeRate' ? form.rate : field in NUMBERS ? form[field as 'shares'] : '';
  if (code === 'invalid' || (code === 'required' && text.trim())) {
    return `${NUMBERS[field as keyof typeof NUMBERS]}: escribe un número, sin separador de miles`;
  }
  return MESSAGES[code][field]!;
}

/** Null until there is enough to add up. */
function breakdown(input: TradeInput): [string, string][] | null {
  const { account, security, shares, price, fees, taxes } = input;
  if (!account || !security || !shares || !price || fees === null || taxes === null) return null;
  const foreign = account.currencyCode !== security.currencyCode;
  if (foreign && !input.exchangeRate) return null;

  const { gross, convertedGross, total } = tradeTotals(input);
  const inAccount = (cents: bigint) => formatMoney(cents, account.currencyCode);
  const cents = ({ unscaled, scale }: { unscaled: bigint; scale: number }) => (unscaled * 100n) / 10n ** BigInt(scale);
  const rows: [string, string][] = [['Importe bruto', formatMoney(gross, security.currencyCode!)]];
  if (foreign) rows.push(['En la moneda de la cuenta', inAccount(convertedGross)]);
  if (fees) rows.push(['Comisión', inAccount(cents(fees))]);
  if (taxes) rows.push(['Impuestos', inAccount(cents(taxes))]);
  rows.push(['Total', inAccount(total)]);
  return rows;
}

function summarize(file: OpenFile, form: Form, transaction: PTransaction): [string, string][] {
  const { portfolio, account, security } = resolve(file, form);
  const price = parseDecimal(form.price.trim())!;
  const rows: [string, string][] = [
    ['Fichero', file.path.split('/').at(-1)!],
    ['Tipo', form.type === 'buy' ? 'Compra' : 'Venta'],
    ['Cartera', portfolio!.name],
    ['Valor', security!.name],
    ['Participaciones', formatShares(transaction.shares!)],
    ['Precio', formatPrice((price.unscaled * 10n ** 8n) / 10n ** BigInt(price.scale), security!.currencyCode!)],
  ];
  if (account!.currencyCode !== security!.currencyCode) {
    rows.push([`1 ${security!.currencyCode} =`, `${form.rate} ${account!.currencyCode}`]);
  }
  rows.push(
    ['Total', formatMoney(transaction.amount, account!.currencyCode)],
    ['Cuenta', account!.name],
    ['Fecha', formatDay(dayOf(form.date)!)],
  );
  return rows;
}

function saveError(error: unknown): string {
  if (error instanceof ConflictError) {
    return 'No se ha guardado: el fichero ha cambiado varias veces en Dropbox mientras se guardaba. Vuelve a intentarlo.';
  }
  if (error instanceof MissingReferenceError) return `${error.message}. No se ha guardado.`;
  if (error instanceof PortfolioFileError) {
    return 'No se ha podido abrir la versión actual del fichero. Actualízalo desde el menú.';
  }
  return (error as Error).message;
}

export function AddMovement({ file, onClose }: { file: OpenFile; onClose: () => void }) {
  const { draft, setDraft } = file;
  const form = draft?.form ?? emptyForm();
  const mask = useMask();
  const [search, setSearch] = useState('');
  const [errors, setErrors] = useState<string[]>([]);

  const { portfolios, portfolio, account, security } = resolve(file, form);
  const input = tradeInput(file, form);
  const held = form.type === 'sell' ? defaults(file, form)?.shares : undefined;
  const overselling =
    held !== undefined && !!input.shares && input.shares.unscaled * 10n ** 8n > held * 10n ** BigInt(input.shares.scale);

  function update(next: Form) {
    setErrors([]);
    setDraft(() => ({ form: next }));
  }
  const choose = (change: Partial<Form>) => update(select(file, form, change));
  const type = (change: Partial<Form>) => update({ ...form, ...change });

  function review(event: FormEvent) {
    event.preventDefault();
    const found = validateTrade(input, todayDay());
    if (found.length) return setErrors(found.map((error) => describeError(error, form)));
    const transaction = buildTransaction(input, new Date());
    const summary = summarize(file, form, transaction);
    setErrors([]);
    setDraft(() => ({ form, pending: { transaction, summary, warning: overselling ? OVERSELLING : undefined } }));
  }

  async function save(transaction: PTransaction) {
    // the draft may be gone or be another movement by the time Dropbox answers
    const settle = (change: (current: Draft) => Draft) =>
      setDraft((current) => (current?.pending?.transaction === transaction ? change(current) : current));
    const mark = (change: Partial<NonNullable<Draft['pending']>>) =>
      settle((current) => ({ ...current, pending: { ...current.pending!, ...change } }));

    mark({ saving: true, error: undefined });
    try {
      const { file: written } = await saveTransaction({
        dropbox: file.dropbox,
        path: file.path,
        password: file.password(),
        transaction,
      });
      file.replace(written);
      settle(() => ({ saved: true }));
    } catch (error) {
      file.reportError(error);
      const uncertain = error instanceof DropboxError && error.kind !== 'unauthorized' && error.kind !== 'not-found';
      // only these two come after having seen that the file does not have the movement
      const absent = error instanceof ConflictError || error instanceof MissingReferenceError;
      settle((current) => ({
        ...current,
        pending: {
          ...current.pending!,
          saving: false,
          unknown: uncertain || (!absent && current.pending!.unknown),
          error: saveError(error),
        },
      }));
    }
  }

  const { pending } = draft ?? {};
  if (pending) {
    const { transaction, saving, unknown } = pending;
    return (
      <section aria-labelledby="summary" className="movement">
        <h2 id="summary">Resumen</h2>
        <Rows rows={pending.summary} />
        {pending.warning && <p className="warning">{pending.warning}</p>}
        <p>
          Cierra este fichero en el escritorio antes de guardar: si lo tienes abierto y lo guardas allí, se perderá
          este movimiento.
        </p>
        {pending.error && (
          <div role="alert" className="error">
            <p>{pending.error}</p>
          </div>
        )}
        {unknown && <p>Comprueba en la cartera si llegó a guardarse</p>}
        <div className="actions">
          {!saving && !unknown && (
            <button type="button" onClick={() => setDraft(() => ({ form }))}>
              Editar
            </button>
          )}
          {!saving && unknown && (
            <button
              type="button"
              onClick={() => {
                setDraft(() => undefined);
                // so that the holdings show whether it got there
                file.reload();
                onClose();
              }}
            >
              Descartar
            </button>
          )}
          <button type="button" className="primary" disabled={saving} onClick={() => save(transaction)}>
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </section>
    );
  }

  if (!portfolio) return <p>Este fichero no tiene carteras: crea una en el escritorio.</p>;

  const accounts = file.client.accounts.filter((candidate) => !candidate.isRetired || candidate === account);
  const securities = tradableSecurities(file.client);
  const matches = securities.filter((candidate) => plain(candidate.name).includes(plain(search)));
  const currency = security?.currencyCode;
  const foreign = !!currency && !!account && account.currencyCode !== currency;
  const rows = breakdown(input);
  // the file could not be valued here with a movement in a currency without rates
  const unrated = missingRate(file.converter, currency) ?? missingRate(file.converter, account?.currencyCode);
  const unit = (code: string | undefined) => (code ? ` (${code})` : '');

  const decimalField = (label: string, value: string, change: (value: string) => void) => (
    <label>
      {label}
      <input inputMode="decimal" autoComplete="off" value={value} onChange={(event) => change(event.target.value)} />
    </label>
  );

  return (
    <form className="movement" onSubmit={review} noValidate>
      <p className="secondary ellipsis">{file.path.split('/').at(-1)}</p>
      {draft?.saved && (
        <p role="status" className="card">
          Movimiento guardado
        </p>
      )}

      <div className="choice">
        {(['buy', 'sell'] as const).map((value) => (
          <label key={value}>
            <input type="radio" name="type" checked={form.type === value} onChange={() => choose({ type: value })} />
            {value === 'buy' ? 'Compra' : 'Venta'}
          </label>
        ))}
      </div>

      {portfolios.length > 1 && (
        <label>
          Cartera
          <select value={portfolio.uuid} onChange={(event) => choose({ portfolio: event.target.value })}>
            {portfolios.map((candidate) => (
              <option key={candidate.uuid} value={candidate.uuid}>
                {candidate.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {security ? (
        <div className="title">
          <strong className="ellipsis">{security.name}</strong>
          <button type="button" aria-label="Cambiar valor" onClick={() => choose({ security: '' })}>
            Cambiar
          </button>
        </div>
      ) : (
        <div>
          <input
            type="search"
            aria-label="Valor"
            placeholder="Buscar valor"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <ul className="list choices">
            {matches.map((candidate) => (
              <li key={candidate.uuid}>
                <button
                  type="button"
                  className="entry"
                  onClick={() => {
                    setSearch('');
                    choose({ security: candidate.uuid });
                  }}
                >
                  <span className="ellipsis">{candidate.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!security && <p className="secondary">¿No está el valor? Créalo primero en el escritorio.</p>}

      <div className="shares">{decimalField('Participaciones', form.shares, (shares) => type({ shares }))}</div>
      {held !== undefined && <p className="secondary">Tienes {mask(formatShares(held))} participaciones</p>}
      {overselling && <p className="warning">{OVERSELLING}</p>}

      <div className="fields">
        {decimalField(`Precio${unit(currency)}`, form.price, (price) => type({ price, priceTyped: price !== '' }))}
        <label>
          Fecha
          <input
            type="date"
            max={emptyForm().date}
            value={form.date}
            onChange={(event) => choose({ date: event.target.value })}
          />
        </label>
        {decimalField(`Comisión${unit(account?.currencyCode)}`, form.fees, (fees) => type({ fees }))}
        {decimalField(`Impuestos${unit(account?.currencyCode)}`, form.taxes, (taxes) => type({ taxes }))}
      </div>

      <label>
        Cuenta
        <select value={account?.uuid ?? ''} onChange={(event) => choose({ account: event.target.value })}>
          {!account && <option value="">Elige la cuenta</option>}
          {accounts.map((candidate) => (
            <option key={candidate.uuid} value={candidate.uuid}>
              {candidate.name} ({candidate.currencyCode})
            </option>
          ))}
        </select>
      </label>

      {foreign &&
        decimalField(`1 ${currency} = ? ${account.currencyCode}`, form.rate, (rate) =>
          type({ rate, rateTyped: rate !== '' }),
        )}

      {rows && (
        <section aria-label="Total" className="card">
          <Rows rows={rows} />
        </section>
      )}

      {errors.length > 0 && (
        <div role="alert" className="error">
          {errors.map((error) => (
            <p key={error}>{error}</p>
          ))}
        </div>
      )}
      {unrated && <p className="error">No hay tipo de cambio para {unrated}: añade este movimiento en el escritorio.</p>}
      <button type="submit" className="primary" disabled={!!unrated}>
        Revisar
      </button>
    </form>
  );
}

function Rows({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="rows">
      {rows.map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Lower case and without accents, to search. */
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
