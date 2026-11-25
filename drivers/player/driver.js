'use strict';

const Homey = require('homey');
const { requireSettingsForPairing, pairingError } = require('../../lib/device-utils');

class PlayerDriver extends Homey.Driver {

  async onInit() {
    this.reachedPercentTrigger = this.homey.flow.getDeviceTriggerCard('player_reached_percent')
      .registerRunListener(async (args, state) => {
        const percent = Number(args.percent);
        return percent > state.from && percent <= state.to;
      });
    this.mediaStartedTrigger = this.homey.flow.getDeviceTriggerCard('player_media_started');
    this.mediaStoppedTrigger = this.homey.flow.getDeviceTriggerCard('player_media_stopped');
    this.connectedTrigger = this.homey.flow.getDeviceTriggerCard('player_connected');
    this.disconnectedTrigger = this.homey.flow.getDeviceTriggerCard('player_disconnected');

    this.homey.flow.getConditionCard('player_is_connected')
      .registerRunListener(async ({ device }) => device.getCapabilityValue('jellyfin_connected') === true);

    const playCard = this.homey.flow.getActionCard('player_play_item');
    playCard.registerArgumentAutocompleteListener('item', async (query) => {
      try {
        return await this.homey.app.getItemChoices(query);
      } catch (error) {
        this.error('Autocomplete for item failed:', error.message);
        return [];
      }
    });
    playCard.registerRunListener(async ({ device, item, mode }) => device.playItem(item, mode));

    this.homey.flow.getActionCard('player_show_message')
      .registerRunListener(async ({
        device, text, seconds, title,
      }) => device.showMessage(text, seconds, title));
  }

  /**
   * Lists the players Jellyfin knows about: the ones connected now first, then remembered ones.
   */
  async onPairListDevices() {
    const app = this.homey.app;
    requireSettingsForPairing(app);
    try {
      await app.getSessions();
    } catch (error) {
      throw pairingError(error);
    }
    const choices = await app.getDeviceChoices('');
    return choices.map(choice => ({
      name: choice.name,
      data: { id: choice.id },
      store: { deviceName: choice.name },
    }));
  }

}

module.exports = PlayerDriver;
