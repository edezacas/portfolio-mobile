import { useEffect, useLayoutEffect, useState } from 'react';

/** What opens over the home screen: the comparison, or a security on its own. */
export type Screen = 'compare' | { position: string };

/** The screen open over the home one. It is a step in the browser's history, so the back button of the phone closes it. */
export function useScreen() {
  const [screen, setScreen] = useState<Screen>();

  useEffect(() => {
    const close = () => setScreen(undefined);
    window.addEventListener('popstate', close);
    return () => window.removeEventListener('popstate', close);
  }, []);

  // the browser itself goes back to where the home screen was
  useLayoutEffect(() => {
    if (screen) document.documentElement.scrollTop = 0;
  }, [screen]);

  return {
    screen,
    openScreen(next: Screen) {
      history.pushState(null, '');
      setScreen(next);
    },
    closeScreen: () => history.back(),
  };
}
