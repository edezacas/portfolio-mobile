import { useEffect, useState } from 'react';
import type { Dropbox, DropboxEntry } from '../dropbox/files';
import { LegalNotice } from '../ui/LegalNotice';

export interface ChosenFile {
  path: string;
  name: string;
}

export function FileChooser({
  dropbox,
  chosen,
  onChoose,
  onCancel,
  onDisconnect,
  onError,
}: {
  dropbox: Dropbox;
  chosen: ChosenFile[];
  onChoose: (files: ChosenFile[]) => void;
  onCancel?: () => void;
  onDisconnect: () => void;
  onError: (error: unknown) => void;
}) {
  const [folder, setFolder] = useState('');
  const [listing, setListing] = useState<{ entries?: DropboxEntry[]; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState(() => new Map(chosen.map((file) => [file.path, file])));

  useEffect(() => {
    let superseded = false;
    setListing({});
    dropbox.listFolder(folder).then(
      (entries) => !superseded && setListing({ entries }),
      (error: Error) => {
        if (superseded) return;
        setListing({ error: error.message });
        onError(error);
      },
    );
    return () => void (superseded = true);
  }, [folder, attempt]);

  function toggle({ path, name }: ChosenFile) {
    const next = new Map(selected);
    if (!next.delete(path)) next.set(path, { path, name });
    setSelected(next);
  }

  return (
    <main className="page">
      <header className="bar">
        <h1>Elige tus ficheros</h1>
        {onCancel && (
          <button type="button" onClick={onCancel}>
            Cancelar
          </button>
        )}
      </header>

      <div className="bar">
        {folder && (
          <button type="button" onClick={() => setFolder(folder.slice(0, folder.lastIndexOf('/')))}>
            Atrás
          </button>
        )}
        <span className="ellipsis secondary">{folder || 'Dropbox'}</span>
      </div>

      {listing.error ? (
        <div role="alert">
          <p className="error">{listing.error}</p>
          <button type="button" onClick={() => setAttempt(attempt + 1)}>
            Reintentar
          </button>
        </div>
      ) : !listing.entries ? (
        <p role="status">Cargando…</p>
      ) : listing.entries.length === 0 ? (
        <p>No hay carpetas ni ficheros .portfolio aquí.</p>
      ) : (
        <ul className="list card">
          {listing.entries.map((entry) => (
            <li key={entry.path}>
              {entry.kind === 'folder' ? (
                <button type="button" className="entry" onClick={() => setFolder(entry.path)}>
                  <span aria-hidden="true">📁</span>
                  <span className="ellipsis">{entry.name}</span>
                </button>
              ) : (
                <label className="entry">
                  <input type="checkbox" checked={selected.has(entry.path)} onChange={() => toggle(entry)} />
                  <span className="ellipsis">{entry.name}</span>
                  {entry.name.toLowerCase().includes('.backup') && <span className="badge">copia</span>}
                </label>
              )}
            </li>
          ))}
        </ul>
      )}

      <LegalNotice />

      <footer className="footer">
        <button
          type="button"
          className="primary"
          disabled={selected.size === 0}
          onClick={() => onChoose([...selected.values()])}
        >
          Usar {selected.size} {selected.size === 1 ? 'fichero' : 'ficheros'}
        </button>
        <button type="button" onClick={onDisconnect}>
          Desconectar Dropbox
        </button>
      </footer>
    </main>
  );
}
