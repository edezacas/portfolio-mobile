import { defineConfig } from '@playwright/test';

// a subpath, to prove that the build works from one
const URL = 'http://localhost:4317/cartera/';

export default defineConfig({
  testDir: 'e2e',
  use: {
    baseURL: URL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    // whatever the test forgets to intercept cannot leave the machine
    launchOptions: { args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'] },
  },
  webServer: {
    // its own directory and no lock, so that it does not collide with the build that `check` runs meanwhile
    command:
      'vite build --outDir dist-e2e --bypass-lock && vite preview --outDir dist-e2e --port 4317 --strictPort --bypass-lock',
    env: { VITE_DROPBOX_APP_KEY: 'e2e-key', VITE_BASE: '/cartera/' },
    url: URL,
  },
});
