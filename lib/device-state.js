'use strict';

/**
 * Pure functions that turn Jellyfin's /Sessions answer into what the Homey devices show.
 * Kept free of Homey so they are easy to test.
 */

function ticksToSeconds(ticks) {
  return typeof ticks === 'number' ? Math.floor(ticks / 10000000) : null;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * How far into the item playback is, from 0 to 100, or null when unknown (live TV, no runtime).
 */
function progressPercent(session) {
  const item = session && session.NowPlayingItem;
  const ticks = session && session.PlayState && session.PlayState.PositionTicks;
  if (!item || typeof ticks !== 'number' || !(item.RunTimeTicks > 0)) return null;
  return Math.max(0, Math.min(100, (ticks / item.RunTimeTicks) * 100));
}

function isPaused(session) {
  return !!(session.PlayState && session.PlayState.IsPaused);
}

function isActivelyPlaying(session) {
  return !!session.NowPlayingItem && !isPaused(session);
}

/**
 * Title for tokens and text values: "Series - Episode", "Artist - Track" or the item name.
 */
function formatTitle(item) {
  if (!item) return '';
  if (item.Type === 'Episode' && item.SeriesName) return `${item.SeriesName} - ${item.Name || ''}`.trim();
  if (item.Type === 'Audio' && Array.isArray(item.Artists) && item.Artists.length) return `${item.Artists[0]} - ${item.Name || ''}`;
  return item.Name || 'Unknown Title';
}

/**
 * Track / artist / album fields for Homey's media view.
 * Episode: "S01E02 · Name" / series / season. Audio: track / artist / album. Movie: name / year.
 */
function mediaFields(item) {
  if (!item) return { track: '', artist: '', album: '' };
  if (item.Type === 'Episode') {
    const code = (item.ParentIndexNumber != null && item.IndexNumber != null)
      ? `S${pad2(item.ParentIndexNumber)}E${pad2(item.IndexNumber)}` : null;
    return {
      track: [code, item.Name].filter(Boolean).join(' · '),
      artist: item.SeriesName || '',
      album: item.SeasonName || '',
    };
  }
  if (item.Type === 'Audio') {
    const artist = Array.isArray(item.Artists) && item.Artists.length ? item.Artists[0] : (item.AlbumArtist || '');
    return { track: item.Name || '', artist, album: item.Album || '' };
  }
  return { track: item.Name || '', artist: item.ProductionYear ? String(item.ProductionYear) : '', album: '' };
}

/**
 * The item whose poster is shown: episodes use the series, tracks use the album.
 */
function posterItemId(item) {
  if (!item) return null;
  if (item.Type === 'Episode' && item.SeriesId) return item.SeriesId;
  if (item.Type === 'Audio' && item.AlbumId) return item.AlbumId;
  return item.Id || null;
}

/**
 * Picks the session for a player device. Matches on Jellyfin's device id first, and
 * falls back to the device name (web browsers get a new id when their storage is cleared).
 * Prefers a session that is playing, then the most recent one.
 */
function findPlayerSession(sessions, { id, name } = {}) {
  let matches = (sessions || []).filter(s => id && s.DeviceId === id);
  if (!matches.length && name) matches = (sessions || []).filter(s => s.DeviceName === name);
  if (!matches.length) return null;
  matches.sort((a, b) => (!!b.NowPlayingItem - !!a.NowPlayingItem)
    || String(b.LastActivityDate || '').localeCompare(String(a.LastActivityDate || '')));
  return matches[0];
}

/**
 * What a player says it can be controlled with. Jellyfin lists the general commands a client
 * supports (SetVolume, Mute and so on). When a client sends no list, everything is assumed.
 */
function playerControls(session) {
  const list = session.SupportedCommands || (session.Capabilities && session.Capabilities.SupportedCommands);
  const commands = Array.isArray(list) ? list : null;
  return {
    known: !!commands,
    mediaControl: session.SupportsMediaControl !== false,
    volume: commands ? commands.includes('SetVolume') : true,
    mute: commands ? commands.some(c => c === 'Mute' || c === 'Unmute' || c === 'ToggleMute') : true,
    client: [session.Client, session.ApplicationVersion].filter(Boolean).join(' '),
  };
}

function playerState(sessions, device) {
  const session = findPlayerSession(sessions, device);
  if (!session) {
    return {
      connected: false, sessionId: null, playing: false, hasItem: false, itemId: null,
      track: '', artist: '', album: '', title: '', itemType: '', userName: '',
      position: null, duration: null, progress: null, volume: null, muted: null, posterId: null, controls: null,
    };
  }
  const item = session.NowPlayingItem || null;
  const state = session.PlayState || {};
  const fields = mediaFields(item);
  return {
    connected: true,
    sessionId: session.Id,
    playing: isActivelyPlaying(session),
    hasItem: !!item,
    itemId: item ? item.Id || null : null,
    ...fields,
    title: item ? formatTitle(item) : '',
    itemType: item ? item.Type || '' : '',
    userName: session.UserName || '',
    position: item ? ticksToSeconds(state.PositionTicks) : null,
    duration: item ? ticksToSeconds(item.RunTimeTicks) : null,
    progress: progressPercent(session),
    volume: typeof state.VolumeLevel === 'number' ? Math.max(0, Math.min(1, state.VolumeLevel / 100)) : null,
    muted: typeof state.IsMuted === 'boolean' ? state.IsMuted : null,
    posterId: posterItemId(item),
    controls: playerControls(session),
  };
}

/**
 * Watching status for a Jellyfin user. "Watching" means something is playing and not paused,
 * the same rule the "user is playing" condition card uses.
 */
function userState(sessions, { id, name } = {}) {
  const mine = (sessions || []).filter(s => (id && s.UserId === id) || (!id && name && s.UserName === name));
  const playing = mine.filter(isActivelyPlaying)
    .sort((a, b) => String(b.LastActivityDate || '').localeCompare(String(a.LastActivityDate || '')));
  const current = playing[0];
  if (!current) return { watching: false, title: '', player: '', itemType: '', itemId: null, progress: null };
  return {
    watching: true,
    progress: progressPercent(current),
    title: formatTitle(current.NowPlayingItem),
    player: current.DeviceName || current.Client || '',
    itemType: current.NowPlayingItem.Type || '',
    itemId: current.NowPlayingItem.Id || null,
  };
}

/**
 * Stream counts for the server device. Paused streams count as streams, since they still
 * hold a session (and a transcode) open on the server.
 */
function serverStreams(sessions) {
  const streaming = (sessions || []).filter(s => s.NowPlayingItem);
  const transcoding = streaming.filter(s => s.PlayState && s.PlayState.PlayMethod === 'Transcode');
  return { streams: streaming.length, transcodes: transcoding.length };
}

/**
 * Progress state for a "reached N %" trigger, or null when nothing was crossed: same item,
 * moving forward (not a jump back), and both readings known.
 */
function crossedPercent(previous, current) {
  if (!previous || !current || !current.itemId || previous.itemId !== current.itemId) return null;
  if (previous.progress == null || current.progress == null) return null;
  if (current.progress <= previous.progress) return null;
  return { from: previous.progress, to: current.progress };
}

module.exports = {
  ticksToSeconds,
  formatTitle,
  mediaFields,
  posterItemId,
  findPlayerSession,
  playerState,
  userState,
  serverStreams,
  isActivelyPlaying,
  progressPercent,
  playerControls,
  crossedPercent,
};
