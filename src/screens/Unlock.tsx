import { useEffect, useState, type FormEvent } from 'react';

export function Unlock({
  error,
  canRemember,
  onUnlock,
  onFingerprint,
  takeLaunch,
}: {
  error?: string;
  /** whether the phone can keep the password behind the fingerprint */
  canRemember: boolean;
  onUnlock: (password: string, remember: boolean) => void;
  /** only if there is a password kept; fails if the fingerprint is not given */
  onFingerprint?: () => Promise<void>;
  /** whether to use it without waiting for the button; true only once */
  takeLaunch: () => boolean;
}) {
  const [password, setPassword] = useState('');
  // who already uses it wants to go on doing so
  const [remember, setRemember] = useState(!!onFingerprint);
  const [failed, setFailed] = useState(false);
  const shownError = failed ? 'No se ha podido usar la huella. Inténtalo otra vez o escribe la contraseña.' : error;

  useEffect(() => {
    // the button is there for when it is cancelled, or the browser wants a touch first
    if (onFingerprint && takeLaunch()) onFingerprint().catch(() => {});
  }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    setFailed(false);
    onUnlock(password, canRemember && remember);
  }

  async function useFingerprint() {
    setFailed(false);
    await onFingerprint!().catch(() => setFailed(true));
  }

  return (
    <form className="card unlock" onSubmit={submit}>
      {onFingerprint && (
        <button type="button" className="primary" onClick={useFingerprint}>
          Abrir con huella
        </button>
      )}
      <label>
        Contraseña
        <input
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </label>
      {shownError && (
        <p className="error" role="alert">
          {shownError}
        </p>
      )}
      {canRemember && (
        <label className="remember">
          <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
          Usar la huella la próxima vez
        </label>
      )}
      <button type="submit" className={onFingerprint ? undefined : 'primary'}>
        Abrir
      </button>
      <p className="secondary">
        {canRemember && remember
          ? 'La contraseña se guarda cifrada en este móvil. Se abre con tu huella o con lo que uses para desbloquearlo, como el PIN.'
          : 'La contraseña no se guarda: se vuelve a pedir al abrir de nuevo la aplicación.'}
      </p>
    </form>
  );
}
