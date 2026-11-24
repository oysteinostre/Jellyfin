'use strict';

const { jellyfinRequest } = require('../../lib/jellyfin');

const MAX_SESSIONS = 4;
const POSTER_CACHE_SIZE = 20;
const posterCache = new Map();

function ticksToSeconds(ticks) {
  return typeof ticks === 'number' ? Math.floor(ticks / 10000000) : null;
}

function formatTitle(item) {
  if (item.Type === 'Episode' && item.SeriesName) return `${item.SeriesName} - ${item.Name}`;
  if (item.Type === 'Audio' && Array.isArray(item.Artists) && item.Artists.length) return `${item.Artists[0]} - ${item.Name}`;
  return item.Name || 'Unknown Title';
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Splits an item into a headline and a smaller second line for the widget:
 * Episode -> "Series" / "S01E03 · Episode name", Audio -> "Track" / "Artist", Movie -> "Movie" / "2014".
 */
function headline(item) {
  if (item.Type === 'Episode' && item.SeriesName) {
    const code = (item.ParentIndexNumber != null && item.IndexNumber != null)
      ? `S${pad2(item.ParentIndexNumber)}E${pad2(item.IndexNumber)}` : null;
    return { name: item.SeriesName, detail: [code, item.Name].filter(Boolean).join(' · ') };
  }
  if (item.Type === 'Audio') {
    const artist = Array.isArray(item.Artists) && item.Artists.length ? item.Artists[0] : item.AlbumArtist;
    return { name: item.Name || 'Unknown Title', detail: [artist, item.Album].filter(Boolean).join(' · ') };
  }
  return { name: item.Name || 'Unknown Title', detail: item.ProductionYear ? String(item.ProductionYear) : '' };
}

async function getPoster(app, serverAddress, apiKey, item) {
  const imageItemId = (item.Type === 'Episode' && item.SeriesId) ? item.SeriesId : (item.AlbumId && item.Type === 'Audio' ? item.AlbumId : item.Id);
  if (!imageItemId) return null;
  if (posterCache.has(imageItemId)) return posterCache.get(imageItemId);

  let dataUrl = null;
  try {
    const response = await jellyfinRequest(serverAddress, apiKey,
      `/Items/${encodeURIComponent(imageItemId)}/Images/Primary?maxHeight=240&quality=85`,
      { headers: { Accept: 'image/*' }, fetchImpl: app.fetchImpl });
    const buffer = Buffer.from(await response.arrayBuffer());
    const mime = (response.headers && response.headers.get && response.headers.get('content-type')) || 'image/jpeg';
    dataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
  } catch (error) {
    app.log(`[Now Playing] No poster for ${imageItemId}: ${error.message}`);
  }

  posterCache.set(imageItemId, dataUrl);
  if (posterCache.size > POSTER_CACHE_SIZE) posterCache.delete(posterCache.keys().next().value);
  return dataUrl;
}

module.exports = {
  /**
   * Returns what is playing on the Jellyfin server right now, for the Now Playing widget.
   * Response: { configured: boolean, sessions: [...] }
   */
  async getNowPlaying({ homey, query }) {
    const app = homey.app;
    const serverAddress = app.getServerAddress();
    const apiKey = app.getApiKey();
    if (!serverAddress || !apiKey) return { configured: false, sessions: [] };

    const response = await jellyfinRequest(serverAddress, apiKey, '/Sessions', { fetchImpl: app.fetchImpl });
    const sessions = await response.json();

    // "Show playback for" widget setting: only this user's sessions. Empty means everyone.
    const userId = query && typeof query.userId === 'string' && query.userId ? query.userId : null;
    const playing = sessions
      .filter(s => s.NowPlayingItem && (!userId || s.UserId === userId))
      .slice(0, MAX_SESSIONS);
    const result = await Promise.all(playing.map(async (s) => {
      const item = s.NowPlayingItem;
      const state = s.PlayState || {};
      const { name, detail } = headline(item);
      return {
        title: formatTitle(item),
        name,
        detail,
        itemType: item.Type || null,
        userName: s.UserName || null,
        deviceName: s.DeviceName || null,
        paused: !!state.IsPaused,
        positionSeconds: ticksToSeconds(state.PositionTicks),
        durationSeconds: ticksToSeconds(item.RunTimeTicks),
        imageUrl: await getPoster(app, serverAddress, apiKey, item),
      };
    }));

    return { configured: true, filtered: !!userId, sessions: result };
  },

  _posterCache: posterCache,
};
