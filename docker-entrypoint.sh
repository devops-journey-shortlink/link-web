#!/bin/sh
#
# Runtime configuration injection for a static site - IRD-002 section 2.
#
# A static site has no process that can read an environment variable: the JavaScript runs in the
# visitor browser, not in this container. Baking the API URL in at build time would produce one
# image per environment, which breaks the rule that the artifact promoted to production is the
# artifact that was tested (IRD-003 section 7).
#
# The resolution is this script. It writes config.js into the nginx web root before nginx starts,
# so the image stays byte-identical across local, staging and production and only the variable
# changes. Every page loads config.js before app.js and reads window.APP_CONFIG.apiBaseUrl.
#
# Idempotent: running it again overwrites both generated files with the same content.

set -eu

WEB_ROOT="${WEB_ROOT:-/usr/share/nginx/html}"

# Fail fast and loudly. A UI that starts with no API URL renders, accepts a click, and then
# fails in the browser console where nobody is looking - far worse than not starting at all.
if [ -z "${API_BASE_URL:-}" ]; then
    echo "FATAL: API_BASE_URL is not set." >&2
    echo "       It is the origin of link-api as reachable FROM THE BROWSER." >&2
    echo "       Inside Compose that is the published host port, not the service name:" >&2
    echo "       the browser on the developer laptop cannot resolve a Compose service name." >&2
    exit 1
fi

# An allow-list, not a blacklist. The value is about to be written inside a double-quoted
# JavaScript string literal, so anything that could close that literal must not get through.
# This is configuration set by whoever deploys the image, so the right answer is to refuse a
# value that is not a URL rather than to make an injection attempt work safely.
if ! printf '%s' "$API_BASE_URL" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?$'; then
    echo "FATAL: API_BASE_URL is not a plain http(s) origin - got: $API_BASE_URL" >&2
    exit 1
fi

# Trailing slash removed here, so no page has to think about whether to add one.
API_BASE_URL="${API_BASE_URL%/}"

cat > "$WEB_ROOT/config.js" <<CONFIG
// GENERATED AT CONTAINER START by docker-entrypoint.sh - do not edit, do not commit.
// The value comes from the API_BASE_URL environment variable (IRD-002 section 2).
window.APP_CONFIG = Object.freeze({ apiBaseUrl: "${API_BASE_URL}" });
CONFIG

# IRD-003 section 3: link-web is ready only when nginx is serving AND the generated config
# exists. Writing this marker after config.js is what makes the health endpoint mean that,
# rather than merely meaning that nginx booted.
printf 'ok\n' > "$WEB_ROOT/healthz"

echo "link-web configured: apiBaseUrl=${API_BASE_URL}"

# Hands control to whatever the Dockerfile declares as CMD, so the image can change how nginx
# is launched without this script being touched.
exec "$@"
