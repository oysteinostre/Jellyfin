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
  async getNowPlaying({ homey }) {
    const app = homey.app;
    const serverAddress = app.getServerAddress();
    const apiKey = app.getApiKey();
    if (!serverAddress || !apiKey) return { configured: false, sessions: [] };

    const response = await jellyfinRequest(serverAddress, apiKey, '/Sessions', { fetchImpl: app.fetchImpl });
    const sessions = await response.json();

    const playing = sessions.filter(s => s.NowPlayingItem).slice(0, MAX_SESSIONS);
    const result = await Promise.all(playing.map(async (s) => {
      const item = s.NowPlayingItem;
      const state = s.PlayState || {};
      return {
        title: formatTitle(item),
        itemType: item.Type || null,
        userName: s.UserName || null,
        deviceName: s.DeviceName || null,
        paused: !!state.IsPaused,
        positionSeconds: ticksToSeconds(state.PositionTicks),
        durationSeconds: ticksToSeconds(item.RunTimeTicks),
        imageUrl: await getPoster(app, serverAddress, apiKey, item),
      };
    }));

    return { configured: true, sessions: result };
  },

  _posterCache: posterCache,
};
