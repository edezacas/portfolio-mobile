import { useEffect, useState } from 'react';

/** Once a new version of the app is downloaded, the function that installs it and starts again; until then, undefined. */
export function useNewVersion(): (() => void) | undefined {
  const [ready, setReady] = useState<ServiceWorkerRegistration>();

  useEffect(() => {
    const stop = new AbortController();
    const { signal } = stop;

    async function watch() {
      // there is no worker in development, and then this never gets past here
      const registration = await navigator.serviceWorker?.ready;
      if (!registration || signal.aborted) return;

      const announce = () => registration.waiting && setReady(registration);
      const follow = () => registration.installing?.addEventListener('statechange', announce, { signal });
      registration.addEventListener('updatefound', follow, { signal });
      // it may have been found, or even downloaded, before getting here
      follow();
      announce();

      // the browser only looks for one when a page loads, and an installed app stays open for days
      const look = () => {
        // without connection there will be another time
        if (document.visibilityState === 'visible') registration.update().catch(() => {});
      };
      document.addEventListener('visibilitychange', look, { signal });
    }
    void watch();
    return () => stop.abort();
  }, []);

  return (
    ready &&
    (() => {
      const worker = ready.waiting;
      // already in charge: another tab has accepted it, or no worker had control of any page
      if (!worker) return location.reload();
      worker.addEventListener('statechange', () => worker.state === 'activated' && location.reload());
      worker.postMessage({ type: 'SKIP_WAITING' });
    })
  );
}
