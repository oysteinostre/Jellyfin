'use strict';

const crypto = require('crypto');
const Homey = require('homey');
const { jellyfinRequest, JellyfinApiClient } = require('./lib/jellyfin');

class MediaFlowTriggerApp extends Homey.App {

  // --- Flow Card Instances ---
  mediaPlayedTrigger = null;
  mediaAddedTrigger = null;
  mediaStoppedTrigger = null;
  mediaRemovedTrigger = null;
  pluginUpdatedOrInstalledTrigger = null;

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

      this.pluginUpdatedOrInstalledTrigger = this.homey.flow.getTriggerCard('plugin_updated_or_installed');
      this.log('plugin_updated_or_installed trigger initialized');

      // Verify all triggers are properly initialized
      if (!this.mediaAddedTrigger) {
        throw new Error('media_added trigger failed to initialize');
      }
      
      this.log('All flow trigger cards retrieved successfully.');
    } catch (error) {
      this.error("Error getting one or more flow trigger cards:", error);
      // Re-throw the error to prevent the app from starting with missing triggers
      throw error;
    }

    // --- Register autocomplete for start_jellyfin_server_task ---
    const startJellyfinTaskActionCard = this.homey.flow.getActionCard('start_jellyfin_server_task');
    startJellyfinTaskActionCard.getArgument('jellyfin_task')
      .registerAutocompleteListener(async (query, args) => {
        try {
          const apiClient = await this.getJellyfinApiClient();
          const tasks = await apiClient.getScheduledTasks();

          let choices = tasks.map(task => ({
            name: task.Name, // Only show the task name in the dropdown
            id: task.Id
          }));

          if (query) {
            choices = choices.filter(choice =>
              choice.name.toLowerCase().includes(query.toLowerCase())
            );
          }

          return choices;
        } catch (error) {
          this.homey.error('Failed to fetch Jellyfin tasks for autocomplete:', error);
          return [];
        }
      });

    // --- Register run listener for start_jellyfin_server_task ---
    startJellyfinTaskActionCard.registerRunListener(async (args, state) => {
      const taskIdToRun = args.jellyfin_task;
      if (!taskIdToRun) {
        throw new Error('No Jellyfin task selected or task ID is missing.');
      }
      try {
        const apiClient = await this.getJellyfinApiClient();
        await apiClient.startScheduledTask(taskIdToRun);
        this.homey.log(`Jellyfin task '${taskIdToRun}' started successfully.`);
        return true;
      } catch (error) {
        this.homey.error(`Failed to start Jellyfin task '${taskIdToRun}':`, error);
        throw new Error(`Failed to start Jellyfin task: ${error.message}`);
      }
    });

    // --- Register Flow Action Handlers ---
    this.registerPauseAction();
    this.registerResumeAction();
    this.registerRefreshLibraryAction();
    this.registerRebootServerAction();

    // --- Generate Webhook URL ---
    try {
      const url = await this.getBaseWebhookUrl();
      this.log(`App Webhook URL for Jellyfin configuration: ${url}`);
    } catch (error) {
      this.error('Fatal Error: Could not generate webhook URL.', error);
      this.jellyfinWebhookUrl = null;
    }

    this.log('Jellyfin app initialized.');
  }

  // --- Helpers ---

  /**
   * Returns server address and API key, or throws a user-readable error when either is missing.
   */
  requireSettings() {
    const serverAddress = this.getServerAddress();
    const apiKey = this.getApiKey();
    if (!serverAddress || !apiKey) {
      this.error('Jellyfin server address or API key not set.');
      throw new Error('Jellyfin settings missing.');
    }
    return { serverAddress, apiKey };
  }

  async jellyfin(path, options = {}) {
    const { serverAddress, apiKey } = this.requireSettings();
    return jellyfinRequest(serverAddress, apiKey, path, { fetchImpl: this.fetchImpl, ...options });
  }

  async getSessions() {
    const response = await this.jellyfin('/Sessions');
    return response.json();
  }

  async sendPlaystateCommand(sessionId, command) {
    await this.jellyfin(`/Sessions/${encodeURIComponent(sessionId)}/Playing/${command}`, { method: 'POST' });
  }

  findSession(sessions, userName, deviceName) {
    return sessions.find(session =>
      session.UserName === userName &&
      session.DeviceName === deviceName &&
      session.NowPlayingItem
    );
  }

  // --- Action Handlers ---
  registerPauseAction() {
    const pauseActionCard = this.homey.flow.getActionCard('pause_playback');
    pauseActionCard.registerRunListener(async (args) => {
      this.log(`Pause playback action triggered for user: ${args.userName}, device: ${args.deviceName}`);
      this.requireSettings();
      if (!args.userName || !args.deviceName) {
        this.error('User Name or Device Name argument missing in flow card.');
        throw new Error('User Name or Device Name required.');
      }

      try {
        const sessions = await this.getSessions();
        const targetSession = this.findSession(sessions, args.userName, args.deviceName);
        if (!targetSession) {
          this.log(`No active playing session found for user '${args.userName}' on device '${args.deviceName}'.`);
          throw new Error(`No active session found for ${args.userName} on ${args.deviceName}`);
        }
        this.log(`Found matching session: ${targetSession.Id}. Pausing...`);
        await this.sendPlaystateCommand(targetSession.Id, 'Pause');
        this.log('Pause command sent successfully.');
        return true;
      } catch (error) {
        this.error('Error during pause action:', error);
        throw error;
      }
    });
  }

  registerResumeAction() {
    // Existing card: resumes every session that has something loaded, as it always has.
    const resumeActionCard = this.homey.flow.getActionCard('resume_playback');
    resumeActionCard.registerRunListener(async () => {
      this.log('Resume playback action triggered.');
      this.requireSettings();

      try {
        const sessions = await this.getSessions();
        const active = sessions.filter(session => session.NowPlayingItem);
        await Promise.all(active.map(session => this.sendPlaystateCommand(session.Id, 'Unpause')));
        this.log(`Resume action sent to ${active.length} session(s).`);
        return true;
      } catch (error) {
        this.error('Error during resume action:', error);
        throw error;
      }
    });

    // New card: resume a single user's playback on a single device, mirroring the pause card.
    const resumeForUserCard = this.homey.flow.getActionCard('resume_playback_for_user');
    resumeForUserCard.registerRunListener(async (args) => {
      this.log(`Resume playback action triggered for user: ${args.userName}, device: ${args.deviceName}`);
      this.requireSettings();
      if (!args.userName || !args.deviceName) {
        throw new Error('User Name or Device Name required.');
      }

      try {
        const sessions = await this.getSessions();
        const targetSession = this.findSession(sessions, args.userName, args.deviceName);
        if (!targetSession) {
          throw new Error(`No active session found for ${args.userName} on ${args.deviceName}`);
        }
        await this.sendPlaystateCommand(targetSession.Id, 'Unpause');
        this.log('Resume command sent successfully.');
        return true;
      } catch (error) {
        this.error('Error during resume-for-user action:', error);
        throw error;
      }
    });
  }

  registerRebootServerAction() {
    const rebootActionCard = this.homey.flow.getActionCard('reboot_server');
    rebootActionCard.registerRunListener(async () => {
      this.log('Reboot server action triggered.');
      try {
        await this.jellyfin('/System/Restart', { method: 'POST' });
        this.log('Server reboot triggered successfully.');
        return true;
      } catch (error) {
        this.error('Error during server reboot action:', error);
        throw error;
      }
    });
  }

  registerRefreshLibraryAction() {
    const refreshActionCard = this.homey.flow.getActionCard('refresh_library');
    refreshActionCard.registerRunListener(async () => {
      this.log('Refresh Library action triggered.');
      try {
        await this.jellyfin('/Library/Refresh', { method: 'POST' });
        this.log('Library refresh triggered successfully.');
        return true;
      } catch (error) {
        this.error('Error during library refresh action:', error);
        throw error;
      }
    });
  }

  // --- Webhook URL ---

  /**
   * The base webhook URL, without any secret. This is the URL every existing install was set up with.
   */
  async getBaseWebhookUrl() {
    if (!this.jellyfinWebhookUrl) {
      const cloudId = await this.homey.cloud.getHomeyId();
      if (!cloudId) {
        this.error('[getBaseWebhookUrl] Failed to get cloudId.');
        throw new Error('Could not retrieve Homey Cloud ID.');
      }
      const appId = this.id || 'com.jellyfin.server';
      this.jellyfinWebhookUrl = `https://${cloudId}.connect.athom.com/api/app/${appId}/jellyfin`;
      this.log(`[getBaseWebhookUrl] Generated URL: ${this.jellyfinWebhookUrl}`);
    }
    return this.jellyfinWebhookUrl;
  }

  /**
   * The URL to paste into Jellyfin. Includes the secret when the user has turned one on.
   */
  async getAppWebhookUrl() {
    this.log('[getAppWebhookUrl] Method called.');
    const base = await this.getBaseWebhookUrl();
    const secret = this.getWebhookSecret();
    return secret ? `${base}?token=${encodeURIComponent(secret)}` : base;
  }

  getWebhookSecret() {
    return this.homey.settings.get('webhookSecret') || null;
  }

  /**
   * Opt-in protection for the public webhook. With no secret set, every request is accepted,
   * exactly as before. With a secret set, the request must carry ?token=<secret>.
   */
  isWebhookAuthorized(query) {
    const secret = this.getWebhookSecret();
    if (!secret) return true;
    const given = query && typeof query.token === 'string' ? query.token : '';
    const a = Buffer.from(given);
    const b = Buffer.from(secret);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  getServerAddress() {
    return this.homey.settings.get('serverAddress') || null;
  }

  getApiKey() {
    return this.homey.settings.get('apiKey') || null;
  }

  async getJellyfinApiClient() {
    const { serverAddress, apiKey } = this.requireSettings();
    return new JellyfinApiClient(serverAddress, apiKey, this.fetchImpl);
  }

}

module.exports = MediaFlowTriggerApp;
