# link-web

Creator UI for Short Link. Static HTML, CSS and vanilla JavaScript served by nginx. It owns no
database, no table and no business rule, and can be deleted and rebuilt from source with nothing
lost.

Governing documents: **IRD-002** (this service) - **IRD-001** (the API contract it consumes) -
**IRD-003** (shared standards). Read them before changing anything here.

Visitors never reach this service. A short link resolves at `link-api` directly, so `link-web`
can be down without breaking a single published link. That asymmetry is why it is a separate
deployable unit.

## Layout

```
src/index.html      create a link
src/links.html      the local key ring
src/stats.html      per-link statistics
src/app.js          every API call in the application
src/styles.css
nginx/default.conf  static serving, /healthz, JSON access log with no client IP
docker-entrypoint.sh  writes config.js and healthz, then execs the CMD
```

There is no build step and no framework. A toolchain would add a lock file, a transitive
dependency tree and a second thing for CI to cache and for security scanning to flag - all to
render three forms.

## Configuration

| Variable | Example | Purpose |
|---|---|---|
| `API_BASE_URL` | `http://localhost:8080` | Origin of `link-api` **as reachable from the browser** |

This is the single most likely deployment mistake in the service, so it is worth stating twice:
the value is the URL the *browser* must use, not the one the container network uses. Inside
Compose `link-api` is reachable as `http://link-api:8080`, but the browser on your laptop cannot
resolve that name and must use the published host port. Getting this wrong produces a UI that
fails against a perfectly healthy API.

The entrypoint writes the value into `config.js` at container start, so the image is identical in
every environment. It refuses to start on a missing or non-URL value rather than serving a page
that breaks later in the browser console.

`link-api` must list this service origin in `APP_CORS_ALLOWED_ORIGINS`, or the browser blocks
every call. That obligation runs in one direction only, and the allow-list is configuration, never
code.

## Run it without an image

The entrypoint and the nginx config can be exercised in a stock nginx container, which is how
they were verified before any Dockerfile existed:

```
mkdir -p /tmp/web && cp src/* /tmp/web/

docker run --rm -p 3000:80 \
  -e API_BASE_URL=http://localhost:8080 \
  -v /tmp/web:/usr/share/nginx/html \
  -v "$PWD/nginx/default.conf:/etc/nginx/conf.d/default.conf:ro" \
  -v "$PWD/docker-entrypoint.sh:/entrypoint.sh:ro" \
  --entrypoint /bin/sh nginx:1.27-alpine -c "/entrypoint.sh nginx -g 'daemon off;'"
```

Then: `curl localhost:3000/healthz` returns `ok`, `curl localhost:3000/config.js` shows the
injected URL, and `curl -o /dev/null -w '%{http_code}' localhost:3000/nope` returns 404.

Note the web root is mounted read-write. The entrypoint writes two files into it, which is a
constraint the Dockerfile has to respect once the image runs as a non-root user.

## Still to do

- **Dockerfile** - not written here on purpose; see the requirement list in the `docs` repo.
- `nginx/default.conf` listens on **80**, matching IRD-003 section 10. If the Dockerfile uses
  `nginxinc/nginx-unprivileged`, the port has to move above 1024 and IRD-003 section 10 must be
  updated first - the document decides the port, not the image.
- The UI does not expose `expiresAt`, because IRD-002 section 4 does not list it among the fields
  the create screen sends. The API supports it. If a seller should be able to set an expiry, add
  the field to IRD-002 first and then to the form.
