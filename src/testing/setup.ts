import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  if (typeof document !== 'undefined') {
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, '', '/');
  }
});
