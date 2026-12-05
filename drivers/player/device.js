'use strict';

const Homey = require('homey');
const { playerState, findPlayerSession, crossedPercent } = require('../../lib/device-state');
const { setValue, hasSettings, SETUP_MESSAGE } = require('../../lib/device-utils');

// A player only counts as disconnected after this many failed polls in a row,
// so one slow answer from Jellyfin doesn't fire "disconnected" and "connected" triggers.
const ERRORS_BEFORE_DISCONNECTED = 2;

class PlayerDevice extends Homey.Device {

  async onInit() {
    this.state = null;
    this.posterId = null;
    this.errorCount = 0;

    this.registerCapabilityListener('speaker_playing', async value => this.setPlaying(value));
    this.registerCapabilityListener('speaker_next', async () => this.playstate('NextTrack'));
    this.registerCapabilityListener('speaker_prev', async () => this.playstate('PreviousTrack'));
    this.registerOptionalListeners();

    try {
      this.albumArt = await this.homey.images.createImage();
      this.albumArt.setStream(async stream => this.homey.app.pipePoster(this.posterId, stream));
      await this.setAlbumArtImage(this.albumArt);
    } catch (error) {
      this.error('Could not set up album art:', error.message);
    }

    this.unsubscribe = this.homey.app.getDeviceHub().subscribe({
      onSessions: sessions => this.onSessions(sessions),
      onError: error => this.onPollError(error),
    });
  }

  async onUninit() {
    this.cleanup();
  }

  async onDeleted() {
    this.cleanup();
  }

  cleanup() {
    if (this.unsubscribe) this.unsubscribe();
    this.unsubscribe = null;
    if (this.albumArt) this.albumArt.unregister().catch(() => {});
    this.albumArt = null;
  }

  /**
   * Volume and mute are removed from players whose Jellyfin app doesn't support them,
   * so they're only listened to while the device has them.
   */
  registerOptionalListeners() {
    this.optionalListeners = this.optionalListeners || new Set();
    const listeners = {
      volume_set: async (value) => {
        const volume = Math.max(0, Math.min(100, Math.round(Number(value) * 100)));
        await this.generalCommand('SetVolume', { Volume: String(volume) });
      },
      volume_mute: async value => this.generalCommand(value ? 'Mute' : 'Unmute'),
    };
    for (const [capability, fn] of Object.entries(listeners)) {
      if (this.hasCapability(capability) && !this.optionalListeners.has(capability)) {
        this.registerCapabilityListener(capability, fn);
        this.optionalListeners.add(capability);
      }
    }
  }

  /**
   * Shows or hides volume and mute to match what the player's Jellyfin app supports,
   * and shows the app and what it accepts in the device settings.
   */
  async syncControls(controls) {
    if (!controls) return;
    if (controls.known) {
      const wanted = { volume_set: controls.volume, volume_mute: controls.mute };
      for (const [capability, supported] of Object.entries(wanted)) {
        try {
          if (supported && !this.hasCapability(capability)) await this.addCapability(capability);
          if (!supported && this.hasCapability(capability)) {
            await this.removeCapability(capability);
            if (this.optionalListeners) this.optionalListeners.delete(capability);
          }
        } catch (error) {
          this.error(`Could not update ${capability}:`, error.message);
        }
      }
      this.registerOptionalListeners();
    }

    const parts = [controls.mediaControl ? 'play/pause, next, previous' : 'nothing right now (Jellyfin has no live connection to the app; restart the app on the player)'];
    if (controls.mediaControl && controls.volume) parts.push('volume');
    if (controls.mediaControl && controls.mute) parts.push('mute');
    const settings = { client: controls.client || 'Unknown', controls: parts.join(', ') };
    if (this.getSetting('client') !== settings.client || this.getSetting('controls') !== settings.controls) {
      await this.setSettings(settings).catch(error => this.error('Could not update settings:', error.message));
    }
  }

  get target() {
    return { id: this.getData().id, name: this.getStoreValue('deviceName') || null };
  }

  async onSessions(sessions) {
    this.errorCount = 0;
    if (!this.getAvailable()) await this.setAvailable().catch(() => {});
    await this.applyState(playerState(sessions, this.target));
  }

  async onPollError(error) {
    if (!hasSettings(this.homey.app)) {
      await this.setUnavailable(SETUP_MESSAGE).catch(() => {});
      return;
    }
    this.errorCount += 1;
    this.log('Could not read Jellyfin sessions:', error.message);
    if (this.errorCount >= ERRORS_BEFORE_DISCONNECTED) await this.applyState(playerState([], this.target));
  }

  async applyState(state) {
    const previous = this.state;
    this.state = state;

    await setValue(this, 'jellyfin_connected', state.connected);
    await setValue(this, 'jellyfin_user', state.userName);
    await setValue(this, 'speaker_playing', state.playing);
    await setValue(this, 'speaker_track', state.track);
    await setValue(this, 'speaker_artist', state.artist);
    await setValue(this, 'speaker_album', state.album);
    await setValue(this, 'speaker_duration', state.duration);
    await setValue(this, 'speaker_position', state.position);
    await this.syncControls(state.controls);
    if (state.volume !== null) await setValue(this, 'volume_set', state.volume);
    if (state.muted !== null) await setValue(this, 'volume_mute', state.muted);

    if (state.posterId !== this.posterId) {
      this.posterId = state.posterId;
      if (this.albumArt) await this.albumArt.update().catch(error => this.error('Could not update album art:', error.message));
    }

    // No triggers for the first state after start-up: we don't know what changed while the app was off.
    if (!previous) return;
    const driver = this.driver;
    const tokens = s => ({ mediaTitle: s.title, userName: s.userName, itemType: s.itemType });
    const fire = (card, t) => card && card.trigger(this, t).catch(error => this.error('Trigger failed:', error.message));

    if (state.connected && !previous.connected) fire(driver.connectedTrigger, {});
    if (state.itemId && state.itemId !== previous.itemId) fire(driver.mediaStartedTrigger, tokens(state));
    if (!state.hasItem && previous.hasItem) fire(driver.mediaStoppedTrigger, tokens(previous));
    const crossed = crossedPercent(previous, state);
    if (crossed && driver.reachedPercentTrigger) {
      driver.reachedPercentTrigger.trigger(this, tokens(state), crossed)
        .catch(error => this.error('Trigger failed:', error.message));
    }
    if (!state.connected && previous.connected) fire(driver.disconnectedTrigger, {});
  }

  // --- Commands ---

  async requireSession() {
    const app = this.homey.app;
    app.requireSettings();
    const session = findPlayerSession(await app.getSessions(), this.target);
    if (!session) throw new Error(`${this.getName()} isn't connected to Jellyfin right now.`);
    return session;
  }

  /**
   * Jellyfin can only pass commands on while it has a live connection (websocket) to the
   * player's app, and reports SupportsMediaControl=false when it doesn't. Some apps, like
   * Jellyfin for Android TV, can lose that connection while they keep playing.
   */
  async requireControllableSession() {
    const session = await this.requireSession();
    if (session.SupportsMediaControl === false) {
      throw new Error(`Jellyfin can't reach the Jellyfin app on ${this.getName()} for remote control right now. `
        + 'Restarting the Jellyfin app on the player usually fixes this.');
    }
    return session;
  }

  refreshSoon() {
    this.homey.app.getDeviceHub().refreshSoon();
  }

  delay(ms) {
    return new Promise(resolve => this.homey.setTimeout(resolve, ms));
  }

  async isPlayingNow() {
    const session = findPlayerSession(await this.homey.app.getSessions(), this.target);
    if (!session || !session.NowPlayingItem) return null;
    return !(session.PlayState && session.PlayState.IsPaused);
  }

  async waitForPlaying(wanted, checks = 3) {
    for (let i = 0; i < checks; i++) {
      await this.delay(1000);
      if (await this.isPlayingNow() === wanted) return true;
    }
    return false;
  }

  /**
   * Pauses or resumes, and checks that the player really did it. Some Jellyfin apps only react
   * to the play/pause toggle, so that is tried once when the plain command had no effect.
   */
  async setPlaying(play) {
    const session = await this.requireControllableSession();
    if (!session.NowPlayingItem) throw new Error(`Nothing is playing on ${this.getName()}.`);
    const app = this.homey.app;
    try {
      if (!(session.PlayState && session.PlayState.IsPaused) === play) return;
      await app.sendPlaystateCommand(session.Id, play ? 'Unpause' : 'Pause');
      if (await this.waitForPlaying(play)) return;
      // Check once more right before toggling, so a slow player isn't toggled back.
      const now = await this.isPlayingNow();
      if (now === null || now === play) return;
      this.log(`${play ? 'Unpause' : 'Pause'} had no effect, trying PlayPause`);
      await app.sendPlaystateCommand(session.Id, 'PlayPause');
      if (await this.waitForPlaying(play)) return;
      throw new Error(`${this.getName()} didn't ${play ? 'resume' : 'pause'}. Its Jellyfin app may not support being controlled from Homey.`);
    } finally {
      this.refreshSoon();
    }
  }

  async playstate(command) {
    const session = await this.requireControllableSession();
    await this.homey.app.sendPlaystateCommand(session.Id, command);
    this.refreshSoon();
  }

  async generalCommand(name, args) {
    const session = await this.requireControllableSession();
    await this.homey.app.sendGeneralCommand(session.Id, name, args);
    this.refreshSoon();
  }

  async playItem(item, mode) {
    if (!item || !item.id) throw new Error('Choose something to play in the card.');
    const playCommand = ['PlayNow', 'PlayShuffle', 'PlayInstantMix'].includes(mode) ? mode : 'PlayNow';
    const session = await this.requireControllableSession();
    const params = new URLSearchParams({ playCommand, itemIds: item.id });
    await this.homey.app.jellyfin(`/Sessions/${encodeURIComponent(session.Id)}/Playing?${params}`, { method: 'POST' });
    this.refreshSoon();
  }

  async showMessage(text, seconds, title) {
    if (!String(text || '').trim()) throw new Error('The message is empty.');
    const session = await this.requireControllableSession();
    await this.homey.app.displayMessage(session.Id, { text, title, seconds });
  }

}

module.exports = PlayerDevice;
