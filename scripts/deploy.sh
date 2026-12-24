#!/bin/sh
# Checks, builds and publishes the app to Cloudflare (wrangler.jsonc), with the settings of .env.local.
set -eu
cd "$(dirname "$0")/.."

setting() {
    sed -n "s/^$1=//p" .env.local 2>/dev/null | tail -n 1
}

# The account and the session are named so that it never goes to the account signed in by
# default on this computer, where another worker with the same name would be replaced.
profile=portfolio
account=$(setting CLOUDFLARE_ACCOUNT_ID)
if ! printf '%s\n' "$account" | grep -Eqx '[0-9a-f]{32}'; then
    echo 'Falta CLOUDFLARE_ACCOUNT_ID (32 caracteres) en .env.local.' >&2
    exit 1
fi
if [ -z "$(setting VITE_DROPBOX_APP_KEY)" ]; then
    echo 'Falta VITE_DROPBOX_APP_KEY en .env.local: la aplicación publicada no podría conectar.' >&2
    exit 1
fi

pnpm install --frozen-lockfile
pnpm check
CLOUDFLARE_ACCOUNT_ID=$account pnpm dlx wrangler@4 deploy --profile "$profile"
