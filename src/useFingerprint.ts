import { useEffect, useRef, useState } from 'react';
import { canUseFingerprint, createVault, NoKeyError } from './data/fingerprint';

/** Opening the files with the fingerprint, only if the user has asked for it. */
export function useFingerprint() {
  const [vault] = useState(() => createVault(localStorage));
  const [available, setAvailable] = useState(false);
  const [active, setActive] = useState(vault.hasPasswords);
  // only for what was kept before opening the app
  const launch = useRef(active);
  const [unsaved, setUnsaved] = useState<{ possible: boolean; retry(): void }>();

  useEffect(() => void canUseFingerprint().then(setAvailable), []);

  async function save(path: string, password: string) {
    setUnsaved(undefined);
    try {
      await vault.save(path, password);
    } catch (error) {
      setUnsaved({ possible: !(error instanceof NoKeyError), retry: () => void save(path, password) });
    }
    setActive(vault.hasPasswords());
  }

  return {
    available,
    active,
    /** set when a password could not be saved, until it is or the user gives up */
    unsaved,
    dismiss: () => setUnsaved(undefined),
    open: vault.open,
    /** Whether to ask for the fingerprint without waiting for the user: true once, the first time it could be used. */
    takeLaunch() {
      const first = launch.current;
      launch.current = false;
      return first;
    },
    save,
    keep(paths: string[]) {
      vault.keep(paths);
      setActive(vault.hasPasswords());
    },
    forget() {
      vault.forget();
      setUnsaved(undefined);
      setActive(false);
    },
  };
}
