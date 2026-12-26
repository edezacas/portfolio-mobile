import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page, type Route } from '@playwright/test';

const PASSWORD = 'contraseña-ñ1';
const fixture = (name: string) => readFileSync(`test/fixtures/${name}`);
const FILES: Record<string, Buffer> = {
  '/fondos.portfolio': fixture('basic-aes256.portfolio'),
  '/ibkr.portfolio': fixture('multi.portfolio'),
};

const answer = (route: Route, response: Parameters<Route['fulfill']>[0]) =>
  route.fulfill({
    ...response,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Dropbox-API-Result',
      ...response?.headers,
    },
  });

/** Plays Dropbox and the ECB; returns what gets uploaded. */
async function fakeServices(page: Page) {
  const uploads: { arg: Record<string, unknown>; bytes: Buffer }[] = [];
  const rates = JSON.parse(fixture('multi-rates.json').toString()) as Record<string, { day: number; rate: string }[]>;
  const context = page.context();

  await context.route('https://www.dropbox.com/**', (route) => {
    const query = new URL(route.request().url()).searchParams;
    const back = `${query.get('redirect_uri')}?code=code-1&state=${query.get('state')}`;
    return route.fulfill({ status: 302, headers: { Location: back } });
  });
  await context.route('https://api.dropboxapi.com/**', (route) => {
    if (route.request().url().endsWith('/list_folder')) {
      const entries = Object.keys(FILES).map((path) => ({ '.tag': 'file', name: path.slice(1), path_display: path }));
      return answer(route, { json: { entries, has_more: false } });
    }
    return answer(route, { json: { access_token: 'access-1', refresh_token: 'refresh-1' } });
  });
  await context.route('https://content.dropboxapi.com/**', (route) => {
    const request = route.request();
    const arg = JSON.parse(request.headers()['dropbox-api-arg']!) as { path: string };
    if (request.url().endsWith('/upload')) {
      const bytes = request.postDataBuffer()!;
      uploads.push({ arg, bytes });
      FILES[arg.path] = bytes;
      return answer(route, { json: { rev: 'rev-2' } });
    }
    return answer(route, { body: FILES[arg.path], headers: { 'Dropbox-API-Result': '{"rev":"rev-1"}' } });
  });
  await context.route('https://data-api.ecb.europa.eu/**', (route) => {
    const currencies = /\/D\.(.+)\.EUR\./.exec(route.request().url())![1]!.split('+');
    const rows = currencies.flatMap((currency) =>
      (rates[currency] ?? []).map(
        ({ day, rate }) => `${currency},${new Date(day * 86_400_000).toISOString().slice(0, 10)},${rate}`,
      ),
    );
    return answer(route, { body: ['CURRENCY,TIME_PERIOD,OBS_VALUE', ...rows].join('\n') });
  });
  return uploads;
}

const fitsWidth = async (page: Page) => {
  const { width, height } = page.viewportSize()!;
  await page.setViewportSize({ width: 360, height });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.setViewportSize({ width, height });
};

/** On its side the app takes the whole width, and the chart, at times beside its legend, is seen whole with its periods. */
const fillsLandscape = async (page: Page) => {
  const upright = page.viewportSize()!;
  for (const size of [{ width: 844, height: 390 }, { width: 568, height: 320 }]) {
    await page.setViewportSize(size);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    const main = (await page.getByRole('main').boundingBox())!;
    expect(main.width).toBe(size.width);
    const chart = page.locator('.chart svg');
    await expect.poll(async () => (await chart.boundingBox())!.width).toBeGreaterThan(size.width * 0.5);
    const top = (await chart.boundingBox())!.y;
    const periods = (await page.locator('.periods').boundingBox())!;
    expect(periods.y + periods.height - top).toBeLessThanOrEqual(size.height);
  }
  await page.setViewportSize(upright);
};

test('from connecting to adding a purchase', async ({ page }, testInfo) => {
  const problems: string[] = [];
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('pageerror', (error) => problems.push(error.message));
  await page.exposeFunction('reportViolation', (violation: string) => problems.push(violation));
  await page.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', (event) =>
      (window as unknown as { reportViolation(text: string): void }).reportViolation(
        `CSP ${event.violatedDirective} ${event.blockedURI}`,
      ),
    ),
  );
  const uploads = await fakeServices(page);
  // the day the desktop computed the totals of basic-aes256.portfolio
  await page.clock.setFixedTime(new Date('2026-02-10T12:00:00'));

  await page.goto('./');
  await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Conectar con Dropbox' }).click();
  await page.getByRole('checkbox', { name: 'fondos.portfolio' }).check();
  await page.getByRole('checkbox', { name: 'ibkr.portfolio' }).check();
  await fitsWidth(page);
  await page.getByRole('button', { name: 'Usar 2 ficheros' }).click();
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Abrir' }).click();

  // both holdings, with a single password
  await expect(page.getByTestId('total')).toHaveText(/5\.010,00/);
  await page.getByLabel('Fichero').selectOption('ibkr');
  const broker = page.getByRole('region', { name: /Broker A/ });
  await expect(broker).toContainText('8,34567891');
  await fitsWidth(page);
  await fillsLandscape(page);

  // the whole row opens the security, not only its name, and the back button returns to the same place of the list
  const beta = page.getByRole('region', { name: /Broker B/ }).getByRole('listitem').filter({ hasText: 'Beta Inc' });
  await beta.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);
  await beta.locator('.details').click({ force: true });
  await expect(page.getByRole('heading', { name: 'Beta Inc' })).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.getByRole('button', { name: 'USD' }).click();
  await expect(page.getByTestId('total')).toContainText('US$');
  await page.getByRole('img', { name: /Evolución del precio/ }).tap();
  await expect(page.getByTestId('price')).toContainText('hasta ese día');
  await fitsWidth(page);
  await fillsLandscape(page);
  await page.goBack();
  await expect(broker).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrolled);

  await page.getByRole('button', { name: 'Añadir' }).click();
  await page.getByRole('button', { name: 'Alpha SE', exact: true }).click();
  await page.getByLabel('Participaciones').fill('10');
  await page.getByLabel('Precio (EUR)').fill('100');
  await page.getByLabel('Comisión (EUR)').fill('5');
  await fitsWidth(page);
  await page.getByRole('button', { name: 'Revisar' }).click();
  await fitsWidth(page);
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Movimiento guardado')).toBeVisible();

  expect(uploads.map(({ arg }) => arg)).toEqual([
    expect.objectContaining({ path: '/ibkr.portfolio', mode: { '.tag': 'update', update: 'rev-1' } }),
  ]);
  // for oracle/run.sh dump
  writeFileSync(testInfo.outputPath('uploaded.portfolio'), uploads[0]!.bytes);

  await page.getByRole('button', { name: 'Cerrar' }).click();
  await expect(broker).toContainText('18,34567891');
  await expect(page.getByRole('img')).toBeVisible();
  await page.getByRole('button', { name: 'Comparar' }).click();
  await expect(page.getByRole('list', { name: 'Leyenda' })).toBeVisible();
  await fitsWidth(page);
  await fillsLandscape(page);
  const saving = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Guardar como imagen' }).click();
  const image = await saving;
  expect(image.suggestedFilename()).toBe('ibkr 2026-02-10.png');
  await image.saveAs(testInfo.outputPath('comparison.png'));
  const png = readFileSync(testInfo.outputPath('comparison.png'));
  expect(png.subarray(1, 4).toString()).toBe('PNG');
  // the chart with its margins, three times as large, and the legend above it
  const chart = (await page.locator('.chart svg').boundingBox())!;
  expect(png.readUInt32BE(16)).toBe(Math.round((chart.width + 40) * 3));
  expect(png.readUInt32BE(20)).toBeGreaterThan((chart.height + 100) * 3);
  await page.getByRole('button', { name: 'Cambiar referencias' }).click();
  await expect(page.getByRole('dialog', { name: 'Referencias' })).toBeVisible();
  await fitsWidth(page);
  // outside the panel, which closes it
  await page.mouse.click(10, 10);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // the app's own typeface got past the security policy
  expect(await page.evaluate(() => [...document.fonts].some((font) => font.status === 'loaded'))).toBe(true);

  // the worker that makes it installable is in charge of the subpath
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  expect(new URL(scope).pathname).toBe('/cartera/');
  expect(problems).toEqual([]);
});

test('the licences of the libraries open once the app is installed', async ({ page }) => {
  await page.goto('');
  // the service worker controls the page from the second load
  await page.evaluate(async () => void (await navigator.serviceWorker.ready));
  await page.reload();
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  const opened = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Licencias de terceros' }).click();
  await expect((await opened).locator('body')).toContainText('Copyright (c) Meta Platforms, Inc. and affiliates.');
});

test('a new version is announced and installed without closing the app', async ({ page }) => {
  await fakeServices(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Conectar con Dropbox' }).click();
  await page.getByRole('checkbox', { name: 'fondos.portfolio' }).check();
  await page.getByRole('button', { name: 'Usar 1 fichero' }).click();
  await expect(page.getByLabel('Contraseña')).toBeVisible();
  await page.evaluate(async () => void (await navigator.serviceWorker.ready));
  const notice = page.getByText('Hay una versión nueva de la app');
  await expect(notice).toHaveCount(0);

  // the first time no worker controls the page yet, and the second one does
  for (const controlled of [false, true]) {
    expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(controlled);
    // the browser takes any change in the worker as a new version
    appendFileSync('dist-e2e/sw.js', '\n// next version\n');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(notice).toBeVisible();
    await fitsWidth(page);
    const reloaded = page.waitForEvent('load');
    await page.getByRole('button', { name: 'Actualizar la app' }).click();
    await reloaded;

    await expect(page.getByLabel('Contraseña')).toBeVisible();
    await expect(notice).toHaveCount(0);
  }
  const waiting = () => page.evaluate(async () => (await navigator.serviceWorker.ready).waiting !== null);
  expect(await waiting()).toBe(false);
});

test('the fingerprint opens the file the next time', async ({ page }) => {
  await fakeServices(page);
  // Chromium's own simulated phone, with the encryption keys of the real ones
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('WebAuthn.enable');
  const { authenticatorId } = await devtools.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: true,
    },
  });
  await page.goto('./');
  await page.getByRole('button', { name: 'Conectar con Dropbox' }).click();
  await page.getByRole('checkbox', { name: 'fondos.portfolio' }).check();
  await page.getByRole('button', { name: 'Usar 1 fichero' }).click();
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByLabel('Usar la huella la próxima vez').check();
  await fitsWidth(page);
  await page.getByRole('button', { name: 'Abrir', exact: true }).click();
  await expect(page.getByTestId('total')).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('portfolio.fingerprint'))).not.toBeNull();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(PASSWORD);

  // without touching anything
  await page.reload();
  await expect(page.getByTestId('total')).toBeVisible();

  await devtools.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Abrir con huella' })).toBeVisible();
  await fitsWidth(page);
});
