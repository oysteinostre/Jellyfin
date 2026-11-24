'use strict';

const { authHeaders, joinUrl } = require('../../lib/jellyfin');

module.exports = {
  async getRecentItems({ homey }) {
    homey.app.log('[Widget API] getRecentItems called.');

    const app = homey.app;
    const serverAddress = app.getServerAddress();
    const apiKey = app.getApiKey();

    if (!serverAddress || !apiKey) {
      homey.app.warn('[Widget API] Jellyfin configuration missing.');
      return [];
    }

    const limit = 5;
    // The API key goes in a header, so it is not written to logs or Jellyfin's access log.
    const jellyfinApiUrl = joinUrl(serverAddress, `/Items?IncludeItemTypes=Movie&SortBy=DateCreated&SortOrder=Descending&Limit=${limit}&Fields=DateCreated,ImageTags&Recursive=true`);

    homey.app.log(`[Widget API] Fetching items: ${jellyfinApiUrl}`);

    try {
      const fetch = (await import('node-fetch')).default;

      const response = await fetch(jellyfinApiUrl, {
        headers: {
          'Accept': 'application/json',
          ...authHeaders(apiKey),
        },
      });

      if (!response.ok) {
        homey.app.error(`[Widget API] Failed: ${response.status}`);
        return [];
      }

      const result = await response.json();
      const recentItems = result && result.Items ? result.Items : [];

      const widgetData = await Promise.all(recentItems.map(async (item) => {
        let imageBase64 = null;

        if (item.Id && item.ImageTags && item.ImageTags.Primary) {
          const imageUrl = joinUrl(serverAddress, `/Items/${item.Id}/Images/Primary?tag=${item.ImageTags.Primary}&maxWidth=200&quality=90`);

          try {
            const imgRes = await fetch(imageUrl, {
              headers: {
                'Accept': 'image/jpeg',
                ...authHeaders(apiKey),
              },
            });

            if (imgRes.ok) {
              const arrayBuffer = await imgRes.arrayBuffer();
              const buffer = Buffer.from(arrayBuffer);                
              const mimeType = imgRes.headers.get('content-type') || 'image/jpeg';
              const base64Image = buffer.toString('base64');
              imageBase64 = `data:${mimeType};base64,${base64Image}`;
            } else {
              homey.app.error(`[Widget API] Image fetch failed for ${item.Name}: ${imgRes.status}`);
            }
          } catch (imgErr) {
            homey.app.error(`[Widget API] Image error for ${item.Name}:`, imgErr);
          }
        }

        return {
          title: item.Name || 'Unknown Title',
          timestamp: item.DateCreated || null,
          imageUrl: imageBase64,
        };
      }));

      return widgetData;

    } catch (fetchError) {
      homey.app.error('[Widget API] Error:', fetchError);
      return [];
    }
  }
};
