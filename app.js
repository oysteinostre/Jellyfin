'use strict';

const Homey = require('homey');

class MediaFlowTriggerApp extends Homey.App {

  // --- Flow Card Instances ---
  mediaPlayedTrigger = null;
  mediaAddedTrigger = null;
  mediaStoppedTrigger = null;
  mediaPausedTrigger = null;
  mediaResumedTrigger = null;
  mediaRemovedTrigger = null;
  pluginInstalledOrUpdatedTrigger = null;

  // --- App State ---
  jellyfinWebhookUrl = null;

  /**
   * onInit is called when the app is initialized.
   */
  async onInit() {
    this.log('Initializing Jellyfin app (App Web API Mode)...');

    // --- Get Flow Trigger Card Instances ---
    try {
      this.log('Initializing flow trigger cards...');
      
      this.mediaPlayedTrigger = this.homey.flow.getTriggerCard('media_played');
      this.log('media_played trigger initialized');
      
      this.mediaAddedTrigger = this.homey.flow.getTriggerCard('media_added');
      this.log('media_added trigger initialized');
      
      this.mediaStoppedTrigger = this.homey.flow.getTriggerCard('media_stopped');
      this.log('media_stopped trigger initialized');
      
      this.mediaRemovedTrigger = this.homey.flow.getTriggerCard('media_removed');
      this.log('media_removed trigger initialized');

      this.pluginInstalledOrUpdatedTrigger = this.homey.flow.getTriggerCard('plugin_installed_or_updated');
      this.log('plugin_installed_or_updated trigger initialized');

      // Verify all triggers are properly initialized
      if (!this.mediaAddedTrigger) {
        throw new Error('media_added trigger failed to initialize');
      }
      if (!this.pluginInstalledOrUpdatedTrigger) {
        throw new Error('plugin_installed_or_updated trigger failed to initialize');
      }
      
      this.log('All flow trigger cards retrieved successfully.');
    } catch (error) {
      this.error("Error getting one or more flow trigger cards:", error);
      // Re-throw the error to prevent the app from starting with missing triggers
      throw error;
    }

    // --- Register Flow Action Handlers ---
    this.registerPauseAction();
    this.registerResumeAction();
    this.registerRefreshLibraryAction();
    this.registerRebootServerAction();

    // --- Register Webhook Handler ---
    this.homey.api.post('/jellyfin', async (req, res) => {
      const payload = req.body;
      this.log(`Received webhook payload: ${JSON.stringify(payload)}`);

      if (payload.NotificationType === 'PluginInstalled' || payload.NotificationType === 'PluginUpdated') {
        const tokens = {
          PluginName: payload.PluginName,
          PluginVersion: payload.PluginVersion,
          PluginChangelog: payload.PluginChangelog,
          NotificationType: payload.NotificationType,
        };
        await this.pluginInstalledOrUpdatedTrigger.trigger(tokens);
        this.log('PluginInstalledOrUpdatedTrigger triggered');
        return res.send('Webhook processed successfully');
      }
      // Add handling for other notification types if necessary or return an appropriate response
      return res.send('Notification type not handled');
    });
    this.log('Webhook handler registered for /jellyfin endpoint.');

    // --- Generate Webhook URL ---
    try {
      const cloudId = await this.homey.cloud.getHomeyId();
      if (!cloudId) throw new Error('Could not retrieve Homey Cloud ID.');
      const appId = this.id || 'com.jellyfin.server';
      this.jellyfinWebhookUrl = `https://${cloudId}.connect.athom.com/api/app/${appId}/jellyfin`;
      this.log(`App Webhook URL for Jellyfin configuration: ${this.jellyfinWebhookUrl}`);
    } catch (error) {
      this.error("Fatal Error: Could not generate webhook URL.", error);
      this.jellyfinWebhookUrl = null;
    }

    this.log('Jellyfin app initialized.');
  }

  // --- Action Handlers ---
  registerPauseAction() {
    const pauseActionCard = this.homey.flow.getActionCard('pause_playback');
    pauseActionCard.registerRunListener(async (args) => { 
      this.log(`Pause playback action triggered for user: ${args.userName}, device: ${args.deviceName}`); 

      const serverAddress = this.getServerAddress();
      const apiKey = this.getApiKey();

      if (!serverAddress || !apiKey) {
        this.error('Jellyfin server address or API key not set.');
        throw new Error('Jellyfin settings missing.');
      }
      if (!args.userName || !args.deviceName) { 
        this.error('User Name or Device Name argument missing in flow card.');
        throw new Error('User Name or Device Name required.');
      }

      const fetch = (await import('node-fetch')).default;
      const url = `${serverAddress}/Sessions?api_key=${apiKey}`;

      try {
        const sessionsRes = await fetch(url, { headers: { Accept: 'application/json' } });
        if (!sessionsRes.ok) {
           throw new Error(`Failed to fetch sessions: ${sessionsRes.statusText}`);
        }
        const sessions = await sessionsRes.json();

        const targetSession = sessions.find(session =>
          session.UserName === args.userName &&
          session.DeviceName === args.deviceName &&
          session.NowPlayingItem
        );

        if (targetSession) {
          this.log(`Found matching session: ${targetSession.Id}. Pausing...`);
          await fetch(`${serverAddress}/Sessions/${targetSession.Id}/Playing/Pause?api_key=${apiKey}`, { method: 'POST' });
          this.log('Pause command sent successfully.');
          return true;
        } else {
          this.log(`No active playing session found for user '${args.userName}' on device '${args.deviceName}'.`);
          throw new Error(`No active session found for ${args.userName} on ${args.deviceName}`); 
        }

      } catch (error) {
        this.error('Error during pause action:', error);
        throw error; 
      }
    });
  }

  registerRebootServerAction() {
    const rebootActionCard = this.homey.flow.getActionCard('reboot_server');
    rebootActionCard.registerRunListener(async () => {
      this.log('Reboot server action triggered.');

      const serverAddress = this.getServerAddress();
      const apiKey = this.getApiKey();

      if (!serverAddress || !apiKey) {
        this.error('Jellyfin server address or API key not set.');
        throw new Error('Jellyfin settings missing.');
      }

      const fetch = (await import('node-fetch')).default;
      const url = `${serverAddress}/System/Restart?api_key=${apiKey}`;

      try {
        const response = await fetch(url, { method: 'POST' });

        if (!response.ok) {
          throw new Error(`Failed to trigger server reboot: ${response.statusText} (Status: ${response.status})`);
        }

        this.log('Server reboot triggered successfully.');
        return true;

      } catch (error) {
        this.error('Error during server reboot action:', error);
        throw error;
      }
    });
  }

  registerResumeAction() {
    const resumeActionCard = this.homey.flow.getActionCard('resume_playback');
    resumeActionCard.registerRunListener(async () => {
      this.log('Resume playback action triggered.');

      const serverAddress = this.getServerAddress();
      const apiKey = this.getApiKey();

      if (!serverAddress || !apiKey) {
        this.error('Jellyfin server address or API key not set.');
        throw new Error('Jellyfin settings missing.');
      }

      const fetch = (await import('node-fetch')).default;
      const url = `${serverAddress}/Sessions?api_key=${apiKey}`;

      try {
        const sessionsRes = await fetch(url, { headers: { Accept: 'application/json' } });
        const sessions = await sessionsRes.json();

        await Promise.all(sessions.map(async session => {
          if (session.NowPlayingItem) {
            await fetch(`${serverAddress}/Sessions/${session.Id}/Playing/Unpause?api_key=${apiKey}`, { method: 'POST' });
          }
        }));

        this.log('Resume action executed successfully.');
        return true;

      } catch (error) {
        this.error('Error during resume action:', error);
        throw error;
      }
    });
  }

  registerRefreshLibraryAction() {
    const refreshActionCard = this.homey.flow.getActionCard('refresh_library');
    refreshActionCard.registerRunListener(async () => {
      this.log('Refresh Library action triggered.');
  
      const serverAddress = this.getServerAddress();
      const apiKey = this.getApiKey();
  
      if (!serverAddress || !apiKey) {
        this.error('Jellyfin server address or API key not set.');
        throw new Error('Jellyfin settings missing.');
      }
  
      const fetch = (await import('node-fetch')).default;
      const url = `${serverAddress}/Library/Refresh?api_key=${apiKey}`;
  
      try {
        const response = await fetch(url, { method: 'POST' }); 
  
        if (!response.ok) {
          throw new Error(`Failed to trigger library refresh: ${response.statusText} (Status: ${response.status})`);
        }
  
        this.log('Library refresh triggered successfully.');
        return true;
  
      } catch (error) {
        this.error('Error during library refresh action:', error);
        throw error;
      }
    });
  }

  registerRebootServerAction() {
    const rebootActionCard = this.homey.flow.getActionCard('reboot_server');
    rebootActionCard.registerRunListener(async () => {
      this.log('Reboot server action triggered.');

      const serverAddress = this.getServerAddress();
      const apiKey = this.getApiKey();

      if (!serverAddress || !apiKey) {
        this.error('Jellyfin server address or API key not set.');
        throw new Error('Jellyfin settings missing.');
      }

      const fetch = (await import('node-fetch')).default;
      const url = `${serverAddress}/System/Restart?api_key=${apiKey}`;

      try {
        const response = await fetch(url, { method: 'POST' });

        if (!response.ok) {
          throw new Error(`Failed to reboot server: ${response.statusText} (Status: ${response.status})`);
        }

        this.log('Server reboot command sent successfully.');
        return true;

      } catch (error) {
        this.error('Error during server reboot action:', error);
        throw error;
      }
    });
  }

  // --- Webhook URL Getter ---
  async getAppWebhookUrl() {
    this.log('[getAppWebhookUrl] Method called.');
    if (!this.jellyfinWebhookUrl) {
      const cloudId = await this.homey.cloud.getHomeyId();
      if (!cloudId) {
        this.error('[getAppWebhookUrl] Failed to get cloudId.');
        throw new Error('Could not retrieve Homey Cloud ID.');
      }
      const appId = this.id || 'com.jellyfin.server';
      this.jellyfinWebhookUrl = `https://${cloudId}.connect.athom.com/api/app/${appId}/jellyfin`;
      this.log(`[getAppWebhookUrl] Generated URL: ${this.jellyfinWebhookUrl}`);
    }

    return this.jellyfinWebhookUrl;
  }

  getServerAddress() {
    return this.homey.settings.get('serverAddress') || null;
  }

  getApiKey() {
    return this.homey.settings.get('apiKey') || null;
  }

}

module.exports = MediaFlowTriggerApp;
