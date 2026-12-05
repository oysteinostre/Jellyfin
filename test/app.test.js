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
      autocompletes: {},
      getArgument(name) {
        const self = this;
        return { registerAutocompleteListener(fn) { self.autocomplete = fn; self.autocompletes[name] = fn; } };
      },
      async trigger(tokens) { this.triggered.push(tokens); },
    };
    return cards[id];
  };
  const store = { ...settings };
  return {
    cards,
    flow: { getTriggerCard: card, getActionCard: card, getConditionCard: card },
    widgets: {},
    dashboards: {
      getWidget(id) {
        const listeners = {};
        this.widgets = this.widgets || {};
        this.widgets[id] = listeners;
        return { registerSettingAutocompleteListener(setting, fn) { listeners[setting] = fn; } };
      },
    },
    settings: { get: (k) => store[k], set: (k, v) => { store[k] = v; } },
    cloud: { getHomeyId: async () => 'abc123' },
    images: {
      created: [],
      async createImage() {
        const img = {
          streamFn: null,
          updated: false,
          unregistered: false,
          setStream(fn) { this.streamFn = fn; },
          async update() { this.updated = true; },
          async unregister() { this.unregistered = true; },
        };
        this.created.push(img);
        return img;
      },
    },
    timeouts: [],
    setTimeout(fn, ms) { this.timeouts.push({ fn, ms }); return this.timeouts.length; },
    log() {},
    error() {},
  };
}

function makeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body ? JSON.parse(opts.body) : undefined });
    const key = `${opts.method || 'GET'} ${new URL(url).pathname}`;
    const r = routes[key] || { status: 404 };
    const { Readable } = require('stream');
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      statusText: r.statusText || '',
      json: async () => r.body,
      body: Readable.from([Buffer.from(r.bytes || '')]),
      arrayBuffer: async () => Buffer.from(r.bytes || ''),
      headers: { get: (h) => (h.toLowerCase() === 'content-type' ? (r.contentType || null) : null) },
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


// --- 1.2.0: pause/resume triggers ---

async function hook(body) {
  return api.postJellyfinWebhook({ homey, query: {}, body });
}

const base = { NotificationUsername: 'anna', DeviceName: 'TV', DeviceId: 'dev1', ItemId: 'i1', Name: 'Film', ItemType: 'Movie' };

test('progress events fire paused and resumed only when IsPaused changes', async () => {
  await start();
  await hook({ ...base, NotificationType: 'PlaybackStart' });
  await hook({ ...base, NotificationType: 'PlaybackProgress', IsPaused: false });
  await hook({ ...base, NotificationType: 'PlaybackProgress', IsPaused: false });
  assert.equal(homey.cards.media_paused.triggered.length, 0);

  const r1 = await hook({ ...base, NotificationType: 'PlaybackProgress', IsPaused: true });
  assert.equal(r1.triggered, 'media_paused');
  await hook({ ...base, NotificationType: 'PlaybackProgress', IsPaused: true });
  assert.equal(homey.cards.media_paused.triggered.length, 1);
  assert.deepEqual(homey.cards.media_paused.triggered[0], { mediaTitle: 'Film', userName: 'anna', deviceName: 'TV', itemType: 'Movie' });

  const r2 = await hook({ ...base, NotificationType: 'PlaybackProgress', IsPaused: false });
  assert.equal(r2.triggered, 'media_resumed');
  assert.equal(homey.cards.media_resumed.triggered.length, 1);
});

test('pause state is tracked per player and reset by stop or a new item', async () => {
  await start();
  await hook({ ...base, NotificationType: 'PlaybackStart' });
  await hook({ ...base, DeviceId: 'dev2', DeviceName: 'Phone', NotificationType: 'PlaybackProgress', IsPaused: true });
  assert.equal(homey.cards.media_paused.triggered.length, 0, 'first event from another player only records state');

  await hook({ ...base, NotificationType: 'PlaybackStop' });
  await hook({ ...base, NotificationType: 'PlaybackProgress', IsPaused: true });
  assert.equal(homey.cards.media_paused.triggered.length, 0, 'after stop, the next progress event only records state');

  await hook({ ...base, ItemId: 'i2', NotificationType: 'PlaybackProgress', IsPaused: false });
  assert.equal(homey.cards.media_resumed.triggered.length, 0, 'different item does not count as resume');
});

// --- 1.2.0: poster token ---

function readStream(img) {
  const { PassThrough } = require('stream');
  const out = new PassThrough();
  const chunks = [];
  out.on('data', c => chunks.push(c));
  return new Promise((resolve, reject) => {
    out.on('end', () => resolve(Buffer.concat(chunks)));
    out.on('error', reject);
    Promise.resolve(img.streamFn(out)).catch(reject);
  });
}

test('new media trigger includes a poster image fetched from Jellyfin', async () => {
  const { calls } = await start(undefined, {
    'GET /Items/i1/Images/Primary': { status: 200, bytes: 'JPEGDATA', contentType: 'image/jpeg' },
  });
  await hook({ ...base, NotificationType: 'ItemAdded' });
  const t = homey.cards.media_added.triggered[0];
  assert.equal(t.mediaTitle, 'Film');
  assert.equal(t.itemType, 'Movie');
  assert.ok(t.poster && t.poster.updated);
  assert.equal(calls.length, 0, 'poster is only downloaded when a Flow uses it');
  const bytes = await readStream(t.poster);
  assert.equal(bytes.toString(), 'JPEGDATA');
  assert.equal(calls[0].headers.Authorization, 'MediaBrowser Token="KEY"');
  assert.equal(homey.timeouts[0].ms, 60 * 60 * 1000);
  await homey.timeouts[0].fn();
  assert.ok(t.poster.unregistered);
});

test('episodes use the series poster', async () => {
  const { calls } = await start(undefined, {
    'GET /Items/series9/Images/Primary': { status: 200, bytes: 'SERIES' },
  });
  await hook({ ...base, NotificationType: 'ItemAdded', ItemType: 'Episode', SeriesName: 'Show', SeriesId: 'series9' });
  assert.equal(homey.cards.media_added.triggered[0].mediaTitle, 'Show - Film');
  const bytes = await readStream(homey.cards.media_added.triggered[0].poster);
  assert.equal(bytes.toString(), 'SERIES');
  assert.match(calls[0].url, /\/Items\/series9\/Images\/Primary/);
});

test('poster falls back to the app artwork when Jellyfin has none or no API key is set', async () => {
  const fs = require('fs');
  const path = require('path');
  const artwork = fs.readFileSync(path.join(__dirname, '..', 'assets', 'images', 'xlarge.jpg'));

  await start(undefined, { 'GET /Items/i1/Images/Primary': { status: 404 } });
  await hook({ ...base, NotificationType: 'ItemAdded' });
  assert.deepEqual(await readStream(homey.cards.media_added.triggered[0].poster), artwork);

  await start({});
  await hook({ ...base, NotificationType: 'ItemAdded' });
  assert.deepEqual(await readStream(homey.cards.media_added.triggered[0].poster), artwork);
});

// --- 1.2.0: now playing widget ---

const nowPlayingApi = require('../widgets/jellyfin_now_playing/api');

test('now playing widget lists active sessions with progress and poster', async () => {
  nowPlayingApi._posterCache.clear();
  await start(undefined, {
    'GET /Sessions': {
      status: 200,
      body: [
        { UserName: 'anna', DeviceName: 'TV', PlayState: { PositionTicks: 600000000, IsPaused: true },
          NowPlayingItem: { Id: 'e1', Name: 'Pilot', Type: 'Episode', SeriesName: 'Show', SeriesId: 's1', ParentIndexNumber: 1, IndexNumber: 3, RunTimeTicks: 1800000000 } },
        { UserName: 'bob', DeviceName: 'Web', PlayState: {} },
      ],
    },
    'GET /Items/s1/Images/Primary': { status: 200, bytes: 'IMG', contentType: 'image/png' },
  });
  const res = await nowPlayingApi.getNowPlaying({ homey });
  assert.equal(res.configured, true);
  assert.deepEqual(res.sessions, [{
    title: 'Show - Pilot', name: 'Show', detail: 'S01E03 · Pilot', itemType: 'Episode', userName: 'anna', deviceName: 'TV',
    paused: true, positionSeconds: 60, durationSeconds: 180,
    imageUrl: `data:image/png;base64,${Buffer.from('IMG').toString('base64')}`,
  }]);
});

test('now playing widget reports when the app is not configured', async () => {
  await start({});
  assert.deepEqual(await nowPlayingApi.getNowPlaying({ homey }), { configured: false, sessions: [] });
});

// --- 1.3.0: conditions, player actions, new triggers, widget settings ---

const liveSessions = [
  { Id: 's1', UserId: 'u-anna', UserName: 'anna', DeviceId: 'd-tv', DeviceName: 'TV', Client: 'Android TV',
    NowPlayingItem: { Name: 'Film', Type: 'Movie' }, PlayState: { IsPaused: false } },
  { Id: 's2', UserId: 'u-bob', UserName: 'bob', DeviceId: 'd-phone', DeviceName: 'Phone', Client: 'iOS',
    NowPlayingItem: { Name: 'Song', Type: 'Audio' }, PlayState: { IsPaused: true } },
  { Id: 's3', UserId: 'u-carl', UserName: 'carl', DeviceId: 'd-web', DeviceName: 'Web', Client: 'Web' },
];

test('"something is playing" ignores paused players and can filter by type', async () => {
  await start(undefined, { 'GET /Sessions': { status: 200, body: liveSessions } });
  const run = homey.cards.something_playing.run;
  assert.equal(await run({ mediaType: 'any' }), true);
  assert.equal(await run({ mediaType: 'Movie' }), true);
  assert.equal(await run({ mediaType: 'Audio' }), false); // bob's song is paused
  assert.equal(await run({ mediaType: 'Episode' }), false);
});

test('"user is playing" and "player is paused" match on ids, with names as fallback', async () => {
  await start(undefined, { 'GET /Sessions': { status: 200, body: liveSessions } });
  assert.equal(await homey.cards.user_is_playing.run({ user: { id: 'u-anna', name: 'anna' } }), true);
  assert.equal(await homey.cards.user_is_playing.run({ user: { id: 'u-bob', name: 'bob' } }), false);
  assert.equal(await homey.cards.user_is_playing.run({ user: { name: 'anna' } }), true);
  assert.equal(await homey.cards.device_is_paused.run({ device: { id: 'd-phone', name: 'Phone' } }), true);
  assert.equal(await homey.cards.device_is_paused.run({ device: { id: 'd-tv', name: 'TV' } }), false);
  assert.equal(await homey.cards.device_is_paused.run({ device: { id: 'd-web', name: 'Web' } }), false);
});

test('show message posts header, text and timeout to the chosen player', async () => {
  const { calls } = await start(undefined, {
    'GET /Sessions': { status: 200, body: liveSessions },
    'POST /Sessions/s1/Message': { status: 204 },
  });
  await homey.cards.show_message.run({ text: 'Someone is at the door', device: { id: 'd-tv', name: 'TV' }, seconds: 8 });
  const post = calls.find(c => c.method === 'POST');
  assert.equal(new URL(post.url).pathname, '/Sessions/s1/Message');
  assert.deepEqual(post.body, { Header: 'Homey', Text: 'Someone is at the door', TimeoutMs: 3500 });
  assert.equal(post.headers['Content-Type'], 'application/json');
});

test('show message can go to all connected players', async () => {
  const { calls } = await start(undefined, {
    'GET /Sessions': { status: 200, body: liveSessions },
    'POST /Sessions/s1/Message': { status: 204 },
    'POST /Sessions/s2/Message': { status: 204 },
    'POST /Sessions/s3/Message': { status: 204 },
  });
  await homey.cards.show_message.run({ text: 'Dinner', device: { id: '__all__', name: 'All connected players' }, seconds: 5 });
  assert.equal(calls.filter(c => c.method === 'POST').length, 3);
});

test('player actions explain when the player is not connected', async () => {
  await start(undefined, { 'GET /Sessions': { status: 200, body: liveSessions } });
  await assert.rejects(homey.cards.stop_playback.run({ device: { id: 'd-gone', name: 'Bedroom TV' } }),
    /Bedroom TV isn't connected to Jellyfin right now/);
});

test('stop, next and previous send the matching playstate command', async () => {
  const { calls } = await start(undefined, {
    'GET /Sessions': { status: 200, body: liveSessions },
    'POST /Sessions/s2/Playing/Stop': { status: 204 },
    'POST /Sessions/s2/Playing/NextTrack': { status: 204 },
    'POST /Sessions/s2/Playing/PreviousTrack': { status: 204 },
  });
  const device = { id: 'd-phone', name: 'Phone' };
  await homey.cards.stop_playback.run({ device });
  await homey.cards.next_track.run({ device });
  await homey.cards.previous_track.run({ device });
  assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => new URL(c.url).pathname),
    ['/Sessions/s2/Playing/Stop', '/Sessions/s2/Playing/NextTrack', '/Sessions/s2/Playing/PreviousTrack']);
});

test('volume and mute use general commands', async () => {
  const { calls } = await start(undefined, {
    'GET /Sessions': { status: 200, body: liveSessions },
    'POST /Sessions/s1/Command': { status: 204 },
  });
  await homey.cards.set_volume.run({ device: { id: 'd-tv', name: 'TV' }, volume: 0.35 });
  await homey.cards.mute_player.run({ device: { id: 'd-tv', name: 'TV' }, mute: 'Mute' });
  const posts = calls.filter(c => c.method === 'POST');
  assert.deepEqual(posts[0].body, { Name: 'SetVolume', Arguments: { Volume: '35' } });
  assert.deepEqual(posts[1].body, { Name: 'Mute' });
});

test('play item sends the play command and item id to the player', async () => {
  const { calls } = await start(undefined, {
    'GET /Sessions': { status: 200, body: liveSessions },
    'POST /Sessions/s3/Playing': { status: 204 },
  });
  await homey.cards.play_item.run({ mode: 'PlayShuffle', item: { id: 'item42', name: 'Party' }, device: { id: 'd-web', name: 'Web' } });
  const post = new URL(calls.find(c => c.method === 'POST').url);
  assert.equal(post.pathname, '/Sessions/s3/Playing');
  assert.equal(post.searchParams.get('playCommand'), 'PlayShuffle');
  assert.equal(post.searchParams.get('itemIds'), 'item42');
});

test('autocomplete lists connected and remembered players, users and search results', async () => {
  const { calls } = await start(undefined, {
    'GET /Sessions': { status: 200, body: liveSessions },
    'GET /Devices': { status: 200, body: { Items: [
      { Id: 'd-tv', Name: 'TV', AppName: 'Android TV' },
      { Id: 'd-old', Name: 'Bedroom TV', AppName: 'Jellyfin Web', LastUserName: 'anna' }] } },
    'GET /Users': { status: 200, body: [{ Id: 'u-anna', Name: 'anna' }, { Id: 'u-bob', Name: 'bob' }] },
    'GET /Items': { status: 200, body: { Items: [{ Id: 'm1', Name: 'Inception', Type: 'Movie', ProductionYear: 2010 }] } },
  });
  const devices = await homey.cards.stop_playback.autocompletes.device('');
  assert.deepEqual(devices.map(d => d.id), ['d-tv', 'd-phone', 'd-web', 'd-old']);
  const forMessage = await homey.cards.show_message.autocompletes.device('');
  assert.equal(forMessage[0].id, '__all__');
  assert.deepEqual((await homey.cards.device_is_paused.autocompletes.device('bed')).map(d => d.id), ['d-old']);
  assert.deepEqual(await homey.cards.user_is_playing.autocompletes.user('bo'), [{ name: 'bob', id: 'u-bob' }]);
  const items = await homey.cards.play_item.autocompletes.item('incep');
  assert.deepEqual(items, [{ name: 'Inception', description: 'Movie · 2010', id: 'm1' }]);
  const search = new URL(calls.filter(c => c.url.includes('/Items')).pop().url);
  assert.equal(search.searchParams.get('searchTerm'), 'incep');
});

test('autocomplete returns an empty list instead of failing when Jellyfin is down', async () => {
  await start(undefined, {});
  assert.deepEqual(await homey.cards.user_is_playing.autocompletes.user(''), []);
});

test('new webhook triggers pass their tokens', async () => {
  await start();
  const post = body => api.postJellyfinWebhook({ homey, body, query: {} });
  await post({ NotificationType: 'TaskCompleted', TaskName: 'Scan Media Library', ResultStatus: 'Completed' });
  await post({ NotificationType: 'AuthenticationFailure', Username: 'eve', DeviceName: 'Laptop', App: 'Jellyfin Web', RemoteEndPoint: '10.0.0.9' });
  await post({ NotificationType: 'UserLockedOut', NotificationUsername: 'eve' });
  await post({ NotificationType: 'PendingRestart' });
  await post({ NotificationType: 'SubtitleDownloadFailure', Name: 'Pilot', SeriesName: 'Lost', ItemType: 'Episode' });
  assert.deepEqual(homey.cards.task_completed.triggered, [{ taskName: 'Scan Media Library', status: 'Completed', errorMessage: '' }]);
  assert.deepEqual(homey.cards.login_failed.triggered, [{ userName: 'eve', deviceName: 'Laptop', client: 'Jellyfin Web', ipAddress: '10.0.0.9' }]);
  assert.deepEqual(homey.cards.user_locked_out.triggered, [{ userName: 'eve' }]);
  assert.equal(homey.cards.restart_needed.triggered.length, 1);
  assert.deepEqual(homey.cards.subtitle_download_failed.triggered, [{ mediaTitle: 'Lost - Pilot', itemType: 'Episode' }]);
});

const recentApi = require('../widgets/jellyfin_widget/api.js');

test('recently added widget keeps the old defaults when it has no settings', async () => {
  const { calls } = await start(undefined, { 'GET /Items': { status: 200, body: { Items: [] } } });
  await recentApi.getRecentItems({ homey, query: {} });
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get('IncludeItemTypes'), 'Movie');
  assert.equal(url.searchParams.get('Limit'), '5');
  assert.equal(url.searchParams.get('ParentId'), null);
});

test('recently added widget uses type, library and count settings', async () => {
  const { calls } = await start(undefined, {
    'GET /Items': { status: 200, body: { Items: [{ Id: 'e1', Type: 'Episode', Name: 'Pilot', SeriesName: 'Lost', SeriesId: 'ser1' }] } },
    'GET /Items/ser1/Images/Primary': { status: 200, bytes: 'img', contentType: 'image/jpeg' },
  });
  const lib = '0123456789abcdef0123456789abcdef';
  const items = await recentApi.getRecentItems({ homey, query: { mediaType: 'Episode', count: '12', library: lib } });
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get('IncludeItemTypes'), 'Episode');
  assert.equal(url.searchParams.get('Limit'), '12');
  assert.equal(url.searchParams.get('ParentId'), lib);
  assert.equal(items[0].title, 'Lost - Pilot');
  assert.ok(items[0].imageUrl.startsWith('data:image/jpeg;base64,'));
  assert.equal(recentApi._readOptions({ library: '../etc' }).library, null);
});

test('now playing widget can follow a single user', async () => {
  await start(undefined, { 'GET /Sessions': { status: 200, body: liveSessions } });
  const res = await nowPlayingApi.getNowPlaying({ homey, query: { userId: 'u-bob' } });
  assert.equal(res.filtered, true);
  assert.deepEqual(res.sessions.map(s => s.userName), ['bob']);
});

test('widget setting autocompletes list libraries and users', async () => {
  await start(undefined, {
    'GET /Library/VirtualFolders': { status: 200, body: [{ Name: 'Movies', ItemId: 'lib1', CollectionType: 'movies' }] },
    'GET /Users': { status: 200, body: [{ Id: 'u-anna', Name: 'anna' }] },
  });
  const libs = await homey.dashboards.widgets.jellyfin_widget.library('');
  assert.deepEqual(libs.map(l => l.id), ['', 'lib1']);
  const users = await homey.dashboards.widgets.jellyfin_now_playing.user('');
  assert.deepEqual(users.map(u => u.name), ['Everyone', 'anna']);
});
