import { useEffect, useRef, useState } from 'react';
import { forgetRates, RATES_KEY_PREFIX } from './data/storedRates';
import type { Period } from './domain/period';
import { createAuth, type Auth } from './dropbox/auth';
import { createDropbox } from './dropbox/files';
import { About } from './screens/About';
import { AddMovement } from './screens/AddMovement';
import { CompareScreen } from './screens/Compare';
import { Connect } from './screens/Connect';
import { FileChooser, type ChosenFile } from './screens/FileChooser';
import { Home } from './screens/Home';
import { Position } from './screens/Position';
import { Unlock } from './screens/Unlock';
import { AmountsHidden } from './ui/amounts';
import { formatDay } from './ui/formatters';
import { Cross, Sheet } from './ui/Sheet';
import { useFingerprint } from './useFingerprint';
import { useNewVersion } from './useNewVersion';
import { usePortfolioFiles } from './usePortfolioFiles';
import { useScreen } from './useScreen';

const FILES_KEY = 'portfolio.files';
const HIDDEN_KEY = 'portfolio.amountsHidden';

export function App() {
  const appKey = import.meta.env.VITE_DROPBOX_APP_KEY;
  if (!appKey) {
    return (
      <main className="page welcome">
        <h1>Portfolio móvil</h1>
        <p>Falta la clave de la aplicación de Dropbox (VITE_DROPBOX_APP_KEY). El README explica cómo obtenerla.</p>
      </main>
    );
  }
  return <Session appKey={appKey} />;
}

function Session({ appKey }: { appKey: string }) {
  const [auth] = useState(() =>
    createAuth({ appKey, redirectUri: location.origin + import.meta.env.BASE_URL, storage: localStorage }),
  );
  const [dropbox] = useState(() => createDropbox(auth));
  const { connected, error, connect, disconnect, checkConnection } = useConnection(auth);
  const [files, setFiles] = useState(storedFiles);
  const [choosing, setChoosing] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [active, setActive] = useState<string>();
  const { screen, openScreen, closeScreen } = useScreen();
  const [adding, setAdding] = useState(false);
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN_KEY) !== null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [menuOpen]);

  const [period, setPeriod] = useState<Period>('YTD');
  const install = useNewVersion();
  const fingerprint = useFingerprint();
  const portfolios = usePortfolioFiles({
    dropbox,
    paths: connected ? files.map((file) => file.path) : [],
    onError: checkConnection,
  });

  /** Forgets everything about the files, also their paths in what the screens have stored. */
  function signOut() {
    localStorage.removeItem(FILES_KEY);
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('portfolio.benchmarks:') || key.startsWith(RATES_KEY_PREFIX)) localStorage.removeItem(key);
    }
    fingerprint.forget();
    portfolios.forget();
    setFiles([]);
    setActive(undefined);
    setChoosing(false);
    disconnect();
  }

  if (connected === undefined) return <p role="status">Conectando con Dropbox…</p>;
  if (!connected) return <Connect error={error} onConnect={connect} />;

  if (choosing || files.length === 0) {
    return (
      <FileChooser
        dropbox={dropbox}
        chosen={files}
        onError={checkConnection}
        onCancel={files.length ? () => setChoosing(false) : undefined}
        onDisconnect={signOut}
        onChoose={(chosen) => {
          localStorage.setItem(FILES_KEY, JSON.stringify(chosen));
          for (const { path } of files) {
            if (!chosen.some((file) => file.path === path)) forgetRates(path);
          }
          fingerprint.keep(chosen.map((file) => file.path));
          setFiles(chosen);
          setChoosing(false);
        }}
      />
    );
  }

  if (aboutOpen) return <About onClose={() => setAboutOpen(false)} />;

  const path = files.find((file) => file.path === active)?.path ?? files[0]!.path;
  const { loading, needsPassword, error: fileError, data } = portfolios.state(path);
  const open = portfolios.open(path);
  const comparing = screen === 'compare';
  // a newer version of the file may no longer have it
  const security = open?.client.securities.find(({ uuid }) => typeof screen === 'object' && uuid === screen.position);
  const shortName = (name: string) => name.replace(/\.portfolio$/i, '');

  function toggleAmounts() {
    if (hidden) localStorage.removeItem(HIDDEN_KEY);
    else localStorage.setItem(HIDDEN_KEY, 'true');
    setHidden(!hidden);
  }

  const eye = open && (
    <button
      type="button"
      className="eye"
      aria-label={hidden ? 'Mostrar importes' : 'Ocultar importes'}
      onClick={toggleAmounts}
    >
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2 12q4-7 10-7t10 7q-4 7-10 7T2 12z" />
        <circle cx="12" cy="12" r="3" />
        {hidden && <path d="M4 3l16 18" />}
      </svg>
    </button>
  );

  function choose(action: () => void) {
    setMenuOpen(false);
    action();
  }

  return (
    <AmountsHidden value={hidden}>
      <div className="app">
        {comparing || security ? (
          <header className="top">
            <h1 className="ellipsis">{security ? security.name : 'Rendimiento comparado'}</h1>
            {eye}
            <button type="button" aria-label={security ? 'Cerrar posición' : 'Cerrar comparación'} onClick={closeScreen}>
              <Cross />
            </button>
          </header>
        ) : (
          <header className="top">
            {files.length > 1 ? (
              <div className="file">
                <select aria-label="Fichero" value={path} onChange={(event) => setActive(event.target.value)}>
                  {files.map((file) => (
                    <option key={file.path} value={file.path}>
                      {shortName(file.name)}
                    </option>
                  ))}
                </select>
                <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </div>
            ) : (
              <h1 className="file ellipsis">{shortName(files[0]!.name)}</h1>
            )}
            {eye}
            <div ref={menu}>
              <button type="button" aria-label="Menú" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
                ⋮
              </button>
              {menuOpen && (
                <div className="menu card">
                  <button type="button" onClick={() => choose(() => portfolios.reload(path))}>
                    Actualizar
                  </button>
                  <button type="button" onClick={() => choose(() => setChoosing(true))}>
                    Cambiar ficheros
                  </button>
                  {fingerprint.active && (
                    <button type="button" onClick={() => choose(fingerprint.forget)}>
                      Dejar de usar la huella
                    </button>
                  )}
                  <button type="button" onClick={() => choose(() => setAboutOpen(true))}>
                    Acerca de
                  </button>
                  <button type="button" onClick={() => choose(signOut)}>
                    Desconectar Dropbox
                  </button>
                </div>
              )}
            </div>
          </header>
        )}

        <main className="page">
          {install && (
            <div role="status" className="card notice">
              <p>
                Hay una versión nueva de la app. Al actualizarla se vuelve a pedir la contraseña y se pierde lo que no
                hayas guardado.
              </p>
              <button type="button" disabled={portfolios.saving} onClick={install}>
                Actualizar la app
              </button>
            </div>
          )}
          {fingerprint.unsaved && (
            <div role="status" className="card notice">
              <p className="warning">
                {fingerprint.unsaved.possible
                  ? 'No se ha guardado la contraseña con la huella.'
                  : 'Este móvil no permite guardar la contraseña con la huella.'}
              </p>
              {fingerprint.unsaved.possible && (
                <button type="button" onClick={fingerprint.unsaved.retry}>
                  Reintentar
                </button>
              )}
              <button type="button" onClick={fingerprint.dismiss}>
                {fingerprint.unsaved.possible ? 'Ahora no' : 'Entendido'}
              </button>
            </div>
          )}
          {/* the screen that says it is gone with the figures: without this the save would look failed */}
          {!open && portfolios.saved(path) && (
            <div role="status" className="card notice">
              <p>Movimiento guardado</p>
            </div>
          )}
          {loading && (
            <p role="status">
              {loading === 'rates' ? 'Esperando los tipos de cambio del BCE…' : data ? 'Actualizando…' : 'Cargando…'}
            </p>
          )}
          {data && !loading && !data.unpriced && <p role="status">Esperando los precios de Yahoo…</p>}
          {needsPassword ? (
            <Unlock
              key={path}
              error={fileError}
              canRemember={fingerprint.available}
              onUnlock={(password, remember) =>
                portfolios.unlock(path, password, () => {
                  if (remember) void fingerprint.save(path, password);
                })
              }
              takeLaunch={fingerprint.takeLaunch}
              onFingerprint={
                fingerprint.active ? async () => portfolios.unlockAll(await fingerprint.open()) : undefined
              }
            />
          ) : (
            fileError && (
              <div role="alert" className="card notice">
                <p className="error">{fileError}</p>
                <button type="button" onClick={() => portfolios.reload(path)}>
                  Reintentar
                </button>
              </div>
            )
          )}
          {data?.ratesUntil !== undefined && (
            <div role="status" className="card notice">
              <p className="warning">
                {`No se han podido actualizar los tipos de cambio. Se usan los del BCE hasta el ${formatDay(data.ratesUntil)}.`}
              </p>
              <button type="button" onClick={() => portfolios.reload(path)}>
                Reintentar
              </button>
            </div>
          )}
          {data?.unpriced && data.unpriced.names.length > 0 && (
            <div role="status" className="card notice">
              <p className="warning">
                {`No se han podido actualizar los precios${data.unpriced.all ? '' : ` de ${data.unpriced.names.join(', ')}`}. Se usan los últimos disponibles.`}
              </p>
              <button type="button" onClick={() => portfolios.reload(path)}>
                Reintentar
              </button>
            </div>
          )}
          {open &&
            (security ? (
              <Position key={security.uuid} security={security} file={open} period={period} onPeriod={setPeriod} />
            ) : comparing ? (
              <CompareScreen key={path} file={open} period={period} onPeriod={setPeriod} />
            ) : (
              <Home
                key={path}
                file={open}
                period={period}
                onPeriod={setPeriod}
                onPosition={(uuid) => openScreen({ position: uuid })}
              />
            ))}
        </main>

        {!comparing && !security && open && (
          <nav className="bottom" aria-label="Acciones">
            <button type="button" onClick={() => openScreen('compare')}>
              Comparar
            </button>
            <button type="button" className="primary" onClick={() => setAdding(true)}>
              Añadir
            </button>
          </nav>
        )}

        {adding && open && (
          <Sheet label="Nuevo movimiento" onClose={() => setAdding(false)}>
            <AddMovement file={open} onClose={() => setAdding(false)} />
          </Sheet>
        )}
      </div>
    </AmountsHidden>
  );
}

/** `connected` is undefined while the way back from Dropbox is being completed. */
function useConnection(auth: Auth) {
  const [state, setState] = useState<{ connected?: boolean; error?: string }>({});
  // the verifier is consumed by the first call, also when effects run twice
  const completion = useRef<Promise<boolean>>(undefined);

  useEffect(() => {
    completion.current ??= auth.completeConnection(location.href).finally(cleanUrl);
    completion.current.then(
      () => setState({ connected: auth.isConnected() }),
      (error: Error) => setState({ connected: auth.isConnected(), error: error.message }),
    );
  }, [auth]);

  return {
    ...state,
    connect: async () => location.assign(await auth.connect()),
    disconnect() {
      setState({ connected: false });
      void auth.disconnect();
    },
    /** Back to the connection screen if Dropbox has just invalidated the token. */
    checkConnection(error: unknown) {
      if (!auth.isConnected()) setState({ connected: false, error: (error as Error).message });
    },
  };
}

function cleanUrl() {
  const url = new URL(location.href);
  const present = ['code', 'state', 'error', 'error_description'].filter((name) => url.searchParams.has(name));
  if (present.length === 0) return;
  for (const name of present) url.searchParams.delete(name);
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}

function storedFiles(): ChosenFile[] {
  try {
    return JSON.parse(localStorage.getItem(FILES_KEY) ?? '[]');
  } catch {
    return [];
  }
}
