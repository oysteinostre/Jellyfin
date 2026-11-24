'use strict';

/**
 * Small helpers for talking to a Jellyfin server.
 *
 * The API key is sent in request headers rather than in the URL, so it does not
 * end up in Jellyfin's or a proxy's access logs. Both the current
 * `Authorization: MediaBrowser Token="..."` scheme and the older `X-Emby-Token`
 * header are sent, so this works on old and new Jellyfin versions alike.
 */

function authHeaders(apiKey) {
  return {
    'Authorization': `MediaBrowser Token="${apiKey}"`,
    'X-Emby-Token': apiKey,
  };
}

function joinUrl(serverAddress, path) {
  const base = serverAddress.endsWith('/') ? serverAddress.slice(0, -1) : serverAddress;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

async function getFetch() {
  return (await import('node-fetch')).default;
}

/**
 * Sends a request to Jellyfin and throws if the server does not answer with a 2xx status.
 * Returns the raw response so callers can read JSON, binary data or nothing at all.
 */
async function jellyfinRequest(serverAddress, apiKey, path, {
  method = 'GET', headers = {}, body, fetchImpl,
} = {}) {
  const fetch = fetchImpl || await getFetch();
  const options = {
    method,
    headers: { Accept: 'application/json', ...authHeaders(apiKey), ...headers },
  };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(joinUrl(serverAddress, path), options);
  if (!response.ok) {
    throw new Error(`Jellyfin answered ${response.status} ${response.statusText || ''} for ${method} ${path}`.trim());
  }
  return response;
}

/**
 * Client used by the "Start Jellyfin server task" card.
 */
class JellyfinApiClient {
  constructor(baseUrl, apiKey, fetchImpl) {
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
  }

  async getScheduledTasks() {
    const response = await jellyfinRequest(this.baseUrl, this.apiKey, '/ScheduledTasks', { fetchImpl: this.fetchImpl });
    return response.json();
  }

  async startScheduledTask(taskId) {
    // Autocomplete arguments arrive as { name, id } objects.
    const id = typeof taskId === 'object' && taskId.id ? taskId.id : taskId;
    await jellyfinRequest(this.baseUrl, this.apiKey, `/ScheduledTasks/Running/${encodeURIComponent(id)}`, {
      method: 'POST',
      fetchImpl: this.fetchImpl,
    });
    return true;
  }
}

module.exports = { authHeaders, joinUrl, jellyfinRequest, JellyfinApiClient };
