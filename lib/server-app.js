// The web server's front door. The check of the access token (lib/frontdoor.js) is installed here, before any other file can get
// hold of `app`: so no route can be declared ahead of it.
const os = require('os');
const path = require('path');
const express = require('express');
const SECRETS = require('./secrets');
const FRONT = require('./frontdoor');
const { createBrowsers } = require('./browsers');
const { DATA_DIR, HOST, life } = require('./server-state');

const app = express();
// The names this server answers to besides localhost and plain addresses: for a proxy or tunnel of yours.
const HOSTS = FRONT.names(process.env.KEELFLEET_ALLOWED_HOSTS, HOST === '127.0.0.1' ? '' : HOST, HOST === '127.0.0.1' ? '' : os.hostname());
const BROWSERS = createBrowsers(path.join(DATA_DIR, 'browsers.json'), () => life.token); const admin = (given) => !!given && (SECRETS.sameToken(given, life.token) || BROWSERS.ok(given));
FRONT.install(app, { ok: (req) => admin(req.get('x-keelfleet-token')), hosts: HOSTS });
// For scripts and the install check: is the server up? It tells nothing else, so it needs no token.
app.get('/health', (req, res) => res.json({ ok: true }));
// A downloaded copy of the state can be large: only a request with the token is read at that size.
app.use('/api', (req, res, next) => (life.closing ? res.status(503).json({ error: 'Keelfleet is closing.' }) : next())); // R4: nothing starts any more, and nothing would be saved
app.use('/api', (req, res, next) => (life.restoring && !['GET', 'HEAD'].includes(req.method) ? res.status(503).json({ error: 'Keelfleet is restoring a backup. Try again in a moment.' }) : next())); // S11
app.use('/api/restore', express.json({ limit: '64mb' }));
app.use(express.json({ limit: '2mb' }));
// L3: Express 5 leaves req.body undefined without a JSON content type; every route expects an object.
app.use((req, res, next) => { if (req.body === undefined || req.body === null || typeof req.body !== 'object') req.body = {}; next(); });

// S13: the page trades the access token for a key of its own.
app.post('/api/session', (req, res) => res.json({ key: BROWSERS.open() }));

module.exports = { app, HOSTS, BROWSERS, admin };
