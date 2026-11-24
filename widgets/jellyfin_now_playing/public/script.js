'use strict';

const REFRESH_MS = 10000;
const TICK_MS = 1000;

const IDLE_ICON = '<svg viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="np-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#aa5cc3"/><stop offset="1" stop-color="#00a4dc"/></linearGradient></defs><circle cx="16" cy="16" r="15" fill="url(#np-g)" opacity="0.9"/><path d="M13 10.5v11l9-5.5z" fill="#fff"/></svg>';

function formatTime(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return '';
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function onHomeyReady(Homey) {
  const container = document.getElementById('sessions');
  let sessions = [];
  let receivedAt = Date.now();

  // Tell Homey how tall the content is, including any padding on <body>,
  // so the bottom of the last card is never cut off.
  function resize() {
    if (typeof Homey.setHeight !== 'function') return;
    const style = window.getComputedStyle(document.body);
    const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    Homey.setHeight(Math.max(80, Math.ceil(container.getBoundingClientRect().height + padding)));
  }

  // Text can rewrap after fonts load or the widget changes width, so re-measure when the content resizes.
  if (typeof ResizeObserver === 'function') new ResizeObserver(resize).observe(container);

  function showEmpty(text, isError = false) {
    sessions = [];
    container.innerHTML = '';
    const box = el('div', isError ? 'empty error' : 'empty');
    box.innerHTML = IDLE_ICON;
    box.appendChild(el('span', null, text));
    container.appendChild(box);
    resize();
  }

  function statusLine(s) {
    const status = el('div', 'status');
    if (s.paused) {
      const icon = el('span', 'pause-icon');
      icon.appendChild(el('span'));
      icon.appendChild(el('span'));
      status.appendChild(icon);
      status.appendChild(el('span', null, 'Paused'));
    } else {
      const eq = el('span', 'eq');
      eq.appendChild(el('span'));
      eq.appendChild(el('span'));
      eq.appendChild(el('span'));
      status.appendChild(eq);
      status.appendChild(el('span', null, 'Now playing'));
    }
    return status;
  }

  function buildCard(s, index) {
    const card = el('div', s.paused ? 'card paused' : 'card');

    const bg = el('div', 'card-bg');
    if (s.imageUrl) bg.style.backgroundImage = `url("${s.imageUrl}")`;
    card.appendChild(bg);

    const body = el('div', 'card-body');

    const poster = el('img', s.itemType === 'Audio' ? 'poster square' : 'poster');
    poster.alt = '';
    if (s.imageUrl) poster.src = s.imageUrl;
    body.appendChild(poster);

    const info = el('div', 'info');
    info.appendChild(statusLine(s));
    info.appendChild(el('div', 'name', s.name || s.title));
    if (s.detail) info.appendChild(el('div', 'detail', s.detail));

    const who = el('div', 'who');
    if (s.userName) who.appendChild(el('span', 'avatar', s.userName.trim().charAt(0).toUpperCase()));
    who.appendChild(el('span', 'who-text', [s.userName, s.deviceName].filter(Boolean).join(' · ')));
    info.appendChild(who);

    if (s.durationSeconds) {
      const progress = el('div', 'progress');
      const bar = el('div', 'progress-bar');
      bar.dataset.index = index;
      progress.appendChild(bar);
      info.appendChild(progress);

      const times = el('div', 'times');
      const pos = el('span', 'pos');
      const left = el('span', 'left');
      pos.dataset.index = index;
      left.dataset.index = index;
      times.appendChild(pos);
      times.appendChild(left);
      info.appendChild(times);
    }

    body.appendChild(info);
    card.appendChild(body);
    return card;
  }

  // Moves the progress bars forward between refreshes so they don't jump every 10 seconds.
  function tick() {
    const elapsed = (Date.now() - receivedAt) / 1000;
    sessions.forEach((s, i) => {
      if (!s.durationSeconds) return;
      const position = Math.min(s.durationSeconds, (s.positionSeconds || 0) + (s.paused ? 0 : elapsed));
      const pct = (position / s.durationSeconds) * 100;
      const bar = container.querySelector(`.progress-bar[data-index="${i}"]`);
      const pos = container.querySelector(`.pos[data-index="${i}"]`);
      const left = container.querySelector(`.left[data-index="${i}"]`);
      if (bar) bar.style.width = `${pct}%`;
      if (pos) pos.textContent = formatTime(position);
      if (left) left.textContent = `-${formatTime(s.durationSeconds - position)}`;
    });
  }

  function render(data) {
    if (!data || !data.configured) {
      showEmpty('Add your Jellyfin server and API key in the app settings.');
      return;
    }
    if (!data.sessions.length) {
      showEmpty(data.filtered ? 'Nothing is playing for this user right now.' : 'Nothing is playing right now.');
      return;
    }
    sessions = data.sessions;
    receivedAt = Date.now();
    container.innerHTML = '';
    sessions.forEach((s, i) => container.appendChild(buildCard(s, i)));
    tick();
    resize();
  }

  // Passes the "Show playback for" setting to the widget API.
  function settingsQuery() {
    const settings = (typeof Homey.getSettings === 'function' && Homey.getSettings()) || {};
    const user = settings.user;
    const userId = user && (user.id || (user.data && user.data.id));
    return userId ? `?userId=${encodeURIComponent(userId)}` : '';
  }

  function refresh() {
    Homey.api('GET', `/now-playing${settingsQuery()}`, null)
      .then(render)
      .catch(err => showEmpty((err && err.message) || 'Could not reach Jellyfin.', true));
  }

  refresh();
  setInterval(refresh, REFRESH_MS);
  setInterval(tick, TICK_MS);
  Homey.ready({ height: 142 });
}
