'use strict';

const Homey = require('homey');
const { requireSettingsForPairing, pairingError } = require('../../lib/device-utils');

class ServerDriver extends Homey.Driver {

  async onInit() {
    this.wentOfflineTrigger = this.homey.flow.getDeviceTriggerCard('server_went_offline');
    this.cameOnlineTrigger = this.homey.flow.getDeviceTriggerCard('server_came_online');
    this.streamsChangedTrigger = this.homey.flow.getDeviceTriggerCard('server_streams_changed');

    this.homey.flow.getConditionCard('server_is_online')
      .registerRunListener(async ({ device }) => device.getCapabilityValue('jellyfin_online') === true);

    const app = this.homey.app;
    this.homey.flow.getActionCard('server_restart')
      .registerRunListener(async () => {
        await app.jellyfin('/System/Restart', { method: 'POST' });
        return true;
      });
    this.homey.flow.getActionCard('server_refresh_library')
      .registerRunListener(async () => {
        await app.jellyfin('/Library/Refresh', { method: 'POST' });
        return true;
      });

    const taskCard = this.homey.flow.getActionCard('server_run_task');
    taskCard.registerArgumentAutocompleteListener('task', async (query) => {
      try {
        const tasks = await (await app.getJellyfinApiClient()).getScheduledTasks();
        return app.filterChoices((tasks || []).map(task => ({
          name: task.Name, description: task.Category || '', id: task.Id,
        })), query);
      } catch (error) {
        this.error('Autocomplete for task failed:', error.message);
        return [];
      }
    });
    taskCard.registerRunListener(async ({ task }) => {
      if (!task || !task.id) throw new Error('Choose a task in the card.');
      await (await app.getJellyfinApiClient()).startScheduledTask(task.id);
      return true;
    });
  }

  async onPairListDevices() {
    const app = this.homey.app;
    requireSettingsForPairing(app);
    let info;
    try {
      info = await (await app.jellyfin('/System/Info')).json();
    } catch (error) {
      throw pairingError(error);
    }
    return [{
      name: info.ServerName || 'Jellyfin',
      data: { id: info.Id || 'jellyfin-server' },
    }];
  }

}

module.exports = ServerDriver;
