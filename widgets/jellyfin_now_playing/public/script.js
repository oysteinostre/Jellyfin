'use strict';

const REFRESH_MS = 10000;

function formatTime(seconds) {
  if (seconds === null || seconds === undefined) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function onHomeyReady(Homey) {
  const container = document.getElementById('sessions');

  function placeholder(text, isError = false) {
    container.innerHTML = '';
    const div = document.createElement('div');
    div.className = isError ? 'placeholder-text error-text' : 'placeholder-text';
    div.textContent = text;
    container.appendChild(div);
  }

  function render(data) {
    if (!data || !data.configured) {
      placeholder('Add your Jellyfin server address and API key in the app settings.');
      return;
    }
    if (!data.sessions.length) {
      placeholder('Nothing is playing on Jellyfin.');
      return;
    }

    container.innerHTML = '';
    data.sessions.forEach((s) => {
      const row = document.createElement('div');
      row.className = 'session';

      const img = document.createElement('img');
      img.className = 'poster';
      img.alt = '';
      if (s.imageUrl) img.src = s.imageUrl;
      row.appendChild(img);

      const info = document.createElement('div');
      info.className = 'info';

      const title = document.createElement('div');
      title.className = 'title';
      title.textContent = s.title;
      if (s.paused) {
        const badge = document.createElement('span');
        badge.className = 'paused-badge';
        badge.textContent = 'Paused';
        title.appendChild(badge);
      }
      info.appendChild(title);

      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = [s.userName, s.deviceName].filter(Boolean).join(' · ');
      info.appendChild(meta);

      if (s.durationSeconds) {
        const pct = Math.min(100, Math.max(0, ((s.positionSeconds || 0) / s.durationSeconds) * 100));
        const progress = document.createElement('div');
        progress.className = 'progress';
        const bar = document.createElement('div');
        bar.className = 'progress-bar';
        bar.style.width = `${pct}%`;
        progress.appendChild(bar);
        info.appendChild(progress);

        const times = document.createElement('div');
        times.className = 'times';
        const pos = document.createElement('span');
        pos.textContent = formatTime(s.positionSeconds || 0);
        const dur = document.createElement('span');
        dur.textContent = formatTime(s.durationSeconds);
        times.appendChild(pos);
        times.appendChild(dur);
        info.appendChild(times);
      }

      row.appendChild(info);
      container.appendChild(row);
    });
  }

  function resize() {
    const height = Math.max(120, container.scrollHeight);
    if (typeof Homey.setHeight === 'function') Homey.setHeight(height);
  }

  function refresh() {
    Homey.api('GET', '/now-playing', null)
      .then(render)
      .catch(err => placeholder(`Error: ${(err && err.message) || 'Could not reach Jellyfin'}`, true))
      .finally(resize);
  }

  refresh();
  setInterval(refresh, REFRESH_MS);
  Homey.ready({ height: 120 });
}
