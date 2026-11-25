'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Homey = require('homey');
const { jellyfinRequest, JellyfinApiClient } = require('./lib/jellyfin');
const DeviceHub = require('./lib/device-hub');
const { padToSquare } = require('./lib/poster');

class MediaFlowTriggerApp extends Homey.App {

  // --- Flow Card Instances ---
  mediaPlayedTrigger = null;
  mediaAddedTrigger = null;
  mediaStoppedTrigger = null;
  mediaRemovedTrigger = null;
  mediaPausedTrigger = null;
  mediaResumedTrigger = null;
  pluginUpdatedOrInstalledTrigger = null;
  taskCompletedTrigger = null;
  loginFailedTrigger = null;
  userLockedOutTrigger = null;
  restartNeededTrigger = null;
  subtitleDownloadFailedTrigger = null;

  // --- App State ---
  jellyfinWebhookUrl = null;
  playbackStates = new Map();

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

      this.mediaPausedTrigger = this.homey.flow.getTriggerCard('media_paused');
      this.mediaResumedTrigger = this.homey.flow.getTriggerCard('media_resumed');
      this.taskCompletedTrigger = this.homey.flow.getTriggerCard('task_completed');
      this.loginFailedTrigger = this.homey.flow.getTriggerCard('login_failed');
      this.userLockedOutTrigger = this.homey.flow.getTriggerCard('user_locked_out');
      this.restartNeededTrigger = this.homey.flow.getTriggerCard('restart_needed');
      this.subtitleDownloadFailedTrigger = this.homey.flow.getTriggerCard('subtitle_download_failed');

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
    this.registerConditionCards();
    this.registerPlayerActions();
    this.registerWidgetSettings();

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

  // --- Players, users and library items (shared by the conditions and player actions) ---

  static ALL_PLAYERS_ID = '__all__';

  sessionMatchesDevice(session, device) {
    if (!device) return false;
    if (device.id && session.DeviceId === device.id) return true;
    return !!device.name && session.DeviceName === device.name;
  }

  sessionMatchesUser(session, user) {
    if (!user) return false;
    if (user.id && session.UserId === user.id) return true;
    return !!user.name && session.UserName === user.name;
  }

  isActivelyPlaying(session) {
    return !!session.NowPlayingItem && !(session.PlayState && session.PlayState.IsPaused);
  }

  /**
   * Finds the session for a player chosen in a Flow card. Throws a readable error when
   * the player isn't connected, because Jellyfin can only control players that are online.
   */
  async requireSessionForDevice(device) {
    const sessions = await this.getSessions();
    const matches = sessions.filter(session => this.sessionMatchesDevice(session, device));
    if (!matches.length) {
      throw new Error(`${(device && device.name) || 'That player'} isn't connected to Jellyfin right now.`);
    }
    // Prefer the session that is playing something, then the most recently active one.
    matches.sort((a, b) => (!!b.NowPlayingItem - !!a.NowPlayingItem)
      || String(b.LastActivityDate || '').localeCompare(String(a.LastActivityDate || '')));
    return matches[0];
  }

  filterChoices(choices, query) {
    if (!query) return choices;
    const q = query.toLowerCase();
    return choices.filter(choice => choice.name.toLowerCase().includes(q)
      || (choice.description && choice.description.toLowerCase().includes(q)));
  }

  /**
   * Players for autocomplete: the ones connected now, plus the ones Jellyfin remembers.
   */
  async getDeviceChoices(query, { includeAll = false } = {}) {
    const choices = new Map();
    const sessions = await this.getSessions().catch(() => []);
    for (const session of sessions) {
      if (!session.DeviceId || choices.has(session.DeviceId)) continue;
      choices.set(session.DeviceId, {
        name: session.DeviceName || session.Client || 'Unknown player',
        description: [session.Client, session.UserName, 'connected'].filter(Boolean).join(' · '),
        id: session.DeviceId,
      });
    }
    try {
      const response = await this.jellyfin('/Devices');
      const data = await response.json();
      for (const device of (data && data.Items) || []) {
        if (!device.Id || choices.has(device.Id)) continue;
        choices.set(device.Id, {
          name: device.Name || device.AppName || 'Unknown player',
          description: [device.AppName, device.LastUserName].filter(Boolean).join(' · '),
          id: device.Id,
        });
      }
    } catch (error) {
      this.error('Could not list Jellyfin devices:', error.message);
    }
    const list = this.filterChoices([...choices.values()], query);
    if (includeAll) list.unshift({ name: 'All connected players', id: MediaFlowTriggerApp.ALL_PLAYERS_ID });
    return list;
  }

  async getUserChoices(query) {
    const response = await this.jellyfin('/Users');
    const users = await response.json();
    return this.filterChoices((users || []).map(user => ({ name: user.Name, id: user.Id })), query);
  }

  static PLAYABLE_TYPES = 'Movie,Series,Episode,MusicAlbum,MusicArtist,Audio,Playlist,BoxSet';

  describeItem(item) {
    const typeNames = {
      Movie: 'Movie', Series: 'Series', Episode: 'Episode', MusicAlbum: 'Album',
      MusicArtist: 'Artist', Audio: 'Track', Playlist: 'Playlist', BoxSet: 'Collection',
    };
    const parts = [typeNames[item.Type] || item.Type];
    if (item.Type === 'Episode' && item.SeriesName) parts.push(item.SeriesName);
    else if ((item.Type === 'Audio' || item.Type === 'MusicAlbum') && item.AlbumArtist) parts.push(item.AlbumArtist);
    if (item.ProductionYear && item.Type !== 'Episode') parts.push(String(item.ProductionYear));
    return parts.filter(Boolean).join(' · ');
  }

  async getItemChoices(query) {
    const params = new URLSearchParams({
      Recursive: 'true',
      Limit: '20',
      IncludeItemTypes: query ? MediaFlowTriggerApp.PLAYABLE_TYPES : 'Playlist',
      Fields: 'ProductionYear',
      SortBy: 'SortName',
    });
    if (query) params.set('searchTerm', query);
    const response = await this.jellyfin(`/Items?${params}`);
    const data = await response.json();
    return ((data && data.Items) || []).map(item => ({
      name: item.Name || 'Unknown',
      description: this.describeItem(item),
      id: item.Id,
    }));
  }

  registerAutocomplete(card, argName, fn) {
    card.getArgument(argName).registerAutocompleteListener(async (query) => {
      try {
        return await fn(query);
      } catch (error) {
        this.error(`Autocomplete for ${argName} failed:`, error.message);
        return [];
      }
    });
  }

  // --- Condition cards ---

  registerConditionCards() {
    const somethingPlaying = this.homey.flow.getConditionCard('something_playing');
    somethingPlaying.registerRunListener(async (args) => {
      const sessions = await this.getSessions();
      const type = args.mediaType || 'any';
      return sessions.some(session => this.isActivelyPlaying(session)
        && (type === 'any' || session.NowPlayingItem.Type === type));
    });

    const userPlaying = this.homey.flow.getConditionCard('user_is_playing');
    this.registerAutocomplete(userPlaying, 'user', query => this.getUserChoices(query));
    userPlaying.registerRunListener(async (args) => {
      const sessions = await this.getSessions();
      return sessions.some(session => this.sessionMatchesUser(session, args.user) && this.isActivelyPlaying(session));
    });

    const devicePaused = this.homey.flow.getConditionCard('device_is_paused');
    this.registerAutocomplete(devicePaused, 'device', query => this.getDeviceChoices(query));
    devicePaused.registerRunListener(async (args) => {
      const sessions = await this.getSessions();
      return sessions.some(session => this.sessionMatchesDevice(session, args.device)
        && !!session.NowPlayingItem && !!(session.PlayState && session.PlayState.IsPaused));
    });
  }

  // --- Player actions ---

  async sendGeneralCommand(sessionId, name, args) {
    await this.jellyfin(`/Sessions/${encodeURIComponent(sessionId)}/Command`, {
      method: 'POST',
      body: args ? { Name: name, Arguments: args } : { Name: name },
    });
  }

  registerPlayerActions() {
    const deviceCard = (id, run, options) => {
      const card = this.homey.flow.getActionCard(id);
      this.registerAutocomplete(card, 'device', query => this.getDeviceChoices(query, options));
      card.registerRunListener(async (args) => {
        this.requireSettings();
        if (!args.device) throw new Error('Choose a Jellyfin player in the card.');
        await run(args);
        return true;
      });
      return card;
    };

    deviceCard('show_message', async (args) => {
      if (!String(args.text || '').trim()) throw new Error('The message is empty.');
      let targets;
      if (args.device.id === MediaFlowTriggerApp.ALL_PLAYERS_ID) {
        const sessions = await this.getSessions();
        targets = sessions.filter(session => session.SupportsRemoteControl !== false && session.DeviceId);
        if (!targets.length) throw new Error('No Jellyfin players are connected right now.');
      } else {
        targets = [await this.requireSessionForDevice(args.device)];
      }
      await Promise.all(targets.map(session => this.displayMessage(session.Id, {
        text: args.text, title: args.title, seconds: args.seconds,
      })));
    }, { includeAll: true });

    const playstate = command => async (args) => {
      const session = await this.requireSessionForDevice(args.device);
      await this.sendPlaystateCommand(session.Id, command);
    };
    deviceCard('stop_playback', playstate('Stop'));
    deviceCard('next_track', playstate('NextTrack'));
    deviceCard('previous_track', playstate('PreviousTrack'));

    deviceCard('set_volume', async (args) => {
      const volume = Math.max(0, Math.min(100, Math.round(Number(args.volume) * 100)));
      const session = await this.requireSessionForDevice(args.device);
      await this.sendGeneralCommand(session.Id, 'SetVolume', { Volume: String(volume) });
    });

    deviceCard('mute_player', async (args) => {
      const command = ['Mute', 'Unmute', 'ToggleMute'].includes(args.mute) ? args.mute : 'ToggleMute';
      const session = await this.requireSessionForDevice(args.device);
      await this.sendGeneralCommand(session.Id, command);
    });

    const playCard = deviceCard('play_item', async (args) => {
      if (!args.item || !args.item.id) throw new Error('Choose something to play in the card.');
      const mode = ['PlayNow', 'PlayShuffle', 'PlayInstantMix'].includes(args.mode) ? args.mode : 'PlayNow';
      const session = await this.requireSessionForDevice(args.device);
      const params = new URLSearchParams({ playCommand: mode, itemIds: args.item.id });
      await this.jellyfin(`/Sessions/${encodeURIComponent(session.Id)}/Playing?${params}`, { method: 'POST' });
    });
    this.registerAutocomplete(playCard, 'item', query => this.getItemChoices(query));
  }

  // --- Widget settings ---

  async getLibraryChoices(query) {
    const response = await this.jellyfin('/Library/VirtualFolders');
    const folders = await response.json();
    const choices = (folders || [])
      .filter(folder => folder.ItemId)
      .map(folder => ({ name: folder.Name, description: folder.CollectionType || '', id: folder.ItemId }));
    return [{ name: 'All libraries', id: '' }, ...this.filterChoices(choices, query)];
  }

  registerWidgetSettings() {
    // Widget setting autocomplete is newer than widgets themselves, so don't let a missing API stop the app.
    try {
      if (!this.homey.dashboards || typeof this.homey.dashboards.getWidget !== 'function') return;
      const listener = fn => async (query) => {
        try {
          return await fn(query);
        } catch (error) {
          this.error('Widget setting autocomplete failed:', error.message);
          return [];
        }
      };
      this.homey.dashboards.getWidget('jellyfin_widget')
        .registerSettingAutocompleteListener('library', listener(query => this.getLibraryChoices(query)));
      this.homey.dashboards.getWidget('jellyfin_now_playing')
        .registerSettingAutocompleteListener('user', listener(async (query) => [
          { name: 'Everyone', id: '' },
          ...await this.getUserChoices(query),
        ]));
    } catch (error) {
      this.error('Could not register widget settings:', error.message);
    }
  }

  // --- Playback state (for pause/resume triggers) ---

  static PLAYBACK_STATE_TTL_MS = 6 * 60 * 60 * 1000;

  playbackKey(payload) {
    return payload.DeviceId || `${payload.NotificationUsername || ''}|${payload.DeviceName || ''}`;
  }

  /**
   * Tracks whether each player is paused, based on webhook events.
   * Returns 'paused' or 'resumed' when a PlaybackProgress event shows that the
   * paused state changed for the same item on the same player, otherwise null.
   */
  updatePlaybackState(payload, kind) {
    const now = Date.now();
    for (const [key, state] of this.playbackStates) {
      if (now - state.seen > MediaFlowTriggerApp.PLAYBACK_STATE_TTL_MS) this.playbackStates.delete(key);
    }

    const key = this.playbackKey(payload);
    const itemId = payload.ItemId || null;

    if (kind === 'stop') {
      this.playbackStates.delete(key);
      return null;
    }
    if (kind === 'start') {
      this.playbackStates.set(key, { paused: false, itemId, seen: now });
      return null;
    }

    const paused = payload.IsPaused === true || payload.IsPaused === 'true' || payload.IsPaused === 'True';
    const previous = this.playbackStates.get(key);
    this.playbackStates.set(key, { paused, itemId, seen: now });

    // First event we see for this player, or a different item: just remember the state.
    if (!previous || previous.itemId !== itemId) return null;
    if (previous.paused === paused) return null;
    return paused ? 'paused' : 'resumed';
  }

  // --- Poster images ---

  static POSTER_LIFETIME_MS = 60 * 60 * 1000;

  /**
   * Creates a Homey image token showing the item's poster. Episodes use the series poster.
   * The poster is only downloaded when a Flow actually uses the image. If Jellyfin can't
   * provide one (no API key set, no poster yet), the app's own artwork is used instead.
   */
  async createPosterImage(payload) {
    const serverAddress = this.getServerAddress();
    const apiKey = this.getApiKey();
    const imageItemId = (payload.ItemType === 'Episode' && payload.SeriesId) ? payload.SeriesId : payload.ItemId;
    const fallbackPath = path.join(__dirname, 'assets', 'images', 'xlarge.jpg');

    const image = await this.homey.images.createImage();
    image.setStream(async (stream) => {
      if (serverAddress && apiKey && imageItemId) {
        try {
          const response = await jellyfinRequest(
            serverAddress, apiKey,
            `/Items/${encodeURIComponent(imageItemId)}/Images/Primary?maxWidth=600&quality=90`,
            { headers: { Accept: 'image/*' }, fetchImpl: this.fetchImpl },
          );
          return response.body.pipe(stream);
        } catch (error) {
          this.error(`Could not fetch poster for item ${imageItemId}:`, error.message);
        }
      }
      return fs.createReadStream(fallbackPath).pipe(stream);
    });
    await image.update();

    this.homey.setTimeout(() => {
      image.unregister().catch(err => this.error('Failed to unregister poster image:', err));
    }, MediaFlowTriggerApp.POSTER_LIFETIME_MS);

    return image;
  }

  // --- Devices (added in 1.4.0; optional, nothing here runs until a device is added) ---

  /**
   * The shared /Sessions reader for player, user and server devices. Created on first use,
   * so installs without devices behave exactly as before.
   */
  getDeviceHub() {
    if (!this.deviceHub) this.deviceHub = new DeviceHub(this);
    return this.deviceHub;
  }

  /**
   * Asks the devices to refresh soon, e.g. after a webhook event. Never throws, so it can't
   * affect the Flow triggers that run before it.
   */
  notifyDevicesSoon() {
    try {
      if (this.deviceHub) this.deviceHub.refreshSoon();
    } catch (error) {
      this.error('Could not refresh devices:', error.message);
    }
  }

  /**
   * Writes the poster for an item to a stream, for device album art. Posters are padded to a
   * square so Homey doesn't stretch them; album covers stay as they are. Falls back to the app artwork.
   */
  async pipePoster(imageItemId, stream) {
    const serverAddress = this.getServerAddress();
    const apiKey = this.getApiKey();
    if (serverAddress && apiKey && imageItemId) {
      try {
        const response = await jellyfinRequest(
          serverAddress, apiKey,
          `/Items/${encodeURIComponent(imageItemId)}/Images/Primary?maxHeight=600&quality=90&format=Jpg`,
          { headers: { Accept: 'image/jpeg' }, fetchImpl: this.fetchImpl },
        );
        const original = Buffer.from(await response.arrayBuffer());
        let image = original;
        try {
          image = padToSquare(original);
        } catch (error) {
          this.error(`Could not pad poster for item ${imageItemId}:`, error.message);
        }
        stream.end(image);
        return stream;
      } catch (error) {
        this.error(`Could not fetch poster for item ${imageItemId}:`, error.message);
      }
    }
    return fs.createReadStream(path.join(__dirname, 'assets', 'images', 'xlarge.jpg')).pipe(stream);
  }

  // --- On-screen messages ---

  // Jellyfin clients show a message as a short pop-up (about 3 seconds) whatever TimeoutMs says,
  // so a longer message is sent again every few seconds until the chosen time is up.
  static MESSAGE_REPEAT_MS = 3000;
  static MESSAGE_TOAST_MS = 3500;
  static DEFAULT_MESSAGE_TITLE = 'Homey';

  /**
   * Shows a message on one Jellyfin session for about `seconds` seconds. The first message is
   * sent before this returns (so errors reach the Flow); repeats happen in the background.
   * A new message to the same session replaces any message still repeating there.
   */
  async displayMessage(sessionId, { text, title, seconds }) {
    const message = String(text || '').trim();
    if (!message) throw new Error('The message is empty.');
    const header = String(title || '').trim() || MediaFlowTriggerApp.DEFAULT_MESSAGE_TITLE;
    const totalMs = Math.round((Number(seconds) > 0 ? Number(seconds) : 10) * 1000);
    const repeatMs = MediaFlowTriggerApp.MESSAGE_REPEAT_MS;
    const body = { Header: header, Text: message, TimeoutMs: Math.min(totalMs, MediaFlowTriggerApp.MESSAGE_TOAST_MS) };
    const send = () => this.jellyfin(`/Sessions/${encodeURIComponent(sessionId)}/Message`, { method: 'POST', body });

    this.messageRepeats = this.messageRepeats || new Map();
    const previous = this.messageRepeats.get(sessionId);
    if (previous) this.homey.clearTimeout(previous);
    this.messageRepeats.delete(sessionId);

    await send();

    let elapsed = 0;
    const scheduleNext = () => {
      // Send again while the next pop-up would still start before the time is (nearly) up.
      if (elapsed + repeatMs >= totalMs - 500) {
        this.messageRepeats.delete(sessionId);
        return;
      }
      const timer = this.homey.setTimeout(async () => {
        if (this.messageRepeats.get(sessionId) !== timer) return;
        elapsed += repeatMs;
        try {
          await send();
          scheduleNext();
        } catch (error) {
          this.messageRepeats.delete(sessionId);
          this.error('Stopped repeating message:', error.message);
        }
      }, repeatMs);
      this.messageRepeats.set(sessionId, timer);
    };
    scheduleNext();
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
