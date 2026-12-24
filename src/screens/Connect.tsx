import { LegalNotice } from '../ui/LegalNotice';

export function Connect({ error, onConnect }: { error?: string; onConnect: () => void }) {
  return (
    <main className="page welcome">
      <h1>Portfolio móvil</h1>
      <p>Consulta en el móvil las carteras de tus ficheros de Portfolio Performance guardados en Dropbox.</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="primary" onClick={onConnect}>
        Conectar con Dropbox
      </button>
      <LegalNotice />
    </main>
  );
}
