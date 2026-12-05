'use strict';

const Homey = require('homey');
const { requireSettingsForPairing, pairingError } = require('../../lib/device-utils');

class UserDriver extends Homey.Driver {

  async onInit() {
    this.reachedPercentTrigger = this.homey.flow.getDeviceTriggerCard('user_reached_percent')
      .registerRunListener(async (args, state) => {
        const percent = Number(args.percent);
        return percent > state.from && percent <= state.to;
      });
    this.startedWatchingTrigger = this.homey.flow.getDeviceTriggerCard('user_started_watching');
    this.stoppedWatchingTrigger = this.homey.flow.getDeviceTriggerCard('user_stopped_watching');
    this.homey.flow.getConditionCard('user_is_watching')
      .registerRunListener(async ({ device }) => device.getCapabilityValue('jellyfin_watching') === true);
  }

  async onPairListDevices() {
    const app = this.homey.app;
    requireSettingsForPairing(app);
    let users;
    try {
      users = await app.getUserChoices('');
    } catch (error) {
      throw pairingError(error);
    }
    return users.map(user => ({
      name: user.name,
      data: { id: user.id },
      store: { userName: user.name },
    }));
  }

}

module.exports = UserDriver;
