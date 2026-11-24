'use strict';

const widgetApi = require('./widgets/jellyfin_widget/api.js');

module.exports = {

  /**
   * Handles GET /webhookurl requests from the settings page.
   * Calls the getAppWebhookUrl method on the main app instance.
   */
  async getWebhookUrl({ homey }) {
    homey.app.log('[API getWebhookUrl] Request received from settings.');
    const app = homey.app;

    if (typeof app.getAppWebhookUrl !== 'function') {
      homey.app.error('[API getWebhookUrl] getAppWebhookUrl method not found on app instance.');
      throw new Error('Internal Server Error: App method not found.');
    }

    try {
      const url = await app.getAppWebhookUrl();
      if (!url) {
        throw new Error('Webhook URL is undefined or empty.');
      }
      homey.app.log('[API getWebhookUrl] Returning URL:', url);
      return url;
    } catch (error) {
      homey.app.error('[API getWebhookUrl] Error getting URL:', error);
      throw new Error(`Failed to retrieve Webhook URL: ${error.message}`);
    }
  },

  /**
   * Handles POST /jellyfin requests from Jellyfin server webhook events.
   */
  async postJellyfinWebhook({ homey, body }) {
    homey.app.log('[API postJellyfinWebhook] Request received with payload:', JSON.stringify(body, null, 2));
    const app = homey.app;
    const payload = body;

    // Map Jellyfin NotificationType to Homey eventType
    const notificationType = payload.NotificationType;
    let eventType = null;

    app.log(`[API postJellyfinWebhook] Processing notification type: ${notificationType}`);

    switch (notificationType) {
      case 'PlaybackStart':
        eventType = 'media_played';
        break;
      case 'PlaybackStop':
        eventType = 'media_stopped';
        break;
      case 'ItemAdded':
        eventType = 'media_added';
        app.log('[API postJellyfinWebhook] ItemAdded event detected');
        break;
      case 'ItemDeleted':
        eventType = 'media_removed';
        break;
      case 'PluginInstalled':
      case 'PluginUpdated':
        eventType = 'plugin_updated_or_installed';
        break;
      default:
        app.log(`[API postJellyfinWebhook] Unhandled NotificationType: ${notificationType}`);
        return { status: 'ignored', notificationType };
    }

    // Format media title based on whether it's a series or not
    const itemName = payload.Name || 'Unknown Title';
    const seriesName = payload.SeriesName;
    const formattedTitle = seriesName ? `${seriesName} - ${itemName}` : itemName;

    const userName = payload.NotificationUsername || 'Unknown User';
    const deviceName = payload.DeviceName || 'Unknown Player';
    const itemType = payload.ItemType || 'Unknown Type';

    app.log(`[API postJellyfinWebhook] Extracted info:
      - Item Name: ${itemName}
      - Series Name: ${seriesName || 'N/A'}
      - Formatted Title: ${formattedTitle}
      - User Name: ${userName}
      - Device Name: ${deviceName}
      - Item Type: ${itemType}
      - Event Type: ${eventType}`);

    const commonFlowTokens = {
      mediaTitle: formattedTitle,
      userName,
      deviceName,
      itemType
    };

    try {
      switch (eventType) {
        case 'media_played':
          await app.mediaPlayedTrigger.trigger(commonFlowTokens);
          app.log(`Triggered 'media_played' successfully.`);
          break;
        case 'media_stopped':
          await app.mediaStoppedTrigger.trigger(commonFlowTokens);
          app.log(`Triggered 'media_stopped' successfully.`);
          break;
        case 'media_added':
          app.log('[API postJellyfinWebhook] Attempting to trigger media_added with tokens:', JSON.stringify({ mediaTitle: formattedTitle, itemType }));
          if (!app.mediaAddedTrigger) {
            throw new Error('mediaAddedTrigger is not initialized');
          }
          await app.mediaAddedTrigger.trigger({ mediaTitle: formattedTitle, itemType });
          app.log(`Triggered 'media_added' successfully.`);
          break;
        case 'media_removed':
          await app.mediaRemovedTrigger.trigger({ mediaTitle: formattedTitle, itemType });
          app.log(`Triggered 'media_removed' successfully.`);
          break;
        case 'plugin_updated_or_installed':
          if (app.pluginUpdatedOrInstalledTrigger) {
            await app.pluginUpdatedOrInstalledTrigger.trigger({
              pluginName: payload.PluginName,
              pluginVersion: payload.PluginVersion
            });
            app.log(`Triggered 'plugin_updated_or_installed' successfully.`);
          } else {
            app.log('pluginUpdatedOrInstalledTrigger is not initialized.');
          }
          break;
        default:
          app.log(`[API postJellyfinWebhook] No trigger for eventType: ${eventType}`);
      }
      return { status: 'success', triggered: eventType };
    } catch (error) {
      app.error(`[API postJellyfinWebhook] Error during flow trigger:`, error);
      return { status: 'error', message: error.message };
    }
  },

  getRecentItems: widgetApi.getRecentItems,

  JellyfinApiClient: class {
    constructor(baseUrl, apiKey) {
      this.baseUrl = baseUrl;
      this.apiKey = apiKey;
      this.headers = {
        'X-Emby-Token': this.apiKey,
        'Accept': 'application/json',
        'Content-Type': 'application/json'
      };
    }

    async getScheduledTasks() {
      const fetch = (await import('node-fetch')).default;
      const response = await fetch(`${this.baseUrl}/ScheduledTasks`, {
        method: 'GET',
        headers: this.headers
      });
      if (!response.ok) throw new Error(`Failed to fetch tasks: ${response.statusText}`);
      return response.json();
    }

    async startScheduledTask(taskId) {
      const fetch = (await import('node-fetch')).default;
      // Ensure taskId is a string (not an object)
      const id = typeof taskId === 'object' && taskId.id ? taskId.id : taskId;
      const response = await fetch(`${this.baseUrl}/ScheduledTasks/Running/${id}`, {
        method: 'POST',
        headers: this.headers
      });
      if (!response.ok) throw new Error(`Failed to start task ${id}: ${response.statusText}`);
      return true;
    }
  }

  // No need to expose JellyfinApiClient as an API endpoint in app.json, since it's only used internally.
  // If you have an "api" section in app.json, do NOT add JellyfinApiClient there.
  // This warning can be ignored unless you are trying to expose a REST endpoint for JellyfinApiClient.

};
