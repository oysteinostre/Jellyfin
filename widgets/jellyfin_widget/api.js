'use strict';

const { jellyfinRequest } = require('../../lib/jellyfin');

const TYPES = {
  Movie: 'Movie',
  Series: 'Series',
  Episode: 'Episode',
  MusicAlbum: 'MusicAlbum',
  all: 'Movie,Series,Episode,MusicAlbum',
};

/**
 * Reads the widget's settings from the query string. Widgets placed before these settings
 * existed send nothing, so the defaults match the old behaviour: the 5 newest movies.
 */
function readOptions(query = {}) {
  const types = TYPES[query.mediaType] || TYPES.Movie;
  const count = Math.max(1, Math.min(20, parseInt(query.count, 10) || 5));
  const library = typeof query.library === 'string' && /^[0-9a-fA-F-]{32,36}$/.test(query.library) ? query.library : null;
  return { types, count, library };
}

function titleOf(item) {
  if (item.Type === 'Episode' && item.SeriesName) return `${item.SeriesName} - ${item.Name}`;
  if (item.Type === 'MusicAlbum' && item.AlbumArtist) return `${item.AlbumArtist} - ${item.Name}`;
  return item.Name || 'Unknown Title';
}

module.exports = {
  async getRecentItems({ homey, query }) {
    const app = homey.app;
    const serverAddress = app.getServerAddress();
    const apiKey = app.getApiKey();

    if (!serverAddress || !apiKey) {
      app.log('[Widget API] Jellyfin configuration missing.');
      return [];
    }

    const { types, count, library } = readOptions(query);
    const params = new URLSearchParams({
      IncludeItemTypes: types,
      SortBy: 'DateCreated',
      SortOrder: 'Descending',
      Limit: String(count),
      Fields: 'DateCreated',
      Recursive: 'true',
    });
    if (library) params.set('ParentId', library);

    try {
      const response = await jellyfinRequest(serverAddress, apiKey, `/Items?${params}`, { fetchImpl: app.fetchImpl });
      const result = await response.json();
      const recentItems = result && result.Items ? result.Items : [];

      return await Promise.all(recentItems.map(async (item) => {
        // Episodes use their series poster, so every tile is the same portrait shape.
        const imageItemId = item.Type === 'Episode' && item.SeriesId ? item.SeriesId : item.Id;
        let imageUrl = null;
        if (imageItemId) {
          try {
            const imgRes = await jellyfinRequest(serverAddress, apiKey,
              `/Items/${encodeURIComponent(imageItemId)}/Images/Primary?maxWidth=200&quality=90`,
              { headers: { Accept: 'image/*' }, fetchImpl: app.fetchImpl });
            const buffer = Buffer.from(await imgRes.arrayBuffer());
            const mimeType = (imgRes.headers && imgRes.headers.get && imgRes.headers.get('content-type')) || 'image/jpeg';
            imageUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
          } catch (imgErr) {
            app.log(`[Widget API] No image for ${item.Name}: ${imgErr.message}`);
          }
        }
        return {
          title: titleOf(item),
          timestamp: item.DateCreated || null,
          imageUrl,
        };
      }));
    } catch (error) {
      app.error('[Widget API] Error:', error.message);
      return [];
    }
  },

  _readOptions: readOptions,
};
