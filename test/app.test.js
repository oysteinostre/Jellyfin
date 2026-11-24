'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

// --- Minimal stand-in for the Homey SDK, so app.js can be loaded outside Homey ---
class FakeApp {
  constructor(homey) { this.homey = homey; this.id = 'com.jellyfin.server'; }
  log() {}
  error() {}
}
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'homey') return { App: FakeApp };
  return originalLoad.call(this, request, ...rest);
};
const JellyfinApp = require('../app');
const api = require('../api');

function makeHomey(settings = {}) {
  const cards = {};
  const card = (id) => {
    cards[id] = cards[id] || {
      run: null,
      autocomplete: null,
      triggered: [],
      registerRunListener(fn) { this.run = fn; return this; },
      getArgument() { const self = this; return { registerAutocompleteListener(fn) { self.autocomplete = fn; } }; },
      async trigger(tokens) { this.triggered.push(tokens); },
    };
    return cards[id];
  };
  const store = { ...settings };
  return {
    cards,
    flow: { getTriggerCard: card, getActionCard: card },
    settings: { get: (k) => store[k], set: (k, v) => { store[k] = v; } },
    cloud: { getHomeyId: async () => 'abc123' },
    log() {},
    error() {},
  };
}

function makeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', headers: opts.headers || {} });
    const key = `${opts.method || 'GET'} ${new URL(url).pathname}`;
    const r = routes[key] || { status: 404 };
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      statusText: r.statusText || '',
      json: async () => r.body,
    };
  };
  return { fetchImpl, calls };
}

let homey;
let app;
async function start(settings = { serverAddress: 'http://jf.local:8096', apiKey: 'KEY' }, routes = {}) {
  homey = makeHomey(settings);
  app = new JellyfinApp(homey);
  const f = makeFetch(routes);
  app.fetchImpl = f.fetchImpl;
  await app.onInit();
  homey.app = app;
  return f;
}

const sessions = [
  { Id: 's1', UserName: 'anna', DeviceName: 'TV', NowPlayingItem: { Name: 'Film' } },
  { Id: 's2', UserName: 'bob', DeviceName: 'Phone', NowPlayingItem: { Name: 'Show' } },
  { Id: 's3', UserName: 'carl', DeviceName: 'Web' },
];

beforeEach(() => { homey = null; app = null; });

test('API key is sent in headers, never in the URL', async () => {
  const { calls } = await start(undefined, { 'POST /Library/Refresh': { status: 204 } });
  await homey.cards.refresh_library.run({});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://jf.local:8096/Library/Refresh');
  assert.ok(!calls[0].url.includes('KEY'));
  assert.equal(calls[0].headers['X-Emby-Token'], 'KEY');
  assert.equal(calls[0].headers.Authorization, 'MediaBrowser Token="KEY"');
});

test('reboot fails loudly when Jellyfin rejects the request', async () => {
  await start(undefined, { 'POST /System/Restart': { status: 401, statusText: 'Unauthorized' } });
  await assert.rejects(homey.cards.reboot_server.run({}), /401/);
});

test('actions fail with a clear message when settings are missing', async () => {
  await start({});
  await assert.rejects(homey.cards.refresh_library.run({}), /settings missing/);
});

test('pause targets only the matching user and device', async () => {
  const { calls } = await start(undefined, {
    'GET /Sessions': { status: 200, body: sessions },
    'POST /Sessions/s2/Playing/Pause': { status: 204 },
  });
  await homey.cards.pause_playback.run({ userName: 'bob', deviceName: 'Phone' });
  assert.deepEqual(calls.map(c => `${c.method} ${new URL(c.url).pathname}`), ['GET /Sessions', 'POST /Sessions/s2/Playing/Pause']);
});

test('pause reports failure when Jellyfin rejects the command', async () => {
  await start(undefined, {
    'GET /Sessions': { status: 200, body: sessions },
    'POST /Sessions/s2/Playing/Pause': { status: 500 },
  });
  await assert.rejects(homey.cards.pause_playback.run({ userName: 'bob', deviceName: 'Phone' }), /500/);
});

test('existing resume card still resumes every active session', async () => {
  const { calls } = await start(undefined, {
    'GET /Sessions': { status: 200, body: sessions },
    'POST /Sessions/s1/Playing/Unpause': { status: 204 },
    'POST /Sessions/s2/Playing/Unpause': { status: 204 },
  });
  await homey.cards.resume_playback.run({});
  const posts = calls.filter(c => c.method === 'POST').map(c => new URL(c.url).pathname).sort();
  assert.deepEqual(posts, ['/Sessions/s1/Playing/Unpause', '/Sessions/s2/Playing/Unpause']);
});

test('new resume card resumes only the matching user and device', async () => {
  const { calls } = await start(undefined, {
    'GET /Sessions': { status: 200, body: sessions },
    'POST /Sessions/s1/Playing/Unpause': { status: 204 },
  });
  await homey.cards.resume_playback_for_user.run({ userName: 'anna', deviceName: 'TV' });
  assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => new URL(c.url).pathname), ['/Sessions/s1/Playing/Unpause']);
  await assert.rejects(homey.cards.resume_playback_for_user.run({ userName: 'zed', deviceName: 'TV' }), /No active session/);
});

test('start server task sends the selected task id', async () => {
  const { calls } = await start(undefined, {
    'GET /ScheduledTasks': { status: 200, body: [{ Name: 'Scan Media Library', Id: 't1' }, { Name: 'Clean cache', Id: 't2' }] },
    'POST /ScheduledTasks/Running/t1': { status: 204 },
  });
  const choices = await homey.cards.start_jellyfin_server_task.autocomplete('scan', {});
  assert.deepEqual(choices, [{ name: 'Scan Media Library', id: 't1' }]);
  await homey.cards.start_jellyfin_server_task.run({ jellyfin_task: choices[0] });
  assert.equal(calls.at(-1).url, 'http://jf.local:8096/ScheduledTasks/Running/t1');
});

test('webhook without a secret works exactly as before', async () => {
  await start();
  assert.equal(await app.getAppWebhookUrl(), 'https://abc123.connect.athom.com/api/app/com.jellyfin.server/jellyfin');
  const res = await api.postJellyfinWebhook({
    homey,
    query: {},
    body: { NotificationType: 'PlaybackStart', Name: 'Ep 1', SeriesName: 'Show', NotificationUsername: 'anna', DeviceName: 'TV', ItemType: 'Episode' },
  });
  assert.equal(res.status, 'success');
  assert.deepEqual(homey.cards.media_played.triggered, [{ mediaTitle: 'Show - Ep 1', userName: 'anna', deviceName: 'TV', itemType: 'Episode' }]);
});

test('webhook with a secret rejects calls without the right token', async () => {
  await start({ webhookSecret: 's3cret' });
  assert.equal(await app.getAppWebhookUrl(), 'https://abc123.connect.athom.com/api/app/com.jellyfin.server/jellyfin?token=s3cret');
  const body = { NotificationType: 'ItemAdded', Name: 'Film', ItemType: 'Movie' };
  await assert.rejects(api.postJellyfinWebhook({ homey, query: {}, body }), /Unauthorized/);
  await assert.rejects(api.postJellyfinWebhook({ homey, query: { token: 'wrong!' }, body }), /Unauthorized/);
  const ok = await api.postJellyfinWebhook({ homey, query: { token: 's3cret' }, body });
  assert.equal(ok.status, 'success');
  assert.equal(homey.cards.media_added.triggered.length, 1);
});
