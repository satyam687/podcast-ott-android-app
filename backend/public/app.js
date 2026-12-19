const DEMO_ACCOUNTS = [
  { key: 'guest', label: 'Guest Mode', desc: 'Browse catalog & play free episodes', initial: 'G', email: null, password: null },
  { key: 'listener', label: 'Maya Patel (Free)', desc: 'Trial eligible · playlists & favourites', initial: 'M', email: 'listener@soundwave.ott', password: 'listen1234' },
  { key: 'vip', label: 'Arjun Rao (VIP)', desc: 'Active subscription · all locked audio unlocked', initial: 'A', email: 'vip@soundwave.ott', password: 'vip1234' },
  { key: 'admin', label: 'Studio Admin', desc: 'Analytics dashboard + publish/toggle episodes', initial: 'S', email: 'admin@soundwave.ott', password: 'admin1234' },
];

const CAT_COLORS = {
  technology: 'linear-gradient(135deg,#3730a3,#0284c7)',
  'true-crime': 'linear-gradient(135deg,#4c1d95,#be123c)',
  business: 'linear-gradient(135deg,#9a3412,#d97706)',
  wellness: 'linear-gradient(135deg,#065f46,#0d9488)',
  history: 'linear-gradient(135deg,#3f3f46,#78350f)',
};

const state = {
  accountKey: 'guest',
  token: null,
  user: null,
  entitlement: { status: 'GUEST', hasPremiumAccess: false, trialEligible: true },
  tab: 'home',
  prevView: 'home',
  libTab: 'playlists',
  searchQuery: '',
  searchTier: '',
  searchSort: 'newest',
  recentSearches: JSON.parse(localStorage.getItem('sw_recent_q') || '[]'),
  selectedCategory: '',
  homeData: null,
  shows: [],
  currentShowDetail: null,
  currentPlaylistDetail: null,
  favourites: { shows: [], episodes: [] },
  playlists: [],
  downloads: [],
  following: [],
  plans: [],
  selectedPlanId: 'all_access_monthly',
  // Audio player
  queue: [],
  currentEp: null,
  isPlaying: false,
  speed: 1,
  speeds: [0.75, 1, 1.25, 1.5, 2],
  sleepOptions: [0, 10, 300, 900, 1800],
  sleepIdx: 0,
  sleepTimerHandle: null,
  lastProgressSync: 0,
  pendingPlaylistEpId: null,
  offlineBlobs: new Map(), // in-session cached offline audio blobs
  analytics: null,
};

const el = (id) => document.getElementById(id);
const audioEl = el('audio-el');

function esc(s) {
  return String(s || '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function fmtSec(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtMin(sec) {
  return `${Math.max(1, Math.round((sec || 0) / 60))} min`;
}

let toastTimer = null;
function toast(msg) {
  const t = el('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

/* ==================== Navigation ==================== */
function setView(viewName, { title = 'SoundWave', sub = 'Audio OTT', showBack = false } = {}) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  el(`view-${viewName}`).classList.add('active');
  el('header-title').textContent = title;
  el('header-sub').textContent = sub;
  el('back-btn').classList.toggle('hidden', !showBack);
  if (['home', 'search', 'library', 'profile'].includes(viewName)) {
    state.tab = viewName;
    document.querySelectorAll('.nav-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === viewName));
  }
  el('app-main').scrollTop = 0;
}

function updateHeader() {
  const pill = el('plan-pill');
  const ent = state.entitlement;
  pill.className = 'plan-pill';
  if (ent.hasPremiumAccess) {
    pill.textContent = ent.isTrial ? 'TRIAL' : 'VIP';
    pill.classList.add('active');
  } else if (ent.status === 'EXPIRED' || ent.status === 'REVOKED') {
    pill.textContent = 'EXPIRED';
    pill.classList.add('expired');
  } else {
    pill.textContent = ent.status === 'GUEST' ? 'GUEST' : 'FREE';
  }
  const acc = DEMO_ACCOUNTS.find((a) => a.key === state.accountKey) || DEMO_ACCOUNTS[0];
  el('quick-switch-btn').textContent = acc.initial;
}

/* ==================== Data Loading ==================== */
async function refreshAll() {
  const [homeRes, showsRes, plansRes] = await Promise.all([
    api('/v1/home'),
    api('/v1/shows'),
    api('/v1/subscription/plans'),
  ]);
  if (homeRes.ok) {
    state.homeData = homeRes.data;
    state.entitlement = homeRes.data.entitlement;
  }
  if (showsRes.ok) state.shows = showsRes.data.shows || [];
  if (plansRes.ok) state.plans = plansRes.data.plans || [];

  if (state.token) {
    const [favRes, plRes, dlRes, flRes, meRes] = await Promise.all([
      api('/v1/favourites'),
      api('/v1/playlists'),
      api('/v1/downloads'),
      api('/v1/following'),
      api('/v1/me'),
    ]);
    if (meRes.ok) {
      state.user = meRes.data;
      state.entitlement = meRes.data.entitlement;
    }
    if (favRes.ok) state.favourites = favRes.data;
    if (plRes.ok) state.playlists = plRes.data.playlists || [];
    if (dlRes.ok) state.downloads = dlRes.data.downloads || [];
    if (flRes.ok) state.following = flRes.data.shows || [];
    if (state.user?.role === 'admin') {
      const an = await api('/v1/admin/analytics');
      if (an.ok) state.analytics = an.data.stats;
    } else {
      state.analytics = null;
    }
  } else {
    state.user = null;
    state.favourites = { shows: [], episodes: [] };
    state.playlists = [];
    state.downloads = [];
    state.following = [];
    state.analytics = null;
  }

  updateHeader();
  renderHome();
  renderSearch();
  renderLibrary();
  renderProfile();
  if (state.currentShowDetail) await openShow(state.currentShowDetail.show.id, false);
  if (state.currentPlaylistDetail) await openPlaylist(state.currentPlaylistDetail.id, false);
}

async function switchAccount(key) {
  const acc = DEMO_ACCOUNTS.find((a) => a.key === key);
  if (!acc) return;
  state.accountKey = key;
  if (!acc.email) {
    state.token = null;
    state.user = null;
    toast('Switched to Guest mode');
  } else {
    const res = await api('/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: acc.email, password: acc.password }),
    });
    if (res.ok) {
      state.token = res.data.accessToken;
      state.user = res.data.user;
      toast(`Signed in as ${res.data.user.displayName}`);
    } else {
      toast(res.data.message || 'Sign in failed');
    }
  }
  el('account-modal').classList.add('hidden');
  await refreshAll();
}

/* ==================== Episode Row Builder ==================== */
function makeEpisodeRow(ep, { extraRight = null } = {}) {
  const row = document.createElement('div');
  const isActive = state.currentEp?.id === ep.id;
  row.className = `ep-row${isActive ? ' playing' : ''}`;
  const badgeClass = ep.accessTier === 'FREE' ? 'badge-free' : ep.canPlay ? 'badge-unlocked' : 'badge-locked';
  const badgeText = ep.accessTier === 'FREE' ? 'FREE' : ep.canPlay ? 'UNLOCKED' : 'LOCKED';
  const pct = ep.durationSec > 0 ? Math.min(100, Math.round(((ep.positionSec || 0) / ep.durationSec) * 100)) : 0;
  const cover = ep.showCoverUrl || `/v1/covers/${encodeURIComponent(ep.showId)}.svg`;

  row.innerHTML = `
    <img class="ep-thumb" src="${esc(cover)}" alt="" />
    <div class="ep-body">
      <div class="ep-top">
        <span class="badge ${badgeClass}">${badgeText}</span>
        <span class="muted">${fmtMin(ep.durationSec)}</span>
      </div>
      <div class="ep-title">${esc(ep.title)}</div>
      <div class="ep-sub">${esc(ep.showTitle || '')}${ep.playCount ? ` · ${ep.playCount} plays` : ''}</div>
      ${pct > 0 ? `<div class="ep-bar"><div style="width:${pct}%"></div></div>` : ''}
    </div>
    <div class="ep-acts">
      <button class="ep-mini-btn fav-btn ${ep.isFavourite ? 'active' : ''}" title="Favourite">${ep.isFavourite ? '♥' : '♡'}</button>
      <button class="ep-mini-btn dl-btn" title="Download offline">↓</button>
      <button class="ep-mini-btn pl-btn" title="Add to playlist">+</button>
      <button class="ep-play-btn ${ep.canPlay ? '' : 'locked'}" title="${ep.canPlay ? 'Play' : 'Locked'}">${isActive && state.isPlaying ? '⏸' : ep.canPlay ? '▶' : '🔒'}</button>
    </div>
  `;

  row.querySelector('.ep-thumb').onclick = () => playEpisode(ep);
  row.querySelector('.ep-body').onclick = () => playEpisode(ep);
  row.querySelector('.ep-play-btn').onclick = () => playEpisode(ep);
  row.querySelector('.fav-btn').onclick = () => toggleFavourite('EPISODE', ep.id, ep.isFavourite);
  row.querySelector('.dl-btn').onclick = () => downloadEpisode(ep);
  row.querySelector('.pl-btn').onclick = () => openPlaylistPicker(ep.id);
  if (extraRight) row.querySelector('.ep-acts').prepend(extraRight);
  return row;
}

/* ==================== HOME ==================== */
function renderHome() {
  const root = el('view-home');
  const h = state.homeData;
  if (!h) {
    root.innerHTML = '<div class="empty-state">Loading shows...</div>';
    return;
  }
  root.innerHTML = '';

  // Featured Hero
  const hero = h.featuredShows[0];
  if (hero) {
    const heroEl = document.createElement('div');
    heroEl.className = 'hero-card';
    heroEl.innerHTML = `
      <img class="hero-cover" src="${esc(hero.coverUrl)}" alt="${esc(hero.title)}" />
      <div class="hero-body">
        <span class="badge badge-unlocked">FEATURED ORIGINAL</span>
        <h3>${esc(hero.title)}</h3>
        <p>${esc(hero.description)}</p>
        <div class="hero-actions">
          <button class="primary-btn" style="padding:7px 14px;font-size:12px;">Open Show</button>
          <button class="secondary-btn follow-hero-btn" style="padding:7px 12px;">${hero.isFollowing ? 'Following ✓' : '+ Follow'}</button>
        </div>
      </div>
    `;
    heroEl.onclick = (e) => {
      if (e.target.closest('.follow-hero-btn')) return;
      openShow(hero.id);
    };
    heroEl.querySelector('.follow-hero-btn').onclick = () => toggleFollow(hero.id, hero.isFollowing);
    root.appendChild(heroEl);
  }

  // Category chips
  const catScroll = document.createElement('div');
  catScroll.className = 'h-scroll';
  [{ slug: '', name: 'All' }, ...(h.categories || [])].forEach((c) => {
    const b = document.createElement('button');
    b.className = `chip ${state.selectedCategory === c.slug ? 'active' : ''}`;
    b.textContent = c.name;
    b.onclick = () => {
      state.selectedCategory = c.slug;
      renderHome();
    };
    catScroll.appendChild(b);
  });
  root.appendChild(catScroll);

  // Continue listening
  if (h.continueListening && h.continueListening.length) {
    const sec = document.createElement('div');
    sec.innerHTML = `<div class="section-head"><h2>Continue Listening</h2><span>Pick up where you left off</span></div>`;
    const list = document.createElement('div');
    list.className = 'ep-list';
    h.continueListening.forEach((ep) => list.appendChild(makeEpisodeRow(ep)));
    sec.appendChild(list);
    root.appendChild(sec);
  }

  // Trending Shows Carousel
  const filteredShows = state.selectedCategory
    ? state.shows.filter((s) => s.categories.includes(state.selectedCategory))
    : state.shows;
  const showSec = document.createElement('div');
  showSec.innerHTML = `<div class="section-head"><h2>Trending Shows</h2><span>${filteredShows.length} shows</span></div>`;
  const scroller = document.createElement('div');
  scroller.className = 'h-scroll';
  filteredShows.forEach((s) => {
    const c = document.createElement('div');
    c.className = 'show-card';
    c.innerHTML = `
      <img src="${esc(s.coverUrl)}" alt="${esc(s.title)}" />
      <div class="show-card-title">${esc(s.title)}</div>
      <div class="show-card-sub">${esc(s.host)} · ${s.episodeCount} ep</div>
    `;
    c.onclick = () => openShow(s.id);
    scroller.appendChild(c);
  });
  showSec.appendChild(scroller);
  root.appendChild(showSec);

  // Latest Episodes
  const latest = state.selectedCategory
    ? h.latestEpisodes.filter((ep) => filteredShows.some((s) => s.id === ep.showId))
    : h.latestEpisodes;
  const epSec = document.createElement('div');
  epSec.innerHTML = `<div class="section-head"><h2>Latest Episodes</h2><span>${latest.length} episodes</span></div>`;
  const epList = document.createElement('div');
  epList.className = 'ep-list';
  latest.forEach((ep) => epList.appendChild(makeEpisodeRow(ep)));
  epSec.appendChild(epList);
  root.appendChild(epSec);
}

/* ==================== SEARCH ==================== */
let searchDebounce = null;
async function renderSearch() {
  const root = el('view-search');
  if (!root.querySelector('.search-box')) {
    root.innerHTML = `
      <div class="search-box">
        <span>🔍</span>
        <input id="srch-input" type="search" placeholder="Search shows, hosts, episodes..." value="${esc(state.searchQuery)}" />
      </div>
      <div class="h-scroll" id="srch-filters"></div>
      <div id="srch-body"></div>
    `;
    root.querySelector('#srch-input').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => {
        if (state.searchQuery.trim().length > 2) {
          state.recentSearches = [state.searchQuery.trim(), ...state.recentSearches.filter((x) => x !== state.searchQuery.trim())].slice(0, 5);
          localStorage.setItem('sw_recent_q', JSON.stringify(state.recentSearches));
        }
        runSearch();
      }, 220);
    });
  }
  const filters = root.querySelector('#srch-filters');
  filters.innerHTML = '';
  [
    { label: 'All Tiers', k: 'tier', v: '' },
    { label: 'Free Only', k: 'tier', v: 'FREE' },
    { label: 'Locked Only', k: 'tier', v: 'LOCKED' },
    { label: 'Newest', k: 'sort', v: 'newest' },
    { label: 'Popular', k: 'sort', v: 'popular' },
  ].forEach((f) => {
    const b = document.createElement('button');
    const active = f.k === 'tier' ? state.searchTier === f.v : state.searchSort === f.v;
    b.className = `chip ${active ? 'active' : ''}`;
    b.textContent = f.label;
    b.onclick = () => {
      if (f.k === 'tier') state.searchTier = f.v;
      else state.searchSort = f.v;
      renderSearch();
    };
    filters.appendChild(b);
  });
  await runSearch();
}

async function runSearch() {
  const body = el('srch-body');
  if (!body) return;
  const q = state.searchQuery.trim();
  const params = new URLSearchParams({ q, tier: state.searchTier, sort: state.searchSort });
  const res = await api(`/v1/search?${params.toString()}`);
  body.innerHTML = '';

  if (!q && !state.searchTier && state.homeData?.categories) {
    const catSec = document.createElement('div');
    catSec.innerHTML = `<div class="section-head"><h2>Browse Categories</h2></div>`;
    const grid = document.createElement('div');
    grid.className = 'cat-grid';
    state.homeData.categories.forEach((c) => {
      const tile = document.createElement('button');
      tile.className = 'cat-tile';
      tile.style.background = CAT_COLORS[c.slug] || 'linear-gradient(135deg,#334155,#1e293b)';
      tile.textContent = c.name;
      tile.onclick = () => {
        state.selectedCategory = c.slug;
        setView('home');
        renderHome();
      };
      grid.appendChild(tile);
    });
    catSec.appendChild(grid);
    body.appendChild(catSec);

    if (state.recentSearches.length) {
      const rSec = document.createElement('div');
      rSec.style.marginTop = '14px';
      rSec.innerHTML = `<div class="section-head"><h2>Recent Searches</h2></div>`;
      const row = document.createElement('div');
      row.className = 'row-wrap';
      state.recentSearches.forEach((rq) => {
        const ch = document.createElement('button');
        ch.className = 'chip';
        ch.textContent = rq;
        ch.onclick = () => {
          state.searchQuery = rq;
          el('srch-input').value = rq;
          runSearch();
        };
        row.appendChild(ch);
      });
      rSec.appendChild(row);
      body.appendChild(rSec);
    }
  }

  const shows = res.data.shows || [];
  const eps = res.data.episodes || [];
  if (shows.length && q) {
    const sDiv = document.createElement('div');
    sDiv.style.marginTop = '12px';
    sDiv.innerHTML = `<div class="section-head"><h2>Shows</h2><span>${shows.length}</span></div>`;
    const grid = document.createElement('div');
    grid.className = 'show-grid';
    shows.forEach((s) => {
      const c = document.createElement('div');
      c.className = 'show-card';
      c.innerHTML = `<img src="${esc(s.coverUrl)}" alt="" /><div class="show-card-title">${esc(s.title)}</div><div class="show-card-sub">${esc(s.host)}</div>`;
      c.onclick = () => openShow(s.id);
      grid.appendChild(c);
    });
    sDiv.appendChild(grid);
    body.appendChild(sDiv);
  }

  const eDiv = document.createElement('div');
  eDiv.style.marginTop = '14px';
  eDiv.innerHTML = `<div class="section-head"><h2>Episodes</h2><span>${eps.length}</span></div>`;
  if (!eps.length) {
    eDiv.innerHTML += `<div class="empty-state">No matching episodes found.</div>`;
  } else {
    const list = document.createElement('div');
    list.className = 'ep-list';
    eps.forEach((ep) => list.appendChild(makeEpisodeRow(ep)));
    eDiv.appendChild(list);
  }
  body.appendChild(eDiv);
}

/* ==================== LIBRARY ==================== */
function renderLibrary() {
  const root = el('view-library');
  root.innerHTML = '';
  if (!state.token) {
    root.innerHTML = `
      <div class="empty-state">
        <strong>Sign in to sync your Library</strong><br/>
        Create playlists, save favourites, follow shows, and manage offline downloads.<br/><br/>
        <button class="primary-btn" id="lib-signin-btn">Switch to Demo Account</button>
      </div>
    `;
    root.querySelector('#lib-signin-btn').onclick = openAccountModal;
    return;
  }

  const seg = document.createElement('div');
  seg.className = 'seg-tabs';
  ['playlists', 'favourites', 'downloads', 'following'].forEach((t) => {
    const b = document.createElement('button');
    b.className = `seg-tab ${state.libTab === t ? 'active' : ''}`;
    b.textContent = t[0].toUpperCase() + t.slice(1);
    b.onclick = () => {
      state.libTab = t;
      renderLibrary();
    };
    seg.appendChild(b);
  });
  root.appendChild(seg);

  if (state.libTab === 'playlists') {
    const form = document.createElement('div');
    form.className = 'inline-form';
    form.innerHTML = `<input id="new-pl-name" type="text" placeholder="New playlist name..." /><button class="primary-btn" id="create-pl-btn">Create</button>`;
    form.querySelector('#create-pl-btn').onclick = async () => {
      const name = form.querySelector('#new-pl-name').value.trim();
      if (!name) return;
      const res = await api('/v1/playlists', { method: 'POST', body: JSON.stringify({ name }) });
      if (res.ok) {
        toast(`Created playlist "${name}"`);
        await refreshAll();
      }
    };
    root.appendChild(form);

    if (!state.playlists.length) {
      root.innerHTML += '<div class="empty-state">No playlists yet. Create one above!</div>';
    } else {
      const list = document.createElement('div');
      list.className = 'stack-sm';
      state.playlists.forEach((p) => {
        const card = document.createElement('div');
        card.className = 'panel-card row-between';
        card.style.cursor = 'pointer';
        card.innerHTML = `<div><strong>${esc(p.name)}</strong><div class="muted">${p.episodeCount} episodes</div></div><button class="danger-btn">Delete</button>`;
        card.onclick = (e) => {
          if (e.target.closest('.danger-btn')) return;
          openPlaylist(p.id);
        };
        card.querySelector('.danger-btn').onclick = async () => {
          await api(`/v1/playlists/${p.id}`, { method: 'DELETE' });
          toast('Playlist deleted');
          await refreshAll();
        };
        list.appendChild(card);
      });
      root.appendChild(list);
    }
  } else if (state.libTab === 'favourites') {
    const eps = state.favourites.episodes || [];
    if (!eps.length) {
      root.innerHTML += '<div class="empty-state">Tap ♥ on any episode to save it here.</div>';
    } else {
      const list = document.createElement('div');
      list.className = 'ep-list';
      eps.forEach((ep) => list.appendChild(makeEpisodeRow(ep)));
      root.appendChild(list);
    }
  } else if (state.libTab === 'downloads') {
    const dls = state.downloads || [];
    const totalMb = (dls.length * 14.2).toFixed(1);
    const header = document.createElement('div');
    header.className = 'panel-card row-between';
    header.innerHTML = `<div><strong>Offline Storage</strong><div class="muted">${dls.length} episode(s) · ~${totalMb} MB cached</div></div><span class="badge ${dls.some((d) => d.isLeaseExpired) ? 'badge-expired' : 'badge-free'}">${dls.some((d) => d.isLeaseExpired) ? 'LEASE EXPIRED' : 'LEASED OK'}</span>`;
    root.appendChild(header);

    if (!dls.length) {
      root.innerHTML += '<div class="empty-state">Tap ↓ on any episode to download for offline playback with lease protection.</div>';
    } else {
      const list = document.createElement('div');
      list.className = 'stack-sm';
      dls.forEach((d) => {
        const card = document.createElement('div');
        card.className = 'panel-card row-between';
        const statusBadge = d.accessTier === 'FREE'
          ? '<span class="badge badge-free">FREE · PERMANENT</span>'
          : d.isLeaseExpired
            ? '<span class="badge badge-expired">EXPIRED · RENEW</span>'
            : `<span class="badge badge-unlocked">ENCRYPTED · EXP ${new Date(d.leaseExpiresAt).toLocaleDateString()}</span>`;
        card.innerHTML = `
          <div style="min-width:0;flex:1">
            <div class="ep-title">${esc(d.title)}</div>
            <div class="ep-sub">${esc(d.showTitle)} · ${statusBadge}</div>
          </div>
          <div class="row-wrap">
            <button class="secondary-btn play-off-btn">${d.isLeaseExpired ? '🔒' : '▶'}</button>
            <button class="danger-btn del-dl-btn">✕</button>
          </div>
        `;
        card.querySelector('.play-off-btn').onclick = () => {
          if (d.isLeaseExpired && d.accessTier === 'LOCKED') {
            openPaywall();
            return;
          }
          playEpisode({ id: d.episodeId, title: d.title, showTitle: d.showTitle, showId: 'show-signal', durationSec: d.durationSec, accessTier: d.accessTier, canPlay: true }, true);
        };
        card.querySelector('.del-dl-btn').onclick = async () => {
          await api(`/v1/downloads/${d.episodeId}`, { method: 'DELETE' });
          state.offlineBlobs.delete(d.episodeId);
          toast('Download removed');
          await refreshAll();
        };
        list.appendChild(card);
      });
      root.appendChild(list);
    }
  } else if (state.libTab === 'following') {
    if (!state.following.length) {
      root.innerHTML += '<div class="empty-state">Follow a show to keep up with new episodes.</div>';
    } else {
      const grid = document.createElement('div');
      grid.className = 'show-grid';
      state.following.forEach((s) => {
        const c = document.createElement('div');
        c.className = 'show-card';
        c.innerHTML = `<img src="${esc(s.coverUrl)}" alt="" /><div class="show-card-title">${esc(s.title)}</div><div class="show-card-sub">${esc(s.host)}</div>`;
        c.onclick = () => openShow(s.id);
        grid.appendChild(c);
      });
      root.appendChild(grid);
    }
  }
}

/* ==================== SHOW & PLAYLIST DETAIL ==================== */
async function openShow(showId, push = true) {
  const res = await api(`/v1/shows/${showId}`);
  if (!res.ok) return;
  state.currentShowDetail = res.data;
  const { show, episodes } = res.data;
  if (push) state.prevView = state.tab;
  setView('show', { title: show.title, sub: show.host, showBack: true });

  const root = el('view-show');
  root.innerHTML = `
    <div class="hero-card" style="cursor:default">
      <img class="hero-cover" src="${esc(show.coverUrl)}" alt="" />
      <div class="hero-body">
        <span class="badge badge-unlocked">${show.episodeCount} EPISODES</span>
        <h3>${esc(show.title)}</h3>
        <p>${esc(show.description)}</p>
        <div class="hero-actions">
          <button class="primary-btn" id="sd-follow-btn" style="padding:7px 14px;font-size:12px;">${show.isFollowing ? 'Following ✓' : '+ Follow'}</button>
          <button class="secondary-btn" id="sd-fav-btn">${show.isFavourite ? '♥ Saved' : '♡ Save Show'}</button>
        </div>
      </div>
    </div>
    <div class="section-head"><h2>Episodes</h2><span>${show.lockedEpisodeCount} locked</span></div>
    <div class="ep-list" id="sd-ep-list"></div>
  `;
  root.querySelector('#sd-follow-btn').onclick = () => toggleFollow(show.id, show.isFollowing);
  root.querySelector('#sd-fav-btn').onclick = () => toggleFavourite('SHOW', show.id, show.isFavourite);
  const list = root.querySelector('#sd-ep-list');
  episodes.forEach((ep) => list.appendChild(makeEpisodeRow(ep)));
}

async function openPlaylist(playlistId, push = true) {
  const res = await api(`/v1/playlists/${playlistId}`);
  if (!res.ok) return;
  state.currentPlaylistDetail = res.data;
  if (push) state.prevView = 'library';
  setView('playlist', { title: res.data.name, sub: `${res.data.episodes.length} episodes`, showBack: true });

  const root = el('view-playlist');
  root.innerHTML = '';
  const eps = res.data.episodes;
  if (!eps.length) {
    root.innerHTML = '<div class="empty-state">Empty playlist. Tap + on any episode to add it here.</div>';
    return;
  }
  const list = document.createElement('div');
  list.className = 'ep-list';
  eps.forEach((ep, idx) => {
    const ctrl = document.createElement('div');
    ctrl.className = 'row-wrap';
    if (idx > 0) {
      const up = document.createElement('button');
      up.className = 'ep-mini-btn';
      up.textContent = '↑';
      up.onclick = () => reorderPlaylist(playlistId, eps, idx, idx - 1);
      ctrl.appendChild(up);
    }
    const rm = document.createElement('button');
    rm.className = 'ep-mini-btn';
    rm.textContent = '✕';
    rm.onclick = async () => {
      await api(`/v1/playlists/${playlistId}/items/${ep.id}`, { method: 'DELETE' });
      toast('Removed from playlist');
      await openPlaylist(playlistId, false);
    };
    ctrl.appendChild(rm);
    list.appendChild(makeEpisodeRow(ep, { extraRight: ctrl }));
  });
  root.appendChild(list);
}

async function reorderPlaylist(playlistId, eps, from, to) {
  const ids = eps.map((e) => e.id);
  const [moved] = ids.splice(from, 1);
  ids.splice(to, 0, moved);
  await api(`/v1/playlists/${playlistId}/reorder`, { method: 'PUT', body: JSON.stringify({ episodeIds: ids }) });
  await openPlaylist(playlistId, false);
}

/* ==================== PROFILE & ADMIN ==================== */
function renderProfile() {
  const root = el('view-profile');
  const ent = state.entitlement;
  root.innerHTML = '';

  const accCard = document.createElement('div');
  accCard.className = 'panel-card row-between';
  accCard.innerHTML = `
    <div>
      <strong>${esc(state.user ? state.user.displayName : 'Guest Listener')}</strong>
      <div class="muted">${esc(state.user ? state.user.email : 'Sign in to sync playlists & trials')}</div>
    </div>
    <button class="secondary-btn" id="prof-switch-btn">Switch</button>
  `;
  accCard.querySelector('#prof-switch-btn').onclick = openAccountModal;
  root.appendChild(accCard);

  const subCard = document.createElement('div');
  subCard.className = 'panel-card stack-sm';
  subCard.innerHTML = `
    <div class="row-between"><strong>Subscription Status</strong><span class="badge ${ent.hasPremiumAccess ? 'badge-unlocked' : ent.status === 'EXPIRED' ? 'badge-expired' : 'badge-free'}">${ent.status}</span></div>
    <div class="muted">
      Trial Eligible: <strong>${ent.trialEligible ? 'Yes' : 'No'}</strong> ·
      Auto-Renew: <strong>${ent.autoRenew ? 'On' : 'Off'}</strong>
      ${ent.currentPeriodEnd ? `<br/>Current Period Ends: <strong>${new Date(ent.currentPeriodEnd).toLocaleDateString()}</strong>` : ''}
    </div>
    ${!ent.hasPremiumAccess ? `<button class="primary-btn" id="prof-paywall-btn">${ent.trialEligible ? 'Start Free Trial' : 'Upgrade to All-Access'}</button>` : ''}
  `;
  subCard.querySelector('#prof-paywall-btn')?.addEventListener('click', openPaywall);
  root.appendChild(subCard);

  // Interactive RTDN Simulator for testing subscription transitions
  if (state.user && ['FREE_TRIAL', 'ACTIVE', 'GRACE_PERIOD', 'CANCELLED_PENDING_END', 'EXPIRED', 'REVOKED'].includes(ent.status)) {
    const sim = document.createElement('div');
    sim.className = 'panel-card stack-sm';
    sim.innerHTML = `
      <strong>RTDN Webhook Simulator (Dev Sandbox)</strong>
      <div class="muted">Test how backend access controls & offline leases respond immediately:</div>
      <div class="row-wrap">
        <button class="secondary-btn" data-sim="CANCEL">Cancel</button>
        <button class="secondary-btn" data-sim="GRACE">Grace Period</button>
        <button class="danger-btn" data-sim="EXPIRE">Expire Now</button>
        <button class="primary-btn" style="padding:7px 12px;font-size:12px;" data-sim="RENEW">Renew</button>
      </div>
    `;
    sim.querySelectorAll('[data-sim]').forEach((b) => {
      b.onclick = async () => {
        const res = await api('/v1/subscription/simulate-event', { method: 'POST', body: JSON.stringify({ action: b.dataset.sim }) });
        if (res.ok) toast(`Simulated RTDN: ${res.data.entitlement.status}`);
        await refreshAll();
      };
    });
    root.appendChild(sim);
  }

  // Studio Admin Console
  if (state.user?.role === 'admin' && state.analytics) {
    const s = state.analytics;
    const adminCard = document.createElement('div');
    adminCard.className = 'panel-card stack-sm';
    adminCard.innerHTML = `
      <strong>Studio Admin Analytics</strong>
      <div class="stats-grid">
        <div class="stat-box"><div class="stat-val">${s.totalPlays}</div><div class="stat-lbl">Total Plays</div></div>
        <div class="stat-box"><div class="stat-val">${s.activeSubscribers + s.trialUsers}</div><div class="stat-lbl">Active / Trial Subs</div></div>
        <div class="stat-box"><div class="stat-val">${s.freeEpisodes} / ${s.lockedEpisodes}</div><div class="stat-lbl">Free / Locked Eps</div></div>
        <div class="stat-box"><div class="stat-val">${s.downloads}</div><div class="stat-lbl">Offline Leases</div></div>
      </div>
      <strong style="margin-top:6px;">Publish New Episode</strong>
      <form class="stack-form" id="adm-form">
        <select id="adm-show">${state.shows.map((sh) => `<option value="${sh.id}">${esc(sh.title)}</option>`).join('')}</select>
        <input id="adm-title" type="text" placeholder="Episode title" required />
        <select id="adm-tier"><option value="FREE">FREE</option><option value="LOCKED">LOCKED</option></select>
        <button class="primary-btn" type="submit">Publish Episode</button>
      </form>
    `;
    adminCard.querySelector('#adm-form').onsubmit = async (e) => {
      e.preventDefault();
      const res = await api('/v1/admin/episodes', {
        method: 'POST',
        body: JSON.stringify({
          showId: adminCard.querySelector('#adm-show').value,
          title: adminCard.querySelector('#adm-title').value.trim(),
          accessTier: adminCard.querySelector('#adm-tier').value,
          durationSec: 1620,
          description: 'Published from mobile Studio Admin.',
        }),
      });
      if (res.ok) {
        toast(`Published "${res.data.episode.title}"`);
        adminCard.querySelector('#adm-title').value = '';
        await refreshAll();
      }
    };
    root.appendChild(adminCard);
  }
}

/* ==================== Actions ==================== */
async function toggleFavourite(entityType, entityId, isFav) {
  if (!state.token) { toast('Sign in to save favourites'); openAccountModal(); return; }
  if (isFav) {
    await api(`/v1/favourites/${entityType}/${entityId}`, { method: 'DELETE' });
    toast('Removed from favourites');
  } else {
    await api('/v1/favourites', { method: 'POST', body: JSON.stringify({ entityType, entityId }) });
    toast('Saved to favourites');
  }
  await refreshAll();
}

async function toggleFollow(showId, isFollowing) {
  if (!state.token) { toast('Sign in to follow shows'); openAccountModal(); return; }
  await api(`/v1/shows/${showId}/follow`, { method: isFollowing ? 'DELETE' : 'POST' });
  toast(isFollowing ? 'Unfollowed show' : 'Following show');
  await refreshAll();
}

async function downloadEpisode(ep) {
  if (!state.token) { toast('Sign in to download episodes'); openAccountModal(); return; }
  const res = await api(`/v1/episodes/${ep.id}/download-lease`, {
    method: 'POST',
    body: JSON.stringify({ deviceId: 'mobile-web-app' }),
  });
  if (!res.ok) {
    openPaywall();
    return;
  }
  // Cache real playable bytes locally in memory for offline test playback
  const audioRes = await fetch(res.data.downloadUrl).catch(() => null);
  if (audioRes && audioRes.ok) {
    state.offlineBlobs.set(ep.id, URL.createObjectURL(await audioRes.blob()));
  }
  toast(res.data.isEncrypted ? 'Downloaded (AES-256-GCM leased)' : 'Downloaded for offline listening');
  await refreshAll();
}

/* ==================== Audio Player ==================== */
async function playEpisode(ep, preferOffline = false) {
  let src = null;
  if (preferOffline && state.offlineBlobs.has(ep.id)) {
    src = state.offlineBlobs.get(ep.id);
  } else {
    const res = await api(`/v1/episodes/${ep.id}/stream-url`, { method: 'POST' });
    if (!res.ok) {
      openPaywall();
      return;
    }
    src = res.data.streamUrl;
  }

  state.currentEp = ep;
  if (!state.queue.some((q) => q.id === ep.id)) state.queue.push(ep);
  audioEl.src = src;
  audioEl.playbackRate = state.speed;
  await audioEl.play().catch(() => {});
  state.isPlaying = true;
  updatePlayerUI();
  renderHome();
  toast(`Playing: ${ep.title}`);
}

function updatePlayerUI() {
  const ep = state.currentEp;
  el('mini-player').classList.toggle('hidden', !ep);
  if (!ep) return;
  const cover = ep.showCoverUrl || `/v1/covers/${encodeURIComponent(ep.showId)}.svg`;
  el('mini-cover').src = cover;
  el('mini-title').textContent = ep.title;
  el('mini-show').textContent = ep.showTitle || 'SoundWave';
  el('mini-play-btn').textContent = state.isPlaying ? '⏸' : '▶';

  el('fp-cover').src = cover;
  el('fp-title').textContent = ep.title;
  el('fp-show').textContent = ep.showTitle || 'SoundWave';
  el('fp-play-btn').textContent = state.isPlaying ? '⏸' : '▶';
  el('fp-eq').classList.toggle('paused', !state.isPlaying);
  el('fp-badge').className = `badge ${ep.accessTier === 'FREE' ? 'badge-free' : 'badge-unlocked'}`;
  el('fp-badge').textContent = ep.accessTier === 'FREE' ? 'FREE' : 'UNLOCKED';
  el('fp-fav-btn').textContent = ep.isFavourite ? '♥' : '♡';
  el('fp-fav-btn').classList.toggle('active', Boolean(ep.isFavourite));
  el('fp-speed-btn').textContent = `${state.speed}x`;
  renderQueue();
}

function renderQueue() {
  const box = el('queue-list');
  box.innerHTML = '';
  state.queue.forEach((q, idx) => {
    const item = document.createElement('div');
    item.className = 'queue-item';
    item.innerHTML = `<span style="cursor:pointer;${q.id === state.currentEp?.id ? 'color:#c4b5fd;font-weight:700;' : ''}">${idx + 1}. ${esc(q.title)}</span><button class="text-btn">✕</button>`;
    item.querySelector('span').onclick = () => playEpisode(q);
    item.querySelector('button').onclick = () => {
      state.queue.splice(idx, 1);
      renderQueue();
    };
    box.appendChild(item);
  });
}

function playNext() {
  if (!state.queue.length || !state.currentEp) return;
  const idx = state.queue.findIndex((q) => q.id === state.currentEp.id);
  const next = state.queue[(idx + 1) % state.queue.length];
  if (next) playEpisode(next);
}

audioEl.addEventListener('timeupdate', () => {
  const cur = audioEl.currentTime || 0;
  const dur = audioEl.duration || 1;
  const pct = (cur / dur) * 100;
  el('mini-progress-fill').style.width = `${pct}%`;
  el('fp-slider').value = pct;
  el('fp-time-cur').textContent = fmtSec(cur);
  el('fp-time-tot').textContent = fmtSec(dur);

  // Sync progress periodically
  if (state.token && state.currentEp && Date.now() - state.lastProgressSync > 5000 && cur > 1) {
    state.lastProgressSync = Date.now();
    api(`/v1/episodes/${state.currentEp.id}/progress`, {
      method: 'PUT',
      body: JSON.stringify({ positionSec: Math.round(cur * 60), completed: false }),
    });
  }
});
audioEl.addEventListener('ended', () => {
  state.isPlaying = false;
  updatePlayerUI();
});

/* ==================== Paywall, Playlists & Account Modals ==================== */
function openPaywall() {
  const ent = state.entitlement;
  el('pw-title').textContent = ent.trialEligible ? 'Try All-Access Free' : 'Unlock Locked Episodes';
  el('pw-sub').textContent = ent.status === 'GUEST'
    ? 'Sign in first, then start your free trial in one tap.'
    : ent.trialEligible
      ? 'Free trial included for eligible accounts. Cancel anytime in Google Play.'
      : 'Resume instant access to every locked show and offline download.';
  const plansBox = el('pw-plans');
  plansBox.innerHTML = '';
  state.plans.forEach((p) => {
    const card = document.createElement('div');
    card.className = `plan-option ${state.selectedPlanId === p.id ? 'selected' : ''}`;
    const price = `$${(p.priceCents / 100).toFixed(2)}/${p.billingPeriod === 'P1Y' ? 'yr' : 'mo'}`;
    card.innerHTML = `<div><strong>${esc(p.name)}</strong><div class="muted">${p.trialDays > 0 ? `${p.trialDays}-day free trial, then ` : ''}${price}</div></div><span class="badge ${p.trialDays > 0 ? 'badge-free' : 'badge-unlocked'}">${p.trialDays > 0 ? 'TRIAL' : 'SAVE'}</span>`;
    card.onclick = () => { state.selectedPlanId = p.id; openPaywall(); };
    plansBox.appendChild(card);
  });
  const selPlan = state.plans.find((p) => p.id === state.selectedPlanId) || state.plans[0];
  el('pw-cta-btn').textContent = ent.status === 'GUEST'
    ? 'Sign In to Start Trial'
    : selPlan?.trialDays > 0
      ? `Start ${selPlan.trialDays}-Day Free Trial`
      : 'Subscribe Now';
  el('paywall-sheet').classList.remove('hidden');
}

function openPlaylistPicker(epId) {
  if (!state.token) { toast('Sign in to manage playlists'); openAccountModal(); return; }
  state.pendingPlaylistEpId = epId;
  const box = el('pl-picker-list');
  box.innerHTML = '';
  state.playlists.forEach((p) => {
    const btn = document.createElement('button');
    btn.className = 'secondary-btn full-w';
    btn.style.textAlign = 'left';
    btn.textContent = `${p.name} (${p.episodeCount} eps)`;
    btn.onclick = async () => {
      await api(`/v1/playlists/${p.id}/items`, { method: 'POST', body: JSON.stringify({ episodeId: epId }) });
      el('playlist-picker').classList.add('hidden');
      toast(`Added to "${p.name}"`);
      await refreshAll();
    };
    box.appendChild(btn);
  });
  el('playlist-picker').classList.remove('hidden');
}

function openAccountModal() {
  const box = el('account-options');
  box.innerHTML = '';
  DEMO_ACCOUNTS.forEach((a) => {
    const card = document.createElement('div');
    card.className = `plan-option ${state.accountKey === a.key ? 'selected' : ''}`;
    card.innerHTML = `<div><strong>${esc(a.label)}</strong><div class="muted">${esc(a.desc)}</div></div><span>${state.accountKey === a.key ? '✓' : '→'}</span>`;
    card.onclick = () => switchAccount(a.key);
    box.appendChild(card);
  });
  el('account-modal').classList.remove('hidden');
}

/* ==================== Event Wiring ==================== */
document.querySelectorAll('.nav-tab').forEach((b) => {
  b.onclick = () => {
    const t = b.dataset.tab;
    const titles = { home: ['SoundWave', 'Audio OTT'], search: ['Search', 'Shows & Episodes'], library: ['Library', 'Playlists & Offline'], profile: ['Profile', 'Account & Billing'] };
    setView(t, { title: titles[t][0], sub: titles[t][1], showBack: false });
  };
});

el('back-btn').onclick = () => {
  state.currentShowDetail = null;
  state.currentPlaylistDetail = null;
  setView(state.prevView || 'home');
};
el('quick-switch-btn').onclick = openAccountModal;
el('plan-pill').onclick = () => (state.entitlement.hasPremiumAccess ? setView('profile', { title: 'Profile', sub: 'Account & Billing' }) : openPaywall());
el('account-modal-close').onclick = () => el('account-modal').classList.add('hidden');
el('pw-close-btn').onclick = () => el('paywall-sheet').classList.add('hidden');
el('pw-cta-btn').onclick = async () => {
  if (!state.token) {
    el('paywall-sheet').classList.add('hidden');
    openAccountModal();
    return;
  }
  const tok = `sandbox_${state.user.id}_${Date.now()}`;
  const res = await api('/v1/subscription/verify-play-purchase', {
    method: 'POST',
    body: JSON.stringify({ planId: state.selectedPlanId, purchaseToken: tok, requestTrial: state.entitlement.trialEligible }),
  });
  el('paywall-sheet').classList.add('hidden');
  if (res.ok) {
    toast(res.data.entitlement.isTrial ? 'Free trial activated! Locked episodes unlocked.' : 'Subscription active!');
    await refreshAll();
  } else {
    toast(res.data.message || 'Purchase failed');
  }
};

el('pl-picker-close').onclick = () => el('playlist-picker').classList.add('hidden');
el('pl-picker-create').onclick = async () => {
  const name = el('pl-picker-new').value.trim();
  if (!name) return;
  const pl = await api('/v1/playlists', { method: 'POST', body: JSON.stringify({ name }) });
  if (pl.ok && state.pendingPlaylistEpId) {
    await api(`/v1/playlists/${pl.data.id}/items`, { method: 'POST', body: JSON.stringify({ episodeId: state.pendingPlaylistEpId }) });
    el('pl-picker-new').value = '';
    el('playlist-picker').classList.add('hidden');
    toast(`Created "${name}" & added episode`);
    await refreshAll();
  }
};

// Player controls
el('mini-open-btn').onclick = () => el('full-player').classList.remove('hidden');
el('fp-close-btn').onclick = () => el('full-player').classList.add('hidden');
const togglePlay = () => {
  if (!state.currentEp) return;
  if (audioEl.paused) { audioEl.play().catch(() => {}); state.isPlaying = true; }
  else { audioEl.pause(); state.isPlaying = false; }
  updatePlayerUI();
};
el('mini-play-btn').onclick = togglePlay;
el('fp-play-btn').onclick = togglePlay;
el('mini-next-btn').onclick = playNext;
el('fp-next-btn').onclick = playNext;
el('fp-prev-btn').onclick = () => { audioEl.currentTime = 0; };
el('fp-rew-btn').onclick = () => { audioEl.currentTime = Math.max(0, audioEl.currentTime - 1); };
el('fp-fwd-btn').onclick = () => { audioEl.currentTime = Math.min(audioEl.duration || 0, audioEl.currentTime + 1); };
el('fp-slider').oninput = (e) => {
  if (audioEl.duration) audioEl.currentTime = (Number(e.target.value) / 100) * audioEl.duration;
};
el('fp-speed-btn').onclick = () => {
  const idx = (state.speeds.indexOf(state.speed) + 1) % state.speeds.length;
  state.speed = state.speeds[idx];
  audioEl.playbackRate = state.speed;
  updatePlayerUI();
  toast(`Speed: ${state.speed}x`);
};
el('fp-sleep-btn').onclick = () => {
  clearTimeout(state.sleepTimerHandle);
  state.sleepIdx = (state.sleepIdx + 1) % state.sleepOptions.length;
  const secs = state.sleepOptions[state.sleepIdx];
  el('fp-sleep-btn').textContent = secs === 0 ? 'Sleep: Off' : `Sleep: ${secs < 60 ? `${secs}s` : `${secs / 60}m`}`;
  if (secs > 0) {
    state.sleepTimerHandle = setTimeout(() => {
      audioEl.pause();
      state.isPlaying = false;
      state.sleepIdx = 0;
      el('fp-sleep-btn').textContent = 'Sleep: Off';
      updatePlayerUI();
      toast('Sleep timer paused playback');
    }, secs * 1000);
  }
};
el('fp-dl-btn').onclick = () => state.currentEp && downloadEpisode(state.currentEp);
el('fp-pl-btn').onclick = () => state.currentEp && openPlaylistPicker(state.currentEp.id);
el('fp-fav-btn').onclick = () => state.currentEp && toggleFavourite('EPISODE', state.currentEp.id, state.currentEp.isFavourite);
el('fp-queue-btn').onclick = () => el('fp-queue-drawer').classList.toggle('hidden');
el('queue-clear-btn').onclick = () => el('fp-queue-drawer').classList.add('hidden');

// Desktop mobile frame toggle
el('toggle-frame-btn').onclick = () => {
  const isMobile = document.body.classList.toggle('mode-mobile');
  document.body.classList.toggle('mode-wide', !isMobile);
  el('toggle-frame-btn').textContent = isMobile ? 'Switch to Wide View' : 'Switch to Phone View';
};

refreshAll();
