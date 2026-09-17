/*
 * link-web - every API call in the application (IRD-002 section 1).
 *
 * Three rules from IRD-002 shape this whole file:
 *
 *   1. The API base URL comes from window.APP_CONFIG, which config.js sets at container start.
 *      Nothing here may name a host, a port or a scheme (IRD-002 section 6).
 *   2. Responses are branched on the HTTP status and on the `code` field of the error body,
 *      never on `message`. A message is written for a person and may be reworded at any time;
 *      branching on it would make a copy edit a breaking change.
 *   3. The only thing stored in the browser is the manage-token key ring. Link content -
 *      destination, label, click counts - is re-fetched on every view, so a change made
 *      elsewhere is never hidden behind a stale local copy.
 */
(function () {
    'use strict';

    var KEYRING_KEY = 'shortlink.keyring';

    // ---------------------------------------------------------------- configuration

    /**
     * Reads the injected configuration. Throwing a specific, readable error here is what keeps
     * a misconfigured container from failing as an unexplained blank screen: this is the single
     * most likely deployment mistake in the whole service.
     */
    function apiBaseUrl() {
        var config = window.APP_CONFIG;
        if (!config || !config.apiBaseUrl) {
            throw fatal('This page was served without its runtime configuration. '
                + 'config.js is generated when the container starts from the API_BASE_URL '
                + 'environment variable, and it is missing or empty.');
        }
        return config.apiBaseUrl;
    }

    // ------------------------------------------------------------------- key ring

    /*
     * The key ring is the one documented exception to the no-client-storage rule (IRD-002
     * section 5). A manage token is not a cached copy of server data - it is a secret the API
     * will never return again, and something has to hold it. If it goes stale the API answers
     * 404 and the entry is dropped; if it is lost, management of that link is lost for good.
     *
     * Every read is wrapped: localStorage throws in a private window and in a browser with site
     * data blocked, and an exception here must not take the page down with it.
     */

    function loadKeyring() {
        try {
            var raw = window.localStorage.getItem(KEYRING_KEY);
            if (!raw) {
                return [];
            }
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed.filter(isUsableEntry) : [];
        } catch (e) {
            return [];
        }
    }

    function isUsableEntry(entry) {
        return entry && typeof entry.id === 'string' && typeof entry.manageToken === 'string';
    }

    function saveKeyring(entries) {
        try {
            window.localStorage.setItem(KEYRING_KEY, JSON.stringify(entries));
            return true;
        } catch (e) {
            return false;
        }
    }

    function rememberLink(entry) {
        var entries = loadKeyring().filter(function (existing) {
            return existing.id !== entry.id;
        });
        entries.unshift({ id: entry.id, code: entry.code, manageToken: entry.manageToken });
        return saveKeyring(entries);
    }

    /** Called whenever a management call answers 404: the entry is dead, so it is dropped. */
    function forgetLink(id) {
        saveKeyring(loadKeyring().filter(function (entry) {
            return entry.id !== id;
        }));
    }

    function findToken(id) {
        var match = loadKeyring().filter(function (entry) {
            return entry.id === id;
        })[0];
        return match ? match.manageToken : null;
    }

    // ------------------------------------------------------------------ transport

    function fatal(message) {
        var error = new Error(message);
        error.readable = message;
        return error;
    }

    /**
     * The single fetch in the application.
     *
     * Returns a plain result object rather than throwing on a 4xx, because a 404 from a
     * management endpoint is a normal outcome that each caller handles differently - dropping a
     * key-ring entry, refreshing a list, showing a message. It throws only when there was no
     * HTTP response at all.
     *
     * @param {string} path      path on link-api, e.g. "/links"
     * @param {object} [options] method, token (sent as X-Manage-Token), body
     * @returns {Promise<{status:number, code:?string, message:?string, body:?object}>}
     */
    function call(path, options) {
        var settings = options || {};
        var headers = {};

        if (settings.body !== undefined) {
            headers['Content-Type'] = 'application/json';
        }
        if (settings.token) {
            // The only place a manage token is ever sent, and it is always a header. A token in
            // a URL would be captured by browser history, proxy logs and referrer headers
            // (IRD-002 section 5).
            headers['X-Manage-Token'] = settings.token;
        }

        return window.fetch(apiBaseUrl() + path, {
            method: settings.method || 'GET',
            headers: headers,
            body: settings.body === undefined ? undefined : JSON.stringify(settings.body)
        }).then(function (response) {
            if (response.status === 204) {
                return { status: 204, code: null, message: null, body: null };
            }
            return response.text().then(function (text) {
                var parsed = null;
                if (text) {
                    try {
                        parsed = JSON.parse(text);
                    } catch (e) {
                        parsed = null;
                    }
                }
                return {
                    status: response.status,
                    code: parsed && parsed.code ? parsed.code : null,
                    message: parsed && parsed.message ? parsed.message : null,
                    body: parsed
                };
            });
        }, function () {
            // fetch rejects only when no response arrived: link-api is down, the origin is
            // wrong, or the browser blocked the request because CORS was not configured. All
            // three look identical from here, so the message names all three rather than
            // guessing - and it is a readable sentence, not a blank page (IRD-002 section 7).
            throw fatal('Could not reach link-api at ' + apiBaseUrl() + '. '
                + 'Either the service is not running, API_BASE_URL points at the wrong origin, '
                + 'or this origin is missing from APP_CORS_ALLOWED_ORIGINS on link-api.');
        });
    }

    // ---------------------------------------------------------------- dom helpers

    function el(id) {
        return document.getElementById(id);
    }

    function text(node, value) {
        node.textContent = value === null || value === undefined ? '' : String(value);
    }

    function showError(message) {
        var box = el('error');
        text(box, message);
        box.hidden = false;
    }

    function clearError() {
        var box = el('error');
        box.hidden = true;
        text(box, '');
    }

    /**
     * Turns any failed result into a message on screen. The server `message` is shown as-is:
     * IRD-002 section 4 forbids inventing a second local copy of the same sentence, because the
     * two then drift and the user is told two different things about one failure.
     */
    function describe(result, fallback) {
        if (result.message) {
            return result.message;
        }
        if (result.code) {
            return result.code + ' (HTTP ' + result.status + ')';
        }
        return fallback + ' (HTTP ' + result.status + ')';
    }

    function formatDate(isoString) {
        if (!isoString) {
            return '';
        }
        var parsed = new Date(isoString);
        return isNaN(parsed.getTime()) ? isoString : parsed.toLocaleString();
    }

    function copyToClipboard(value, button) {
        var restore = button.textContent;
        var done = function (label) {
            text(button, label);
            window.setTimeout(function () { text(button, restore); }, 1500);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(value).then(function () { done('Copied'); },
                function () { done('Copy failed'); });
        } else {
            done('Copy manually');
        }
    }

    // ------------------------------------------------------------- create screen

    function initCreate() {
        var form = el('create-form');
        var submit = el('create-submit');

        form.addEventListener('submit', function (event) {
            event.preventDefault();
            clearError();
            el('create-result').hidden = true;
            submit.disabled = true;

            var payload = { originalUrl: el('original-url').value.trim() };
            var label = el('label').value.trim();
            if (label) {
                payload.label = label;
            }

            call('/links', { method: 'POST', body: payload })
                .then(function (result) {
                    if (result.status === 201) {
                        onCreated(result.body);
                        form.reset();
                        return;
                    }
                    // 400 VALIDATION_FAILED and 422 EXPIRES_IN_PAST both land here. The server
                    // message names the offending field, so it is shown rather than replaced.
                    showError(describe(result, 'The link could not be created'));
                })
                .catch(function (error) {
                    showError(error.readable || 'Unexpected failure while creating the link.');
                })
                .then(function () {
                    submit.disabled = false;
                });
        });
    }

    function onCreated(created) {
        // The shortUrl is displayed exactly as the API returned it. IRD-002 section 5 forbids
        // assembling one from a domain and a code, so the base domain stays configured in
        // exactly one place - APP_SHORT_DOMAIN on link-api.
        var shortUrl = el('short-url');
        text(shortUrl, created.shortUrl);
        shortUrl.href = created.shortUrl;

        text(el('created-code'), created.code);
        text(el('created-label'), created.label || 'none');
        text(el('manage-token'), created.manageToken);

        var stored = rememberLink(created);
        el('keyring-warning').hidden = stored;

        el('copy-url').onclick = function () { copyToClipboard(created.shortUrl, this); };
        el('copy-token').onclick = function () { copyToClipboard(created.manageToken, this); };
        el('open-stats').href = 'stats.html?id=' + encodeURIComponent(created.id);

        el('create-result').hidden = false;
    }

    // ---------------------------------------------------------- my links screen

    function initLinks() {
        var entries = loadKeyring();
        var tbody = el('links-body');
        tbody.innerHTML = '';

        if (entries.length === 0) {
            el('links-empty').hidden = false;
            el('links-table').hidden = true;
            return;
        }
        el('links-empty').hidden = true;
        el('links-table').hidden = false;

        // One GET per stored token. There is no endpoint that lists links across owners - with
        // no accounts there is nothing to scope such a list by, and an unscoped one would expose
        // every seller links to every other seller (IRD-001 section 4).
        entries.forEach(function (entry) {
            var row = tbody.insertRow();
            row.insertCell().appendChild(mono(entry.code || entry.id));
            var loading = row.insertCell();
            loading.colSpan = 4;
            text(loading, 'loading...');

            call('/links/' + encodeURIComponent(entry.id), { token: entry.manageToken })
                .then(function (result) {
                    if (result.status === 200) {
                        fillLinkRow(row, entry, result.body);
                        return;
                    }
                    if (result.status === 404) {
                        // Dead entry: the link was removed, or this token is no longer valid.
                        // Dropped rather than retried, and the row disappears instead of the
                        // whole table (IRD-002 section 4).
                        forgetLink(entry.id);
                        row.parentNode.removeChild(row);
                        if (loadKeyring().length === 0) {
                            el('links-empty').hidden = false;
                            el('links-table').hidden = true;
                        }
                        return;
                    }
                    row.deleteCell(1);
                    var failed = row.insertCell();
                    failed.colSpan = 4;
                    text(failed, describe(result, 'Could not load this link'));
                })
                .catch(function (error) {
                    row.deleteCell(1);
                    var failed = row.insertCell();
                    failed.colSpan = 4;
                    text(failed, error.readable || 'Could not load this link.');
                    showError(error.readable || 'Could not reach link-api.');
                });
        });
    }

    function fillLinkRow(row, entry, link) {
        row.deleteCell(1);

        var label = row.insertCell();
        text(label, link.label || '-');

        var destination = row.insertCell();
        var anchor = document.createElement('a');
        anchor.href = link.originalUrl;
        anchor.rel = 'noreferrer noopener';
        text(anchor, link.originalUrl);
        destination.appendChild(anchor);

        var created = row.insertCell();
        text(created, formatDate(link.createdAt) + (link.active ? '' : ' (disabled)'));

        var actions = row.insertCell();

        var stats = document.createElement('button');
        stats.className = 'secondary';
        text(stats, 'Stats');
        stats.onclick = function () {
            window.location.href = 'stats.html?id=' + encodeURIComponent(entry.id);
        };
        actions.appendChild(stats);

        var remove = document.createElement('button');
        remove.className = 'danger';
        text(remove, 'Disable');
        remove.onclick = function () {
            disableLink(entry, remove);
        };
        actions.appendChild(remove);
    }

    function disableLink(entry, button) {
        clearError();
        button.disabled = true;
        call('/links/' + encodeURIComponent(entry.id), { method: 'DELETE', token: entry.manageToken })
            .then(function (result) {
                if (result.status === 204 || result.status === 404) {
                    // 404 is treated the same as success here: either way this entry can no
                    // longer be managed, so the list is rebuilt from what is still live.
                    if (result.status === 404) {
                        forgetLink(entry.id);
                    }
                    initLinks();
                    return;
                }
                button.disabled = false;
                showError(describe(result, 'Could not disable this link'));
            })
            .catch(function (error) {
                button.disabled = false;
                showError(error.readable || 'Could not disable this link.');
            });
    }

    function mono(value) {
        var node = document.createElement('code');
        text(node, value);
        return node;
    }

    // ------------------------------------------------------------- stats screen

    function initStats() {
        var params = new URLSearchParams(window.location.search);
        var id = params.get('id');

        if (!id) {
            showError('No link selected. Open a link from the My links page.');
            el('stats-form').hidden = true;
            return;
        }

        // The id travels in the URL; the token never does. It is looked up in the local key ring
        // instead, because a token in a query string would be captured by browser history,
        // proxy logs and referrer headers (IRD-002 section 5).
        var token = findToken(id);
        if (!token) {
            showError('This browser holds no manage token for that link. A token is shown once, '
                + 'at creation, and cannot be recovered - it does not survive a cleared browser, '
                + 'another device or a private window.');
            el('stats-form').hidden = true;
            return;
        }

        el('stats-form').addEventListener('submit', function (event) {
            event.preventDefault();
            loadStats(id, token);
        });

        loadStats(id, token);
    }

    function loadStats(id, token) {
        clearError();
        el('stats-result').hidden = true;

        var query = [];
        var from = el('from').value;
        var to = el('to').value;
        if (from) {
            query.push('from=' + encodeURIComponent(from));
        }
        if (to) {
            query.push('to=' + encodeURIComponent(to));
        }
        // With no range at all the API reports the last 30 days, so the UI sends nothing rather
        // than computing a default of its own that could disagree with the server one.
        var path = '/links/' + encodeURIComponent(id) + '/stats'
            + (query.length ? '?' + query.join('&') : '');

        call(path, { token: token })
            .then(function (result) {
                if (result.status === 200) {
                    renderStats(result.body);
                    return;
                }
                if (result.status === 404) {
                    forgetLink(id);
                    showError('Link not found, or the manage token is no longer valid. '
                        + 'The entry has been removed from this browser.');
                    return;
                }
                showError(describe(result, 'Could not load statistics'));
            })
            .catch(function (error) {
                showError(error.readable || 'Could not load statistics.');
            });
    }

    function renderStats(stats) {
        text(el('stats-code'), stats.code);
        text(el('stats-label'), stats.label || 'none');
        text(el('stats-total'), stats.totalClicks);
        // The timezone is labelled with whatever the API reported, never with a value assumed
        // here. Without it, a per-day chart is a set of numbers that could be off by a day and
        // the only way to find out is to read the server configuration (IRD-001 section 4).
        text(el('stats-timezone'), stats.timezone);

        var daily = stats.daily || [];
        var peak = daily.reduce(function (max, row) {
            return row.clicks > max ? row.clicks : max;
        }, 0);

        var tbody = el('stats-body');
        tbody.innerHTML = '';
        daily.forEach(function (row) {
            var tr = tbody.insertRow();
            text(tr.insertCell(), row.date);

            var count = tr.insertCell();
            count.className = 'numeric';
            text(count, row.clicks);

            // A bar drawn with a div width: the smallest thing that makes a shape visible
            // without adding a charting library, a lock file and a second thing for CI to cache
            // and for security scanning to flag (IRD-002 section 1).
            var bar = tr.insertCell();
            if (row.clicks > 0) {
                var fill = document.createElement('span');
                fill.className = 'bar';
                fill.style.width = Math.max(1, Math.round((row.clicks / peak) * 100)) + '%';
                bar.appendChild(fill);
            }
        });

        el('stats-result').hidden = false;
    }

    // Only the three page entry points are exported. Everything else stays private, so no page
    // can reach past app.js and call the API directly.
    window.App = {
        initCreate: initCreate,
        initLinks: initLinks,
        initStats: initStats
    };
})();
