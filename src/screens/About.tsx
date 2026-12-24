import { version } from '../../package.json';
import { LegalNotice } from '../ui/LegalNotice';

export function About({ onClose }: { onClose: () => void }) {
  return (
    <main className="page">
      <header className="title">
        <h1>Acerca de</h1>
        <button type="button" onClick={onClose}>
          Cerrar
        </button>
      </header>
      <p>
        Portfolio móvil
        <br />
        <span className="secondary">Versión {version}</span>
      </p>
      <LegalNotice />
    </main>
  );
}
