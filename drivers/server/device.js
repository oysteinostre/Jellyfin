'use strict';

const Homey = require('homey');
const { serverStreams } = require('../../lib/device-state');
const { setValue, hasSettings, SETUP_MESSAGE } = require('../../lib/device-utils');

const ERRORS_BEFORE_OFFLINE = 2;
const INFO_POLL_MS = 60 * 1000;

/**
 * The Jellyfin server itself: online status, stream counts, pending restart and version.
 * Stream counts come from the shared sessions poll; version and restart status are read once a minute.
 */
class ServerDevice extends Homey.Device {

  async onInit() {
    this.online = null;
    this.streams = null;
    this.errorCount = 0;
    this.unsubscribe = this.homey.app.getDeviceHub().subscribe({
      onSessions: sessions => this.onSessions(sessions),
      onError: error => this.onPollError(error),
    });
    this.infoInterval = this.homey.setInterval(() => this.readInfo(), INFO_POLL_MS);
    this.readInfo();
  }

  async onUninit() {
    if (this.unsubscribe) this.unsubscribe();
    this.unsubscribe = null;
    if (this.infoInterval) this.homey.clearInterval(this.infoInterval);
    this.infoInterval = null;
  }

  async onDeleted() {
    await this.onUninit();
  }

  async readInfo() {
    if (!hasSettings(this.homey.app)) return;
    try {
      const info = await (await this.homey.app.jellyfin('/System/Info')).json();
      await setValue(this, 'jellyfin_restart_pending', !!info.HasPendingRestart);
      if (info.Version) await setValue(this, 'jellyfin_version', String(info.Version));
    } catch (error) {
      this.log('Could not read server info:', error.message);
    }
  }

  async onSessions(sessions) {
    this.errorCount = 0;
    if (!this.getAvailable()) await this.setAvailable().catch(() => {});
    await this.setOnline(true);

    const { streams, transcodes } = serverStreams(sessions);
    await setValue(this, 'jellyfin_streams', streams);
    await setValue(this, 'jellyfin_transcodes', transcodes);
    const previous = this.streams;
    this.streams = { streams, transcodes };
    if (previous && (previous.streams !== streams || previous.transcodes !== transcodes)) {
      this.driver.streamsChangedTrigger.trigger(this, { streams, transcodes })
        .catch(error => this.error('Trigger failed:', error.message));
    }
  }

  async onPollError(error) {
    if (!hasSettings(this.homey.app)) {
      await this.setUnavailable(SETUP_MESSAGE).catch(() => {});
      return;
    }
    this.errorCount += 1;
    this.log('Could not reach Jellyfin:', error.message);
    if (this.errorCount >= ERRORS_BEFORE_OFFLINE) {
      await this.setOnline(false);
      await setValue(this, 'jellyfin_streams', 0);
      await setValue(this, 'jellyfin_transcodes', 0);
      this.streams = null;
    }
  }

  async setOnline(online) {
    const previous = this.online;
    this.online = online;
    await setValue(this, 'jellyfin_online', online);
    if (previous === null || previous === online) return;
    const card = online ? this.driver.cameOnlineTrigger : this.driver.wentOfflineTrigger;
    card.trigger(this, {}).catch(error => this.error('Trigger failed:', error.message));
    if (online) this.readInfo();
  }

}

module.exports = ServerDevice;
