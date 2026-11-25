'use strict';

/**
 * One shared reader of Jellyfin's /Sessions for all Homey devices.
 *
 * The hub does nothing until the first device subscribes, and stops polling again
 * when the last device is removed. So apps without any devices never make extra
 * requests to Jellyfin.
 */
class DeviceHub {

  static POLL_MS = 10 * 1000;
  static REFRESH_DELAY_MS = 1000;

  constructor(app, { pollMs = DeviceHub.POLL_MS } = {}) {
    this.app = app;
    this.homey = app.homey;
    this.pollMs = pollMs;
    this.listeners = new Set();
    this.interval = null;
    this.refreshTimer = null;
    this.polling = null;
    this.lastSessions = null;
    this.settingsListener = null;
  }

  get active() {
    return this.listeners.size > 0;
  }

  /**
   * listener: { onSessions(sessions), onError(error) }. Returns a function that unsubscribes.
   */
  subscribe(listener) {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.start();
    else if (this.lastSessions) this.deliver(listener, this.lastSessions);
    this.refreshSoon();
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (!this.listeners.size) this.stop();
    };
  }

  start() {
    this.interval = this.homey.setInterval(() => this.poll(), this.pollMs);
    if (this.homey.settings && typeof this.homey.settings.on === 'function') {
      this.settingsListener = (key) => {
        if (key === 'serverAddress' || key === 'apiKey') this.refreshSoon();
      };
      this.homey.settings.on('set', this.settingsListener);
      this.homey.settings.on('unset', this.settingsListener);
    }
  }

  stop() {
    if (this.interval) this.homey.clearInterval(this.interval);
    if (this.refreshTimer) this.homey.clearTimeout(this.refreshTimer);
    this.interval = null;
    this.refreshTimer = null;
    this.lastSessions = null;
    if (this.settingsListener && typeof this.homey.settings.removeListener === 'function') {
      this.homey.settings.removeListener('set', this.settingsListener);
      this.homey.settings.removeListener('unset', this.settingsListener);
    }
    this.settingsListener = null;
  }

  /**
   * Polls again shortly. Several calls close together lead to a single request.
   * Never throws, so it is safe to call from the webhook handler.
   */
  refreshSoon(delay = DeviceHub.REFRESH_DELAY_MS) {
    try {
      if (!this.active || this.refreshTimer) return;
      this.refreshTimer = this.homey.setTimeout(() => {
        this.refreshTimer = null;
        this.poll();
      }, delay);
    } catch (error) {
      this.app.error('[DeviceHub] Could not schedule a refresh:', error.message);
    }
  }

  async poll() {
    if (!this.active) return null;
    if (this.polling) return this.polling;
    this.polling = (async () => {
      try {
        const sessions = await this.app.getSessions();
        this.lastSessions = Array.isArray(sessions) ? sessions : [];
        await Promise.all([...this.listeners].map(listener => this.deliver(listener, this.lastSessions)));
      } catch (error) {
        this.lastSessions = null;
        for (const listener of [...this.listeners]) {
          try {
            if (listener.onError) await listener.onError(error);
          } catch (err) {
            this.app.error('[DeviceHub] Device failed to handle an error:', err.message);
          }
        }
      } finally {
        this.polling = null;
      }
      return this.lastSessions;
    })();
    return this.polling;
  }

  deliver(listener, sessions) {
    return Promise.resolve()
      .then(() => listener.onSessions(sessions))
      .catch(error => this.app.error('[DeviceHub] Device failed to update:', error.message));
  }

}

module.exports = DeviceHub;
