import { useState, type FormEvent } from 'react';

export function Unlock({ error, onUnlock }: { error?: string; onUnlock: (password: string) => void }) {
  const [password, setPassword] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    onUnlock(password);
  }

  return (
    <form className="card unlock" onSubmit={submit}>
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
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="primary">
        Abrir
      </button>
      <p className="secondary">La contraseña no se guarda: se vuelve a pedir al abrir de nuevo la aplicación.</p>
    </form>
  );
}
