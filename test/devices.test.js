'use strict';

/**
 * Tests for the optional devices added in 1.4.0, and for the promise that
 * nothing from 1.3.0 changes for people who don't add any devices.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

// --- Minimal stand-in for the Homey SDK ---
class FakeApp {
  constructor(homey) { this.homey = homey; this.id = 'com.jellyfin.server'; }
  log() {}
  error() {}
}
class FakeDriver {
  constructor(homey) { this.homey = homey; }
  log() {}
  error() {}
}
class FakeDevice {
  constructor({ homey, driver, data, store = {}, name, capabilities }) {
    this.homey = homey;
    this.driver = driver;
    this.data = data;
    this.store = store;
    this.name = name;
    this.values = Object.fromEntries(capabilities.map(c => [c, null]));
    this.listeners = {};
    this.available = true;
    this.unavailableMessage = null;
    this.setCalls = [];
  }
  log() {}
  error() {}
  getData() { return this.data; }
  getStoreValue(key) { return this.store[key]; }
  getName() { return this.name; }
  hasCapability(c) { return c in this.values; }
  getCapabilityValue(c) { return this.values[c]; }
  async setCapabilityValue(c, v) { this.values[c] = v; this.setCalls.push([c, v]); }
  registerCapabilityListener(c, fn) {
    if (!(c in this.values)) throw new Error(`Invalid Capability: ${c}`);
    this.listeners[c] = fn;
  }
  getAvailable() { return this.available; }
  async setAvailable() { this.available = true; this.unavailableMessage = null; }
  async setUnavailable(message) { this.available = false; this.unavailableMessage = message; }
  async setAlbumArtImage(image) { this.albumArt = image; }
  async addCapability(c) { this.values[c] = null; }
  async removeCapability(c) { delete this.values[c]; delete this.listeners[c]; }
  getSetting(key) { return (this.settings || {})[key]; }
  async setSettings(settings) { this.settings = { ...(this.settings || {}), ...settings }; }
}

const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'homey') return { App: FakeApp, Driver: FakeDriver, Device: FakeDevice };
  return originalLoad.call(this, request, ...rest);
};

const JellyfinApp = require('../app');
const api = require('../api');
const DeviceHub = require('../lib/device-hub');
const state = require('../lib/device-state');
const PlayerDriver = require('../drivers/player/driver');
const PlayerDevice = require('../drivers/player/device');
const UserDriver = require('../drivers/user/driver');
const UserDevice = require('../drivers/user/device');
const ServerDriver = require('../drivers/server/driver');
const ServerDevice = require('../drivers/server/device');
const appJson = require('../app.json');
const baseline = require('./fixtures/v1.3.0-public-surface.json');
const jpeg = require('jpeg-js');
const { padToSquare } = require('../lib/poster');

// --- Fake Homey runtime with manual timers ---

function makeHomey(settings = { serverAddress: 'http://jf.local:8096', apiKey: 'KEY' }) {
  const cards = {};
  const card = (id) => {
    cards[id] = cards[id] || {
      run: null,
      autocompletes: {},
      triggered: [],
      registerRunListener(fn) { this.run = fn; return this; },
      registerArgumentAutocompleteListener(name, fn) { this.autocompletes[name] = fn; return this; },
      getArgument(name) {
        const self = this;
        return { registerAutocompleteListener(fn) { self.autocompletes[name] = fn; } };
      },
      async trigger(...args) { this.triggered.push(args); },
    };
    return cards[id];
  };
  const store = { ...settings };
  const timers = new Map();
  let nextTimer = 1;
  const homey = {
    cards,
    timers,
    flow: {
      getTriggerCard: card, getActionCard: card, getConditionCard: card, getDeviceTriggerCard: card,
    },
    settings: { get: k => store[k], set: (k, v) => { store[k] = v; }, unset: (k) => { delete store[k]; } },
    cloud: { getHomeyId: async () => 'abc123' },
    images: {
      async createImage() {
        return {
          updates: 0, setStream(fn) { this.streamFn = fn; }, async update() { this.updates += 1; }, async unregister() {},
        };
      },
    },
    setInterval(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms, repeat: true }); return id; },
    clearInterval(id) { timers.delete(id); },
    setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms, repeat: false }); return id; },
    clearTimeout(id) { timers.delete(id); },
    log() {},
    error() {},
  };
  return homey;
}

function makeFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    calls.push({ url, path: u.pathname, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : undefined });
    const key = `${opts.method || 'GET'} ${u.pathname}`;
    let r = typeof routes[key] === 'function' ? routes[key]() : routes[key];
    r = r || { status: 404 };
    if (r.throws) throw new Error(r.throws);
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      statusText: '',
      json: async () => r.body,
    };
  };
  return { fetchImpl, calls };
}

async function startApp(routes = {}, settings) {
  const homey = makeHomey(settings);
  const app = new JellyfinApp(homey);
  const f = makeFetch(routes);
  app.fetchImpl = f.fetchImpl;
  await app.onInit();
  homey.app = app;
  return { homey, app, calls: f.calls };
}

/** Runs pending one-shot timers (debounced refreshes) and waits for the work they start. */
async function flush(homey) {
  for (let i = 0; i < 5; i++) {
    for (const [id, t] of [...homey.timers]) {
      if (!t.repeat) { homey.timers.delete(id); t.fn(); }
    }
    await new Promise(resolve => setImmediate(resolve));
  }
  if (homey.app.deviceHub && homey.app.deviceHub.polling) await homey.app.deviceHub.polling;
  await new Promise(resolve => setImmediate(resolve));
}

async function addDevice(homey, Driver, Device, { data, store, name }) {
  const driver = new Driver(homey);
  await driver.onInit();
  const capabilities = appJson.drivers.find(d => d.id === Driver.name.replace('Driver', '').toLowerCase()).capabilities;
  const device = new Device({ homey, driver, data, store, name, capabilities });
  await device.onInit();
  return { driver, device };
}

// --- 1.3.0 public surface: nothing an existing Flow depends on may change ---

test('every 1.3.0 flow card keeps its id, arguments and tokens; new arguments are optional', () => {
  const placeholders = t => ((t && t.en) || '').match(/\[\[\w+\]\]/g) || [];
  for (const type of ['triggers', 'conditions', 'actions']) {
    for (const old of baseline.flow[type]) {
      const now = appJson.flow[type].find(c => c.id === old.id);
      assert.ok(now, `${type} card ${old.id} is missing`);
      for (const p of placeholders(old.titleFormatted)) {
        assert.ok(placeholders(now.titleFormatted).includes(p), `${old.id} title lost ${p}`);
      }
      const args = JSON.parse(JSON.stringify((now.args || []).map(a => ({ name: a.name, type: a.type, values: a.values && a.values.map(v => v.id) }))));
      assert.deepEqual(args.slice(0, old.args.length), old.args, `${old.id} args changed`);
      for (const added of (now.args || []).slice(old.args.length)) {
        assert.equal(added.required, false, `${old.id} new argument ${added.name} must be optional`);
      }
      assert.deepEqual((now.tokens || []).map(t => ({ name: t.name, type: t.type })), old.tokens, `${old.id} tokens changed`);
    }
  }
});

test('app API, widgets, permissions and minimum Homey version are unchanged', () => {
  assert.deepEqual(appJson.api, baseline.api);
  assert.deepEqual(Object.keys(appJson.widgets), baseline.widgets);
  for (const [id, settings] of Object.entries(baseline.widgetSettings)) {
    assert.deepEqual(appJson.widgets[id].settings.map(s => s.id), settings);
  }
  assert.deepEqual(appJson.permissions || [], baseline.permissions);
  assert.equal(appJson.compatibility, baseline.compatibility);
});

test('new device cards do not reuse any 1.3.0 card id', () => {
  const oldIds = new Set(['triggers', 'conditions', 'actions'].flatMap(t => baseline.flow[t].map(c => c.id)));
  const newCards = ['triggers', 'conditions', 'actions'].flatMap(t => appJson.flow[t].filter(c => !oldIds.has(c.id)));
  assert.ok(newCards.length > 0);
  for (const c of newCards) {
    assert.ok(c.args.some(a => a.type === 'device'), `${c.id} should be a device card`);
  }
});

// --- No devices: the app behaves exactly as 1.3.0 ---

test('without devices the app never polls Jellyfin', async () => {
  const { homey, app, calls } = await startApp({ 'GET /Sessions': { status: 200, body: [] } });
  assert.equal(app.deviceHub, undefined);
  assert.equal(homey.timers.size, 0);
  const res = await api.postJellyfinWebhook({
    homey, query: {}, body: { NotificationType: 'PlaybackStart', Name: 'Film', NotificationUsername: 'anna', DeviceName: 'TV', ItemType: 'Movie' },
  });
  assert.equal(res.status, 'success');
  assert.equal(homey.cards.media_played.triggered.length, 1);
  await flush(homey);
  assert.equal(calls.length, 0);
});

test('a failing device refresh can never break the webhook triggers', async () => {
  const { homey, app } = await startApp();
  app.deviceHub = { refreshSoon() { throw new Error('boom'); } };
  const res = await api.postJellyfinWebhook({
    homey, query: {}, body: { NotificationType: 'PlaybackStop', Name: 'Film', NotificationUsername: 'anna', DeviceName: 'TV', ItemType: 'Movie' },
  });
  assert.equal(res.status, 'success');
  assert.equal(homey.cards.media_stopped.triggered.length, 1);
});

// --- Shared poller ---

test('the hub only polls while at least one device is subscribed', async () => {
  const { homey, app, calls } = await startApp({ 'GET /Sessions': { status: 200, body: [] } });
  const hub = app.getDeviceHub();
  hub.refreshSoon();
  assert.equal(homey.timers.size, 0);

  const seen = [];
  const unsubscribe = hub.subscribe({ onSessions: s => seen.push(s) });
  assert.ok([...homey.timers.values()].some(t => t.repeat && t.ms === DeviceHub.POLL_MS));
  await flush(homey);
  assert.equal(seen.length, 1);
  assert.equal(calls.filter(c => c.path === '/Sessions').length, 1);

  unsubscribe();
  assert.equal(homey.timers.size, 0);
});

test('several refresh requests close together make one request', async () => {
  const { homey, app, calls } = await startApp({ 'GET /Sessions': { status: 200, body: [] } });
  const hub = app.getDeviceHub();
  hub.subscribe({ onSessions() {} });
  await flush(homey);
  hub.refreshSoon();
  hub.refreshSoon();
  app.notifyDevicesSoon();
  await flush(homey);
  assert.equal(calls.filter(c => c.path === '/Sessions').length, 2);
});

// --- Mapping Jellyfin sessions ---

const episodeSession = {
  Id: 's1',
  DeviceId: 'tv-1',
  DeviceName: 'Living Room TV',
  UserId: 'u-anna',
  UserName: 'anna',
  NowPlayingItem: {
    Id: 'ep1', Type: 'Episode', Name: 'Pilot', SeriesName: 'Show', SeriesId: 'series1', SeasonName: 'Season 1',
    ParentIndexNumber: 1, IndexNumber: 2, RunTimeTicks: 30 * 60 * 10000000,
  },
  PlayState: { PositionTicks: 90 * 10000000, IsPaused: false, VolumeLevel: 40, IsMuted: false, PlayMethod: 'Transcode' },
};

test('player state shows episodes, tracks and movies in Homey media fields', () => {
  const s = state.playerState([episodeSession], { id: 'tv-1' });
  assert.equal(s.connected, true);
  assert.equal(s.playing, true);
  assert.equal(s.track, 'S01E02 · Pilot');
  assert.equal(s.artist, 'Show');
  assert.equal(s.album, 'Season 1');
  assert.equal(s.position, 90);
  assert.equal(s.duration, 1800);
  assert.equal(s.volume, 0.4);
  assert.equal(s.posterId, 'series1');
  assert.equal(s.title, 'Show - Pilot');

  const track = state.mediaFields({ Type: 'Audio', Name: 'Song', Artists: ['Band'], Album: 'LP' });
  assert.deepEqual(track, { track: 'Song', artist: 'Band', album: 'LP' });
  const movie = state.mediaFields({ Type: 'Movie', Name: 'Film', ProductionYear: 1999 });
  assert.deepEqual(movie, { track: 'Film', artist: '1999', album: '' });
});

test('player matching uses the device id, and the name only as a fallback', () => {
  const other = { ...episodeSession, Id: 's2', DeviceId: 'tv-2', DeviceName: 'Bedroom' };
  assert.equal(state.findPlayerSession([episodeSession, other], { id: 'tv-2', name: 'Living Room TV' }).Id, 's2');
  assert.equal(state.findPlayerSession([episodeSession], { id: 'new-id', name: 'Living Room TV' }).Id, 's1');
  assert.equal(state.findPlayerSession([episodeSession], { id: 'gone', name: 'Kitchen' }), null);
  assert.equal(state.playerState([], { id: 'tv-1' }).connected, false);
});

test('user state counts playing, not paused, as watching', () => {
  assert.equal(state.userState([episodeSession], { id: 'u-anna' }).watching, true);
  assert.equal(state.userState([episodeSession], { id: 'u-anna' }).player, 'Living Room TV');
  const paused = { ...episodeSession, PlayState: { IsPaused: true } };
  assert.equal(state.userState([paused], { id: 'u-anna' }).watching, false);
  assert.equal(state.userState([episodeSession], { id: 'u-bob' }).watching, false);
});

test('server streams count paused streams and transcodes', () => {
  const paused = { ...episodeSession, Id: 's2', PlayState: { IsPaused: true, PlayMethod: 'DirectPlay' } };
  const idle = { Id: 's3' };
  assert.deepEqual(state.serverStreams([episodeSession, paused, idle]), { streams: 2, transcodes: 1 });
});

// --- Player device ---

test('player device shows what is playing and fires triggers only on changes', async () => {
  let sessions = [];
  const { homey } = await startApp({ 'GET /Sessions': () => ({ status: 200, body: sessions }) });
  const { device } = await addDevice(homey, PlayerDriver, PlayerDevice, {
    data: { id: 'tv-1' }, store: { deviceName: 'Living Room TV' }, name: 'TV',
  });
  await flush(homey);
  assert.equal(device.getCapabilityValue('jellyfin_connected'), false);
  assert.equal(homey.cards.player_disconnected.triggered.length, 0, 'no triggers for the first state');

  sessions = [{ ...episodeSession, NowPlayingItem: undefined }];
  await homey.app.deviceHub.poll();
  assert.equal(device.getCapabilityValue('jellyfin_connected'), true);
  assert.equal(homey.cards.player_connected.triggered.length, 1);

  sessions = [episodeSession];
  await homey.app.deviceHub.poll();
  assert.equal(device.getCapabilityValue('speaker_playing'), true);
  assert.equal(device.getCapabilityValue('speaker_artist'), 'Show');
  assert.equal(device.getCapabilityValue('jellyfin_user'), 'anna');
  assert.equal(device.albumArt.updates, 1);
  assert.deepEqual(homey.cards.player_media_started.triggered[0][1], { mediaTitle: 'Show - Pilot', userName: 'anna', itemType: 'Episode' });

  await homey.app.deviceHub.poll();
  assert.equal(homey.cards.player_media_started.triggered.length, 1, 'same item does not trigger again');

  sessions = [{ ...episodeSession, NowPlayingItem: undefined }];
  await homey.app.deviceHub.poll();
  assert.equal(homey.cards.player_media_stopped.triggered.length, 1);
  assert.equal(device.getCapabilityValue('speaker_playing'), false);
});

test('player only counts as disconnected after two failed polls in a row', async () => {
  let fail = false;
  const { homey } = await startApp({
    'GET /Sessions': () => (fail ? { throws: 'ECONNREFUSED' } : { status: 200, body: [episodeSession] }),
  });
  const { device } = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'TV' });
  await flush(homey);
  assert.equal(device.getCapabilityValue('jellyfin_connected'), true);
  fail = true;
  await homey.app.deviceHub.poll();
  assert.equal(device.getCapabilityValue('jellyfin_connected'), true);
  await homey.app.deviceHub.poll();
  assert.equal(device.getCapabilityValue('jellyfin_connected'), false);
  assert.equal(homey.cards.player_disconnected.triggered.length, 1);
});

test('player controls send commands to the matching session', async () => {
  let paused = false;
  const { homey, calls } = await startApp({
    'GET /Sessions': () => ({ status: 200, body: [{ ...episodeSession, PlayState: { ...episodeSession.PlayState, IsPaused: paused } }] }),
    'POST /Sessions/s1/Playing/Pause': () => { paused = true; return { status: 204 }; },
    'POST /Sessions/s1/Playing/NextTrack': { status: 204 },
    'POST /Sessions/s1/Command': { status: 204 },
    'POST /Sessions/s1/Playing': { status: 204 },
    'POST /Sessions/s1/Message': { status: 204 },
  });
  const { device, driver } = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'TV' });
  device.delay = async () => {};
  await device.listeners.speaker_playing(false);
  await device.listeners.speaker_next(true);
  await device.listeners.volume_set(0.25);
  await homey.cards.player_play_item.run({ device, item: { id: 'movie1' }, mode: 'PlayShuffle' });
  await homey.cards.player_show_message.run({ device, text: 'Dinner', seconds: 5 });
  const posts = calls.filter(c => c.method === 'POST');
  assert.deepEqual(posts.map(c => c.path), [
    '/Sessions/s1/Playing/Pause', '/Sessions/s1/Playing/NextTrack', '/Sessions/s1/Command', '/Sessions/s1/Playing', '/Sessions/s1/Message',
  ]);
  assert.deepEqual(posts[2].body, { Name: 'SetVolume', Arguments: { Volume: '25' } });
  assert.ok(posts[3].url.includes('playCommand=PlayShuffle') && posts[3].url.includes('itemIds=movie1'));
  assert.deepEqual(posts[4].body, { Header: 'Homey', Text: 'Dinner', TimeoutMs: 3500 });
  assert.ok(driver);
});

test('player commands explain when the player is not connected', async () => {
  const { homey } = await startApp({ 'GET /Sessions': { status: 200, body: [] } });
  const { device } = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'TV' });
  await assert.rejects(device.listeners.speaker_playing(true), /TV isn't connected/);
});

test('devices become unavailable with a clear message when the app is not set up', async () => {
  const { homey } = await startApp({}, {});
  const { device } = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'TV' });
  await flush(homey);
  assert.equal(device.getAvailable(), false);
  assert.match(device.unavailableMessage, /app settings/);
});

test('player pairing lists connected and remembered players, and explains missing settings', async () => {
  const { homey } = await startApp({
    'GET /Sessions': { status: 200, body: [episodeSession] },
    'GET /Devices': { status: 200, body: { Items: [{ Id: 'phone-1', Name: 'Phone', AppName: 'Jellyfin Android' }] } },
  });
  const driver = new PlayerDriver(homey);
  await driver.onInit();
  const list = await driver.onPairListDevices();
  assert.deepEqual(list.map(d => d.data.id), ['tv-1', 'phone-1']);
  assert.equal(list[0].store.deviceName, 'Living Room TV');

  const unset = await startApp({}, {});
  const driver2 = new PlayerDriver(unset.homey);
  await driver2.onInit();
  await assert.rejects(driver2.onPairListDevices(), /app settings/);
});

// --- User device ---

test('user device shows watching status and fires started/stopped watching', async () => {
  let sessions = [];
  const { homey } = await startApp({
    'GET /Sessions': () => ({ status: 200, body: sessions }),
    'GET /Users': { status: 200, body: [{ Id: 'u-anna', Name: 'anna' }] },
  });
  const pairing = new UserDriver(homey);
  await pairing.onInit();
  assert.deepEqual(await pairing.onPairListDevices(), [{ name: 'anna', data: { id: 'u-anna' }, store: { userName: 'anna' } }]);

  const { device } = await addDevice(homey, UserDriver, UserDevice, { data: { id: 'u-anna' }, name: 'anna' });
  await flush(homey);
  assert.equal(device.getCapabilityValue('jellyfin_watching'), false);

  sessions = [episodeSession];
  await homey.app.deviceHub.poll();
  assert.equal(device.getCapabilityValue('jellyfin_watching'), true);
  assert.equal(device.getCapabilityValue('jellyfin_watching_title'), 'Show - Pilot');
  assert.equal(device.getCapabilityValue('jellyfin_watching_on'), 'Living Room TV');
  assert.deepEqual(homey.cards.user_started_watching.triggered[0][1], { mediaTitle: 'Show - Pilot', deviceName: 'Living Room TV', itemType: 'Episode' });
  assert.equal(await homey.cards.user_is_watching.run({ device }), true);

  sessions = [{ ...episodeSession, PlayState: { IsPaused: true } }];
  await homey.app.deviceHub.poll();
  assert.equal(homey.cards.user_stopped_watching.triggered.length, 1);
});

test('user device never writes to Jellyfin', async () => {
  const { homey, calls } = await startApp({ 'GET /Sessions': { status: 200, body: [episodeSession] } });
  await addDevice(homey, UserDriver, UserDevice, { data: { id: 'u-anna' }, name: 'anna' });
  await flush(homey);
  await homey.app.deviceHub.poll();
  assert.ok(calls.length > 0);
  assert.ok(calls.every(c => c.method === 'GET'));
});

// --- Server device ---

test('server device shows streams, version and restart status, and online/offline', async () => {
  let fail = false;
  const { homey, calls } = await startApp({
    'GET /Sessions': () => (fail ? { throws: 'ETIMEDOUT' } : { status: 200, body: [episodeSession] }),
    'GET /System/Info': { status: 200, body: { Id: 'srv1', ServerName: 'Østreborg', Version: '12.4.0', HasPendingRestart: true } },
    'POST /System/Restart': { status: 204 },
  });
  const pairing = new ServerDriver(homey);
  await pairing.onInit();
  assert.deepEqual(await pairing.onPairListDevices(), [{ name: 'Østreborg', data: { id: 'srv1' } }]);

  const { device } = await addDevice(homey, ServerDriver, ServerDevice, { data: { id: 'srv1' }, name: 'Jellyfin' });
  await flush(homey);
  assert.equal(device.getCapabilityValue('jellyfin_online'), true);
  assert.equal(device.getCapabilityValue('jellyfin_streams'), 1);
  assert.equal(device.getCapabilityValue('jellyfin_transcodes'), 1);
  assert.equal(device.getCapabilityValue('jellyfin_version'), '12.4.0');
  assert.equal(device.getCapabilityValue('jellyfin_restart_pending'), true);

  fail = true;
  await homey.app.deviceHub.poll();
  await homey.app.deviceHub.poll();
  assert.equal(device.getCapabilityValue('jellyfin_online'), false);
  assert.equal(device.getCapabilityValue('jellyfin_streams'), 0);
  assert.equal(homey.cards.server_went_offline.triggered.length, 1);

  fail = false;
  await homey.app.deviceHub.poll();
  assert.equal(homey.cards.server_came_online.triggered.length, 1);

  await homey.cards.server_restart.run({ device });
  assert.ok(calls.some(c => c.method === 'POST' && c.path === '/System/Restart'));
});

test('removing the last device stops all polling', async () => {
  const { homey } = await startApp({
    'GET /Sessions': { status: 200, body: [] },
    'GET /System/Info': { status: 200, body: { Id: 'srv1' } },
  });
  const a = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'TV' });
  const b = await addDevice(homey, ServerDriver, ServerDevice, { data: { id: 'srv1' }, name: 'Jellyfin' });
  await flush(homey);
  await a.device.onDeleted();
  assert.ok(homey.timers.size > 0);
  await b.device.onDeleted();
  assert.equal(homey.timers.size, 0);
  assert.equal(homey.app.deviceHub.active, false);
});

// --- On-screen messages ---

async function runTimers(homey) {
  // Fires pending one-shot timers one round at a time, like time passing.
  for (const [id, t] of [...homey.timers]) {
    if (!t.repeat) { homey.timers.delete(id); await t.fn(); }
  }
}

test('messages are re-sent every 3 seconds until the chosen time is up', async () => {
  const { homey, calls } = await startApp({
    'GET /Sessions': { status: 200, body: [episodeSession] },
    'POST /Sessions/s1/Message': { status: 204 },
  });
  const { device } = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'TV' });
  await homey.app.deviceHub.poll();
  await homey.cards.player_show_message.run({ device, text: 'Door', seconds: 30, title: 'Ding dong' });
  for (let i = 0; i < 20; i++) await runTimers(homey);
  const sent = calls.filter(c => c.path === '/Sessions/s1/Message');
  assert.equal(sent.length, 10, '0, 3, 6 ... 27 seconds');
  assert.deepEqual(sent[0].body, { Header: 'Ding dong', Text: 'Door', TimeoutMs: 3500 });
});

test('a short message is sent once, and a new message replaces one still repeating', async () => {
  const { homey, app, calls } = await startApp({ 'POST /Sessions/s1/Message': { status: 204 } });
  await app.displayMessage('s1', { text: 'Short', seconds: 3 });
  for (let i = 0; i < 5; i++) await runTimers(homey);
  assert.equal(calls.length, 1);

  await app.displayMessage('s1', { text: 'Long', seconds: 30 });
  await app.displayMessage('s1', { text: 'Newer', seconds: 6 });
  for (let i = 0; i < 20; i++) await runTimers(homey);
  const texts = calls.slice(1).map(c => c.body.Text);
  assert.deepEqual(texts, ['Long', 'Newer', 'Newer']);
});

test('the app-level message card takes an optional title and keeps "Homey" as default', async () => {
  const { homey, calls } = await startApp({
    'GET /Sessions': { status: 200, body: [episodeSession] },
    'POST /Sessions/s1/Message': { status: 204 },
  });
  await homey.cards.show_message.run({ text: 'Hi', device: { id: 'tv-1', name: 'TV' }, seconds: 3 });
  await homey.cards.show_message.run({ text: 'Hi', device: { id: 'tv-1', name: 'TV' }, seconds: 3, title: 'Kjøkken' });
  assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => c.body.Header), ['Homey', 'Kjøkken']);
});

// --- Poster padding ---

function solidJpeg(width, height, rgb) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgb[0]; data[i * 4 + 1] = rgb[1]; data[i * 4 + 2] = rgb[2]; data[i * 4 + 3] = 255;
  }
  return jpeg.encode({ data, width, height }, 95).data;
}

function pixel(img, x, y) {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}

test('portrait posters are padded to a square without stretching', () => {
  const padded = jpeg.decode(padToSquare(solidJpeg(200, 300, [200, 40, 40])));
  assert.equal(padded.width, 300);
  assert.equal(padded.height, 300);
  const centre = pixel(padded, 150, 150);
  assert.ok(Math.abs(centre[0] - 200) < 12 && centre[1] < 60, `centre is the poster: ${centre}`);
  const edge = pixel(padded, 5, 150);
  assert.ok(edge[0] < 110, `sides are a darkened fill: ${edge}`);
});

test('square covers and non-JPEG images are left unchanged', () => {
  const cover = solidJpeg(300, 300, [10, 200, 10]);
  assert.equal(padToSquare(cover), cover);
  const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
  assert.equal(padToSquare(png), png);
});

test('player album art fetches a JPEG poster and pads it', async () => {
  const poster = solidJpeg(200, 300, [30, 30, 200]);
  const { homey, app, calls } = await startApp({});
  app.fetchImpl = async (url) => {
    calls.push({ url });
    return { ok: true, status: 200, arrayBuffer: async () => poster };
  };
  const { PassThrough } = require('stream');
  const out = new PassThrough();
  const chunks = [];
  out.on('data', c => chunks.push(c));
  await app.pipePoster('item1', out);
  await new Promise(resolve => out.on('end', resolve));
  assert.ok(calls[0].url.includes('format=Jpg'));
  const img = jpeg.decode(Buffer.concat(chunks));
  assert.equal(img.width, img.height);
  assert.ok(homey);
});

// --- "Reached N %" triggers ---

function at(percent, base = episodeSession) {
  const ticks = Math.round(base.NowPlayingItem.RunTimeTicks * percent / 100);
  return { ...base, PlayState: { ...base.PlayState, PositionTicks: ticks } };
}

test('player "reached N %" fires when playback passes the chosen point', async () => {
  let sessions = [at(90)];
  const { homey } = await startApp({ 'GET /Sessions': () => ({ status: 200, body: sessions }) });
  const { device } = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'TV' });
  await flush(homey);
  const card = homey.cards.player_reached_percent;
  assert.equal(card.triggered.length, 0, 'nothing on the first reading');

  sessions = [at(96)];
  await homey.app.deviceHub.poll();
  assert.equal(card.triggered.length, 1);
  const [dev, tokens, state] = card.triggered[0];
  assert.equal(dev, device);
  assert.deepEqual(tokens, { mediaTitle: 'Show - Pilot', userName: 'anna', itemType: 'Episode' });
  assert.equal(await card.run({ percent: 95 }, state), true);
  assert.equal(await card.run({ percent: 90 }, state), false, '90 % was already passed before');
  assert.equal(await card.run({ percent: 99 }, state), false);

  sessions = [at(40)];
  await homey.app.deviceHub.poll();
  assert.equal(card.triggered.length, 1, 'jumping back does not trigger');
  sessions = [{ ...at(97), NowPlayingItem: { ...episodeSession.NowPlayingItem, Id: 'ep2' } }];
  await homey.app.deviceHub.poll();
  assert.equal(card.triggered.length, 1, 'a new item starts fresh');
});

test('user "reached N %" follows what the user is watching', async () => {
  let sessions = [at(10)];
  const { homey } = await startApp({ 'GET /Sessions': () => ({ status: 200, body: sessions }) });
  await addDevice(homey, UserDriver, UserDevice, { data: { id: 'u-anna' }, name: 'anna' });
  await flush(homey);
  sessions = [at(55)];
  await homey.app.deviceHub.poll();
  const card = homey.cards.user_reached_percent;
  assert.equal(card.triggered.length, 1);
  assert.deepEqual(card.triggered[0][1], { mediaTitle: 'Show - Pilot', deviceName: 'Living Room TV', itemType: 'Episode' });
  assert.equal(await card.run({ percent: 50 }, card.triggered[0][2]), true);
});

test('items without a known length never trigger "reached N %"', () => {
  const live = { ...episodeSession, NowPlayingItem: { ...episodeSession.NowPlayingItem, RunTimeTicks: null } };
  assert.equal(state.progressPercent(live), null);
  assert.equal(state.crossedPercent({ itemId: 'a', progress: null }, { itemId: 'a', progress: 50 }), null);
});

// --- Players that don't support everything ---

test('pause falls back to the play/pause toggle when the player ignores Pause', async () => {
  let paused = false;
  const { homey, calls } = await startApp({
    'GET /Sessions': () => ({ status: 200, body: [{ ...episodeSession, PlayState: { ...episodeSession.PlayState, IsPaused: paused } }] }),
    'POST /Sessions/s1/Playing/Pause': { status: 204 },
    'POST /Sessions/s1/Playing/PlayPause': () => { paused = !paused; return { status: 204 }; },
  });
  const { device } = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'TV' });
  device.delay = async () => {};
  await device.listeners.speaker_playing(false);
  assert.equal(paused, true);
  assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => c.path), ['/Sessions/s1/Playing/Pause', '/Sessions/s1/Playing/PlayPause']);
});

test('pause reports an error when the player ignores every command', async () => {
  const { homey } = await startApp({
    'GET /Sessions': { status: 200, body: [episodeSession] },
    'POST /Sessions/s1/Playing/Pause': { status: 204 },
    'POST /Sessions/s1/Playing/PlayPause': { status: 204 },
  });
  const { device } = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'Shield' });
  device.delay = async () => {};
  await assert.rejects(device.listeners.speaker_playing(false), /Shield didn't pause/);
});

test('commands explain a lost connection when Jellyfin reports no media control', async () => {
  const { homey, calls } = await startApp({ 'GET /Sessions': { status: 200, body: [{ ...episodeSession, SupportsMediaControl: false }] } });
  const { device } = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'Shield' });
  await assert.rejects(device.listeners.speaker_playing(false), /can't reach the Jellyfin app on Shield.*Restarting/);
  await assert.rejects(device.listeners.speaker_next(true), /can't reach/);
  await assert.rejects(device.listeners.volume_set(0.5), /can't reach/);
  await assert.rejects(homey.cards.player_show_message.run({ device, text: 'Hi', seconds: 3 }), /can't reach/);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0);
});

test('volume and mute are hidden when the player does not support them, and come back when it does', async () => {
  let commands = ['DisplayMessage', 'SendString', 'DisplayContent'];
  const { homey } = await startApp({
    'GET /Sessions': () => ({ status: 200, body: [{ ...episodeSession, Client: 'Android TV', ApplicationVersion: '0.19.4', SupportedCommands: commands }] }),
  });
  const { device } = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'Shield' });
  await flush(homey);
  assert.equal(device.hasCapability('volume_set'), false);
  assert.equal(device.hasCapability('volume_mute'), false);
  assert.equal(device.getSetting('client'), 'Android TV 0.19.4');
  assert.equal(device.getSetting('controls'), 'play/pause, next, previous');

  commands = ['SetVolume', 'Mute', 'Unmute'];
  await homey.app.deviceHub.poll();
  assert.equal(device.hasCapability('volume_set'), true);
  assert.equal(device.hasCapability('volume_mute'), true);
  assert.equal(typeof device.listeners.volume_set, 'function');
  assert.equal(device.getSetting('controls'), 'play/pause, next, previous, volume, mute');
});

test('players that send no command list keep volume and mute', async () => {
  const { homey } = await startApp({ 'GET /Sessions': { status: 200, body: [episodeSession] } });
  const { device } = await addDevice(homey, PlayerDriver, PlayerDevice, { data: { id: 'tv-1' }, name: 'TV' });
  await flush(homey);
  assert.equal(device.hasCapability('volume_set'), true);
});
