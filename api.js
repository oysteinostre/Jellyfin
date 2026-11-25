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
  async postJellyfinWebhook({ homey, body, query }) {
    const app = homey.app;

    // Opt-in secret: only enforced once the user has turned it on in the app settings.
    if (!app.isWebhookAuthorized(query)) {
      app.error('[API postJellyfinWebhook] Rejected request with missing or wrong token.');
      throw new Error('Unauthorized');
    }

    const payload = body || {};
    const notificationType = payload.NotificationType;
    app.log(`[API postJellyfinWebhook] Request received: ${notificationType || 'unknown type'}`);

    // Format media title based on whether it's a series or not
    const itemName = payload.Name || 'Unknown Title';
    const seriesName = payload.SeriesName;
    const formattedTitle = seriesName ? `${seriesName} - ${itemName}` : itemName;

    const userName = payload.NotificationUsername || 'Unknown User';
    const deviceName = payload.DeviceName || 'Unknown Player';
    const itemType = payload.ItemType || 'Unknown Type';

    const playbackTokens = {
      mediaTitle: formattedTitle,
      userName,
      deviceName,
      itemType
    };

    let triggered = null;
    try {
      switch (notificationType) {
        case 'PlaybackStart':
          app.updatePlaybackState(payload, 'start');
          await app.mediaPlayedTrigger.trigger(playbackTokens);
          app.notifyDevicesSoon();
          triggered = 'media_played';
          break;
        case 'PlaybackStop':
          app.updatePlaybackState(payload, 'stop');
          await app.mediaStoppedTrigger.trigger(playbackTokens);
          app.notifyDevicesSoon();
          triggered = 'media_stopped';
          break;
        case 'PlaybackProgress': {
          // Jellyfin has no separate pause/resume events. Progress events carry IsPaused,
          // so a change in IsPaused for a session means the user paused or resumed.
          const change = app.updatePlaybackState(payload, 'progress');
          if (change === 'paused') {
            await app.mediaPausedTrigger.trigger(playbackTokens);
            app.notifyDevicesSoon();
            triggered = 'media_paused';
          } else if (change === 'resumed') {
            await app.mediaResumedTrigger.trigger(playbackTokens);
            app.notifyDevicesSoon();
            triggered = 'media_resumed';
          } else {
            return { status: 'ignored', notificationType };
          }
          break;
        }
        case 'ItemAdded': {
          const poster = await app.createPosterImage(payload);
          await app.mediaAddedTrigger.trigger({ mediaTitle: formattedTitle, itemType, poster });
          triggered = 'media_added';
          break;
        }
        case 'ItemDeleted':
          await app.mediaRemovedTrigger.trigger({ mediaTitle: formattedTitle, itemType });
          triggered = 'media_removed';
          break;
        case 'PluginInstalled':
        case 'PluginUpdated':
          await app.pluginUpdatedOrInstalledTrigger.trigger({
            pluginName: payload.PluginName,
            pluginVersion: payload.PluginVersion
          });
          triggered = 'plugin_updated_or_installed';
          break;
        case 'TaskCompleted':
          await app.taskCompletedTrigger.trigger({
            taskName: payload.TaskName || payload.ResultName || 'Unknown task',
            status: payload.ResultStatus || '',
            errorMessage: payload.ResultErrorMessage || '',
          });
          triggered = 'task_completed';
          break;
        case 'AuthenticationFailure':
          await app.loginFailedTrigger.trigger({
            userName: payload.Username || payload.NotificationUsername || '',
            deviceName: payload.DeviceName || '',
            client: payload.App || payload.ClientName || '',
            ipAddress: payload.RemoteEndPoint || '',
          });
          triggered = 'login_failed';
          break;
        case 'UserLockedOut':
          await app.userLockedOutTrigger.trigger({
            userName: payload.NotificationUsername || payload.Username || payload.Name || '',
          });
          triggered = 'user_locked_out';
          break;
        case 'PendingRestart':
          await app.restartNeededTrigger.trigger({});
          triggered = 'restart_needed';
          break;
        case 'SubtitleDownloadFailure':
          await app.subtitleDownloadFailedTrigger.trigger({ mediaTitle: formattedTitle, itemType });
          triggered = 'subtitle_download_failed';
          break;
        default:
          app.log(`[API postJellyfinWebhook] Unhandled NotificationType: ${notificationType}`);
          return { status: 'ignored', notificationType };
      }
      app.log(`[API postJellyfinWebhook] Triggered '${triggered}' for "${formattedTitle}".`);
      return { status: 'success', triggered };
    } catch (error) {
      app.error('[API postJellyfinWebhook] Error during flow trigger:', error);
      return { status: 'error', message: error.message };
    }
  },

  getRecentItems: widgetApi.getRecentItems

};
