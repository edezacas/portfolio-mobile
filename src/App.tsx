import { useEffect, useRef, useState, type ComponentType } from 'react';
import { forgetRates, RATES_KEY_PREFIX } from './data/storedRates';
import type { Period } from './domain/period';
import { createAuth, type Auth } from './dropbox/auth';
import { createDropbox } from './dropbox/files';
import { About } from './screens/About';
import { AddMovement } from './screens/AddMovement';
import { CompareScreen } from './screens/Compare';
import { Connect } from './screens/Connect';
import { FileChooser, type ChosenFile } from './screens/FileChooser';
import { Holdings } from './screens/Holdings';
import { PerformanceScreen } from './screens/Performance';
import { Unlock } from './screens/Unlock';
import { formatDay } from './ui/formatters';
import { usePortfolioFiles, type ScreenProps } from './usePortfolioFiles';

const FILES_KEY = 'portfolio.files';

/** The screens of the bottom navigation. */
const SCREENS: { label: string; Screen: ComponentType<ScreenProps> }[] = [
  { label: 'Cartera', Screen: Holdings },
  { label: 'Rendimiento', Screen: PerformanceScreen },
  { label: 'Comparar', Screen: CompareScreen },
  { label: 'Añadir', Screen: AddMovement },
];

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
  const [screen, setScreen] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [period, setPeriod] = useState<Period>('1A');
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
    portfolios.forgetDrafts();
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
  const { Screen } = SCREENS[screen]!;

  function choose(action: () => void) {
    setMenuOpen(false);
    action();
  }

  return (
    <div className="app">
      <header className="top">
        <div role="tablist" aria-label="Ficheros" className="tabs">
          {files.map((file) => (
            <button
              key={file.path}
              type="button"
              role="tab"
              aria-selected={file.path === path}
              className="ellipsis"
              onClick={() => setActive(file.path)}
            >
              {file.name.replace(/\.portfolio$/i, '')}
            </button>
          ))}
        </div>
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
            <button type="button" onClick={() => choose(() => setAboutOpen(true))}>
              Acerca de
            </button>
            <button type="button" onClick={() => choose(signOut)}>
              Desconectar Dropbox
            </button>
          </div>
        )}
      </header>

      <main className="page">
        {/* the screen that says it is gone with the figures: without this the save would look failed */}
        {!open && portfolios.saved(path) && (
          <div role="status" className="card notice">
            <p>Movimiento guardado</p>
          </div>
        )}
        {loading && <p role="status">{data ? 'Actualizando…' : 'Cargando…'}</p>}
        {needsPassword ? (
          <Unlock key={path} error={fileError} onUnlock={(password) => portfolios.unlock(path, password)} />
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
        {open && <Screen key={path} file={open} period={period} onPeriod={setPeriod} />}
      </main>

      <nav className="bottom" aria-label="Secciones">
        {SCREENS.map(({ label }, index) => (
          <button
            key={label}
            type="button"
            aria-current={index === screen ? 'page' : undefined}
            onClick={() => setScreen(index)}
          >
            {label}
          </button>
        ))}
      </nav>
    </div>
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
