'use strict';

const Homey = require('homey');
const { userState, crossedPercent } = require('../../lib/device-state');
const { setValue, hasSettings, SETUP_MESSAGE } = require('../../lib/device-utils');

const ERRORS_BEFORE_RESET = 2;

/**
 * Shows whether a Jellyfin user is watching something. Read-only: it never changes anything in Jellyfin.
 */
class UserDevice extends Homey.Device {

  async onInit() {
    this.state = null;
    this.errorCount = 0;
    this.unsubscribe = this.homey.app.getDeviceHub().subscribe({
      onSessions: sessions => this.onSessions(sessions),
      onError: error => this.onPollError(error),
    });
  }

  async onUninit() {
    if (this.unsubscribe) this.unsubscribe();
    this.unsubscribe = null;
  }

  async onDeleted() {
    await this.onUninit();
  }

  get target() {
    return { id: this.getData().id, name: this.getStoreValue('userName') || null };
  }

  async onSessions(sessions) {
    this.errorCount = 0;
    if (!this.getAvailable()) await this.setAvailable().catch(() => {});
    await this.applyState(userState(sessions, this.target));
  }

  async onPollError(error) {
    if (!hasSettings(this.homey.app)) {
      await this.setUnavailable(SETUP_MESSAGE).catch(() => {});
      return;
    }
    this.errorCount += 1;
    this.log('Could not read Jellyfin sessions:', error.message);
    if (this.errorCount >= ERRORS_BEFORE_RESET) await this.applyState(userState([], this.target));
  }

  async applyState(state) {
    const previous = this.state;
    this.state = state;

    await setValue(this, 'jellyfin_watching', state.watching);
    await setValue(this, 'jellyfin_watching_title', state.title);
    await setValue(this, 'jellyfin_watching_on', state.player);

    if (!previous) return;
    const fire = (card, tokens) => card && card.trigger(this, tokens)
      .catch(error => this.error('Trigger failed:', error.message));
    if (state.watching && !previous.watching) {
      fire(this.driver.startedWatchingTrigger, {
        mediaTitle: state.title, deviceName: state.player, itemType: state.itemType,
      });
    }
    if (!state.watching && previous.watching) fire(this.driver.stoppedWatchingTrigger, {});
    const crossed = crossedPercent(previous, state);
    if (crossed && this.driver.reachedPercentTrigger) {
      this.driver.reachedPercentTrigger.trigger(this, {
        mediaTitle: state.title, deviceName: state.player, itemType: state.itemType,
      }, crossed).catch(error => this.error('Trigger failed:', error.message));
    }
  }

}

module.exports = UserDevice;
