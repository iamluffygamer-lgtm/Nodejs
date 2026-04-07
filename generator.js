/**
 * PlaylistBridge — Programmatic SEO Generator
 * ============================================
 * Ingests Firestore playlist export → outputs /playlist/{slug}.html
 *
 * Usage (Node.js):
 *   const { buildAll } = require('./generator');
 *   buildAll(playlistDocs, './dist');
 *
 * Usage (Browser):
 *   import { buildAll, renderSongPage } from './generator.js';
 */

'use strict';

// ─────────────────────────────────────────────
// SECTION 1 — DATA ENGINE
// ─────────────────────────────────────────────

/**
 * Normalize a raw song string to a canonical form.
 * "  Bohemian Rhapsody – Queen  " → "bohemian rhapsody – queen"
 */
function normalizeSong(raw) {
  return raw
    .replace(/['"]/g, '')          // strip quotes
    .replace(/\s*[-—]\s*/g, ' – ') // normalize dashes to en-dash with spaces
    .replace(/\s+/g, ' ')          // collapse whitespace
    .trim()
    .toLowerCase();
}

/**
 * Convert a normalized song name to a URL slug.
 * "bohemian rhapsody – queen" → "bohemian-rhapsody-queen"
 */
function toSlug(normalized) {
  return normalized
    .replace(/\s*–\s*/g, '-')      // en-dash → hyphen
    .replace(/[^a-z0-9\s-]/g, '') // strip special chars
    .replace(/\s+/g, '-')          // spaces → hyphens
    .replace(/-+/g, '-')           // collapse hyphens
    .replace(/^-|-$/g, '');        // trim edge hyphens
}

/**
 * Display-friendly title-case for a normalized song.
 * "bohemian rhapsody – queen" → "Bohemian Rhapsody – Queen"
 */
function toDisplayTitle(normalized) {
  const SMALL = new Set(['a','an','the','and','but','or','for','nor',
                         'on','at','to','by','in','of','up','as']);
  return normalized
    .split(' ')
    .map((w, i) => {
      if (w === '–') return '–';
      return (i === 0 || !SMALL.has(w)) ? w[0].toUpperCase() + w.slice(1) : w;
    })
    .join(' ');
}

/**
 * Parse the `songs` field which may be:
 *   - Array<string>
 *   - JSON stringified array
 *   - Plain comma-separated string
 */
function parseSongsField(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try { return JSON.parse(trimmed); } catch (_) {}
    }
    return trimmed.split(',').map(s => s.trim()).filter(Boolean);
  }
  return [];
}

/**
 * Core data engine.
 * @param {Array} docs  — Firestore playlist documents
 * @param {number} minFreq — min occurrences to generate a page (default 3)
 * @returns {Map<slug, SongData>}
 */
function buildSongIndex(docs, minFreq = 3) {
  // freq[normalized] = count
  const freq = new Map();
  // playlists[normalized] = [ { id, platform, songs[], createdAt } ]
  const songPlaylists = new Map();
  // coOccurrence[normalized][normalized] = count
  const coOccurrence = new Map();

  docs.forEach((doc, docIdx) => {
    const rawSongs = parseSongsField(doc.songs);
    const normalized = rawSongs
      .map(s => normalizeSong(String(s)))
      .filter(s => s.length > 1);

    // deduplicate within this playlist
    const unique = [...new Set(normalized)];

    unique.forEach(song => {
      freq.set(song, (freq.get(song) || 0) + 1);

      if (!songPlaylists.has(song)) songPlaylists.set(song, []);
      songPlaylists.get(song).push({
        id: doc.id || `playlist-${docIdx}`,
        platform: doc.platform || 'unknown',
        createdAt: doc.createdAt || null,
        songs: unique,          // normalized songs in this playlist
      });
    });

    // co-occurrence (only within a playlist)
    unique.forEach(a => {
      if (!coOccurrence.has(a)) coOccurrence.set(a, new Map());
      unique.forEach(b => {
        if (a === b) return;
        coOccurrence.get(a).set(b, (coOccurrence.get(a).get(b) || 0) + 1);
      });
    });
  });

  // Build final SongData map (only songs meeting minFreq)
  const index = new Map();

  for (const [norm, count] of freq.entries()) {
    if (count < minFreq) continue;

    const slug = toSlug(norm);
    const title = toDisplayTitle(norm);

    // Top 5 playlists, each with 5-song preview
    const playlists = (songPlaylists.get(norm) || [])
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .slice(0, 5)
      .map(p => ({
        id: p.id,
        platform: p.platform,
        preview: p.songs
          .filter(s => s !== norm)
          .slice(0, 4)
          .map(toDisplayTitle)
          .concat([title]) // always include the target song
          .slice(0, 5),
        allSongs: p.songs.map(toDisplayTitle),
      }));

    // Top 5 related songs by co-occurrence (must also pass minFreq)
    const related = [...(coOccurrence.get(norm) || new Map()).entries()]
      .filter(([s]) => (freq.get(s) || 0) >= minFreq)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([s]) => ({
        title: toDisplayTitle(s),
        slug: toSlug(s),
        count: freq.get(s),
      }));

    index.set(slug, { title, slug, norm, count, playlists, related });
  }

  return index;
}


// ─────────────────────────────────────────────
// SECTION 2 — CONTENT VARIANTS
// ─────────────────────────────────────────────

/**
 * Per-song content paragraph.
 * Uses deterministic seeding from the slug so output is stable across runs.
 */
const CONTENT_TEMPLATES = [
  (song, count) =>
    `<strong>${song}</strong> has earned a permanent spot in curated playlists across every major streaming platform — appearing in ${count} separate collections on PlaylistBridge alone. It resonates with listeners during late-night drives, deep focus sessions, and those moments when only the right track will do. Whether you discovered it through a friend's recommendation or a viral moment online, this song keeps showing up for a reason.`,

  (song, count) =>
    `There's something about <strong>${song}</strong> that refuses to stay in one genre box. Across the ${count} playlists that feature it here, you'll find it sitting comfortably alongside indie anthems, electronic textures, and stripped-back acoustic cuts. That range is exactly what makes it such a dependable playlist anchor — it adapts to the mood rather than defining it.`,

  (song, count) =>
    `Playlist curators clearly agree: <strong>${song}</strong> belongs everywhere. With ${count} independent playlists featuring it on this platform, it's become one of those tracks that signals a curator knows what they're doing. The song carries emotional weight without being heavy-handed — perfect for workout playlists, study sessions, and everything in between.`,

  (song, count) =>
    `<strong>${song}</strong> has a way of landing at exactly the right moment in a playlist. Featured across ${count} curated collections here, it consistently appears as either an opener or a mid-set peak — the kind of track that shifts the energy without breaking the flow. Its crossover appeal is undeniable, bridging audiences who might otherwise never share a playlist.`,

  (song, count) =>
    `With ${count} playlist appearances on PlaylistBridge, <strong>${song}</strong> represents the kind of music that defines a generation of listeners. It hits differently depending on the context — anthemic in a crowd, intimate on headphones — which is why curators keep reaching for it. Add it to your next playlist and you'll immediately understand why the count keeps climbing.`,
];

function getContentTemplate(slug) {
  // deterministic selection based on slug hash
  let hash = 0;
  for (const ch of slug) hash = (hash * 31 + ch.charCodeAt(0)) & 0xffffffff;
  return CONTENT_TEMPLATES[Math.abs(hash) % CONTENT_TEMPLATES.length];
}

const FAQ_POOL = [
  (song) => ({
    q: `How do I play the ${song} playlist?`,
    a: `Open PlaylistBridge, paste any playlist containing ${song}, and click Play. No account needed — playback starts immediately.`,
  }),
  (song) => ({
    q: `Do I need a Spotify account to listen?`,
    a: `No. PlaylistBridge works across Spotify, YouTube, and YouTube Music without requiring you to log in to any service.`,
  }),
  (song) => ({
    q: `Can I listen to ${song} without logging in?`,
    a: `Yes — that's the whole point of PlaylistBridge. Paste the playlist URL and hit play. Zero login friction.`,
  }),
  (song) => ({
    q: `Why does ${song} appear in so many playlists?`,
    a: `Its genre-crossing appeal and emotional range make it a natural fit for everything from study playlists to hype sets. Curators keep adding it because it works.`,
  }),
  (song) => ({
    q: `Can I save this playlist to listen later?`,
    a: `Yes. Click any Play button and PlaylistBridge saves the tracklist locally on your device. Reopen the site to resume from where you left off.`,
  }),
  (song) => ({
    q: `Is PlaylistBridge free to use?`,
    a: `Completely free. No subscription, no account, no ads — just instant playlist playback.`,
  }),
];

function getFaqs(song, slug) {
  let hash = 0;
  for (const ch of slug) hash = (hash * 17 + ch.charCodeAt(0)) & 0xffffffff;
  const start = Math.abs(hash) % (FAQ_POOL.length - 3);
  return FAQ_POOL.slice(start, start + 4).map(fn => fn(song));
}

// ─────────────────────────────────────────────
// SECTION 3 — PAGE RENDERER
// ─────────────────────────────────────────────

const PLATFORM_ICONS = {
  spotify:  '🎵',
  youtube:  '▶',
  yt_music: '🎧',
  unknown:  '♪',
};

function platformLabel(p) {
  return { spotify: 'Spotify', youtube: 'YouTube', yt_music: 'YT Music', unknown: 'Playlist' }[p] || 'Playlist';
}

/**
 * Render a complete SEO page for one song.
 * @param {Object} songData — from buildSongIndex
 * @returns {string} full HTML document
 */
function renderSongPage(songData) {
  const { title, slug, count, playlists, related } = songData;

  const canonicalUrl = `https://playlistbridge.app/playlist/${slug}.html`;
  const description = `Play ${title} instantly — found in ${count} playlists on PlaylistBridge. No login required. Works with Spotify, YouTube & YouTube Music.`;

  const faqs = getFaqs(title, slug);
  const contentPara = getContentTemplate(slug)(title, count);

  // JSON-LD: MusicPlaylist
  const musicPlaylistLD = {
    '@context': 'https://schema.org',
    '@type': 'MusicPlaylist',
    name: `${title} Playlist`,
    description,
    url: canonicalUrl,
    numTracks: count,
    track: playlists.slice(0, 1).flatMap(p =>
      p.preview.map((t, i) => ({
        '@type': 'MusicRecording',
        position: i + 1,
        name: t,
      }))
    ),
  };

  // JSON-LD: FAQPage
  const faqLD = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map(f => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  };

  // Playlist cards HTML
  const playlistCards = playlists.map((p, i) => {
    const songsJSON = JSON.stringify(p.allSongs);
    const icon = PLATFORM_ICONS[p.platform] || '♪';
    const label = platformLabel(p.platform);
    return `
      <div class="playlist-card" data-songs='${songsJSON.replace(/'/g, '&#39;')}'>
        <div class="card-header">
          <span class="platform-badge platform-${p.platform}">${icon} ${label}</span>
          <span class="track-count">${p.allSongs.length} tracks</span>
        </div>
        <ul class="song-preview">
          ${p.preview.map((s, si) =>
            `<li class="${s === title ? 'highlight' : ''}">${si + 1}. ${escHtml(s)}</li>`
          ).join('')}
          ${p.allSongs.length > 5 ? `<li class="more-tracks">+${p.allSongs.length - 5} more tracks…</li>` : ''}
        </ul>
        <button class="play-btn" onclick="loadPlaylist(this)" data-songs='${songsJSON.replace(/'/g, '&#39;')}'>
          ▶ Play This Playlist
        </button>
      </div>`;
  }).join('');

  // Related songs HTML
  const relatedLinks = related.length
    ? related.map(r =>
        `<a class="related-tag" href="/playlist/${r.slug}.html">${escHtml(r.title)} <span class="rel-count">${r.count}×</span></a>`
      ).join('')
    : '<p class="no-related">Explore more playlists on the homepage.</p>';

  // FAQ HTML
  const faqHTML = faqs.map((f, i) => `
    <details class="faq-item" ${i === 0 ? 'open' : ''}>
      <summary>${escHtml(f.q)}</summary>
      <p>${escHtml(f.a)}</p>
    </details>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escHtml(title)} Playlist (Play Instantly, No Login) | PlaylistBridge</title>
  <meta name="description" content="${escHtml(description)}">
  <link rel="canonical" href="${canonicalUrl}">

  <!-- Open Graph -->
  <meta property="og:type" content="music.playlist">
  <meta property="og:title" content="${escHtml(title)} Playlist – Play Instantly | PlaylistBridge">
  <meta property="og:description" content="${escHtml(description)}">
  <meta property="og:url" content="${canonicalUrl}">
  <meta property="og:site_name" content="PlaylistBridge">

  <!-- Twitter Card -->
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${escHtml(title)} Playlist – Play Instantly">
  <meta name="twitter:description" content="${escHtml(description)}">

  <!-- JSON-LD: MusicPlaylist -->
  <script type="application/ld+json">${JSON.stringify(musicPlaylistLD, null, 2)}</script>
  <!-- JSON-LD: FAQPage -->
  <script type="application/ld+json">${JSON.stringify(faqLD, null, 2)}</script>

  <style>
    /* ── Reset & Tokens ───────────────────────────────────────── */
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    :root {
      --bg:           #0a0a0f;
      --surface:      #111118;
      --surface2:     #1a1a26;
      --border:       rgba(255,255,255,0.07);
      --accent:       #6c63ff;
      --accent2:      #ff6584;
      --text:         #e8e8f0;
      --text-muted:   #7a7a94;
      --green:        #1db954;
      --red:          #ff4757;
      --yt:           #ff0000;
      --radius:       14px;
      --radius-sm:    8px;
      --shadow:       0 8px 32px rgba(0,0,0,0.5);
      --shadow-card:  0 4px 20px rgba(0,0,0,0.4);
      --font-display: 'DM Serif Display', Georgia, serif;
      --font-body:    'DM Sans', system-ui, sans-serif;
      --font-mono:    'JetBrains Mono', monospace;
      --max-w:        900px;
      --grad:         linear-gradient(135deg, #1a1a3e 0%, #0f0f1e 50%, #1a0f2e 100%);
    }

    @import url('https://fonts.googleapis.com/css2?family=DM+Serif+Display&family=DM+Sans:wght@300;400;500;600&family=JetBrains+Mono:wght@400;500&display=swap');

    html { scroll-behavior: smooth; }

    body {
      background: var(--bg);
      color: var(--text);
      font-family: var(--font-body);
      font-size: 16px;
      line-height: 1.6;
      min-height: 100vh;
    }

    /* ── Layout ───────────────────────────────────────────────── */
    .container { max-width: var(--max-w); margin: 0 auto; padding: 0 20px; }

    /* ── Snippet bait (above fold) ────────────────────────────── */
    .snippet-answer {
      background: var(--surface);
      border-left: 3px solid var(--accent);
      border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
      padding: 14px 18px;
      margin: 20px 0;
      font-size: 0.95rem;
      color: var(--text);
    }
    .snippet-answer strong { color: var(--accent); }

    /* ── Navigation ───────────────────────────────────────────── */
    nav {
      background: rgba(10,10,15,0.9);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
      position: sticky;
      top: 0;
      z-index: 100;
      padding: 14px 0;
    }
    nav .nav-inner {
      max-width: var(--max-w);
      margin: 0 auto;
      padding: 0 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .nav-logo {
      font-family: var(--font-mono);
      font-size: 1.1rem;
      color: var(--accent);
      text-decoration: none;
      letter-spacing: -0.5px;
    }
    .nav-logo span { color: var(--accent2); }
    .nav-cta {
      background: var(--accent);
      color: #fff;
      border: none;
      padding: 8px 18px;
      border-radius: 999px;
      font-size: 0.85rem;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
      transition: opacity 0.2s, transform 0.2s;
    }
    .nav-cta:hover { opacity: 0.85; transform: translateY(-1px); }

    /* ── Hero ─────────────────────────────────────────────────── */
    .hero {
      background: var(--grad);
      padding: 64px 0 48px;
      position: relative;
      overflow: hidden;
    }
    .hero::before {
      content: '';
      position: absolute;
      inset: 0;
      background: radial-gradient(ellipse at 30% 50%, rgba(108,99,255,0.15) 0%, transparent 60%),
                  radial-gradient(ellipse at 70% 20%, rgba(255,101,132,0.1) 0%, transparent 50%);
      pointer-events: none;
    }
    .hero-eyebrow {
      font-size: 0.78rem;
      font-family: var(--font-mono);
      color: var(--accent);
      letter-spacing: 1.5px;
      text-transform: uppercase;
      margin-bottom: 12px;
    }
    .hero h1 {
      font-family: var(--font-display);
      font-size: clamp(2rem, 5vw, 3.2rem);
      line-height: 1.15;
      color: #fff;
      margin-bottom: 16px;
    }
    .hero-sub {
      font-size: 1rem;
      color: var(--text-muted);
      display: flex;
      align-items: center;
      gap: 16px;
      flex-wrap: wrap;
    }
    .count-pill {
      background: rgba(108,99,255,0.2);
      border: 1px solid rgba(108,99,255,0.4);
      color: #a89dff;
      padding: 4px 12px;
      border-radius: 999px;
      font-size: 0.82rem;
      font-family: var(--font-mono);
    }

    /* ── Section labels ───────────────────────────────────────── */
    .section { padding: 48px 0; }
    .section + .section { border-top: 1px solid var(--border); }
    .section-label {
      font-family: var(--font-mono);
      font-size: 0.72rem;
      letter-spacing: 2px;
      text-transform: uppercase;
      color: var(--text-muted);
      margin-bottom: 8px;
    }
    .section-title {
      font-family: var(--font-display);
      font-size: 1.6rem;
      color: var(--text);
      margin-bottom: 28px;
    }

    /* ── Playlist container (premium) ─────────────────────────── */
    .playlists-wrap {
      background: linear-gradient(135deg, #141428 0%, #1c1030 50%, #141428 100%);
      border: 1px solid rgba(108,99,255,0.2);
      border-radius: 20px;
      padding: 32px;
      box-shadow: var(--shadow), 0 0 0 1px rgba(108,99,255,0.05) inset;
      position: relative;
      overflow: hidden;
    }
    .playlists-wrap::before {
      content: '';
      position: absolute;
      top: -80px; right: -80px;
      width: 240px; height: 240px;
      background: radial-gradient(circle, rgba(108,99,255,0.12) 0%, transparent 70%);
      pointer-events: none;
    }
    .playlists-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 16px;
    }
    .playlist-card {
      background: var(--surface2);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px;
      box-shadow: var(--shadow-card);
      display: flex;
      flex-direction: column;
      gap: 14px;
      transition: transform 0.2s, border-color 0.2s, box-shadow 0.2s;
    }
    .playlist-card:hover {
      transform: translateY(-3px);
      border-color: rgba(108,99,255,0.35);
      box-shadow: 0 8px 32px rgba(108,99,255,0.15);
    }
    .card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .platform-badge {
      font-size: 0.78rem;
      font-weight: 600;
      padding: 3px 10px;
      border-radius: 999px;
    }
    .platform-spotify  { background: rgba(29,185,84,0.15);  color: var(--green); border: 1px solid rgba(29,185,84,0.3); }
    .platform-youtube  { background: rgba(255,0,0,0.12);    color: #ff6666;      border: 1px solid rgba(255,0,0,0.25); }
    .platform-yt_music { background: rgba(255,100,0,0.12);  color: #ff9966;      border: 1px solid rgba(255,100,0,0.25); }
    .platform-unknown  { background: rgba(255,255,255,0.05); color: var(--text-muted); border: 1px solid var(--border); }
    .track-count {
      font-size: 0.75rem;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }
    .song-preview {
      list-style: none;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .song-preview li {
      font-size: 0.85rem;
      color: var(--text-muted);
      padding: 5px 8px;
      border-radius: var(--radius-sm);
      transition: background 0.15s;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .song-preview li.highlight {
      background: rgba(108,99,255,0.15);
      color: #c4beff;
      font-weight: 500;
    }
    .song-preview li.more-tracks {
      color: var(--text-muted);
      font-style: italic;
      font-size: 0.78rem;
    }
    .play-btn {
      background: linear-gradient(135deg, var(--accent) 0%, #8b5cf6 100%);
      color: #fff;
      border: none;
      border-radius: var(--radius-sm);
      padding: 10px 18px;
      font-size: 0.88rem;
      font-weight: 600;
      cursor: pointer;
      width: 100%;
      transition: opacity 0.2s, transform 0.15s;
      letter-spacing: 0.3px;
      margin-top: auto;
    }
    .play-btn:hover  { opacity: 0.9; transform: translateY(-1px); }
    .play-btn:active { transform: translateY(0) scale(0.98); }

    /* ── Mini player ──────────────────────────────────────────── */
    .mini-player {
      position: fixed;
      bottom: 0; left: 0; right: 0;
      background: rgba(17,17,24,0.97);
      backdrop-filter: blur(20px);
      border-top: 1px solid var(--border);
      padding: 14px 20px;
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      z-index: 200;
      animation: slideUp 0.3s ease;
    }
    @keyframes slideUp {
      from { transform: translateY(100%); opacity: 0; }
      to   { transform: translateY(0);   opacity: 1; }
    }
    .mini-player.active { display: flex; }
    .player-track { font-size: 0.85rem; color: var(--text); }
    .player-track strong { display: block; font-size: 0.95rem; }
    .player-track span { color: var(--text-muted); font-size: 0.78rem; }
    .player-controls { display: flex; gap: 10px; align-items: center; }
    .player-controls button {
      background: none;
      border: 1px solid var(--border);
      color: var(--text);
      border-radius: 999px;
      padding: 6px 14px;
      cursor: pointer;
      font-size: 0.8rem;
      transition: background 0.15s;
    }
    .player-controls button:hover { background: var(--surface2); }
    .player-controls .open-btn {
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
      font-weight: 600;
    }

    /* ── Content section ──────────────────────────────────────── */
    .content-body {
      font-size: 0.97rem;
      line-height: 1.8;
      color: var(--text);
      max-width: 680px;
    }
    .content-body strong { color: #c4beff; }

    /* ── Related songs ────────────────────────────────────────── */
    .related-grid {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
    }
    .related-tag {
      background: var(--surface2);
      border: 1px solid var(--border);
      color: var(--text);
      text-decoration: none;
      padding: 8px 16px;
      border-radius: 999px;
      font-size: 0.85rem;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: border-color 0.2s, background 0.2s;
    }
    .related-tag:hover { border-color: var(--accent); background: rgba(108,99,255,0.1); }
    .rel-count {
      font-family: var(--font-mono);
      font-size: 0.72rem;
      color: var(--accent);
    }

    /* ── FAQ ──────────────────────────────────────────────────── */
    .faq-item {
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      overflow: hidden;
      margin-bottom: 10px;
      transition: border-color 0.2s;
    }
    .faq-item[open] { border-color: rgba(108,99,255,0.3); }
    .faq-item summary {
      padding: 14px 18px;
      cursor: pointer;
      font-weight: 500;
      font-size: 0.95rem;
      background: var(--surface);
      list-style: none;
      display: flex;
      justify-content: space-between;
      align-items: center;
      user-select: none;
    }
    .faq-item summary::after {
      content: '+';
      font-size: 1.2rem;
      color: var(--accent);
      transition: transform 0.2s;
      flex-shrink: 0;
    }
    .faq-item[open] summary::after { transform: rotate(45deg); }
    .faq-item p {
      padding: 14px 18px;
      font-size: 0.9rem;
      color: var(--text-muted);
      background: var(--surface2);
      line-height: 1.7;
    }

    /* ── CTA block ────────────────────────────────────────────── */
    .cta-block {
      background: linear-gradient(135deg, rgba(108,99,255,0.15) 0%, rgba(255,101,132,0.1) 100%);
      border: 1px solid rgba(108,99,255,0.25);
      border-radius: 20px;
      padding: 40px 32px;
      text-align: center;
    }
    .cta-block h2 {
      font-family: var(--font-display);
      font-size: 1.8rem;
      margin-bottom: 10px;
    }
    .cta-block p { color: var(--text-muted); margin-bottom: 24px; }
    .cta-main-btn {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      background: linear-gradient(135deg, var(--accent) 0%, #8b5cf6 100%);
      color: #fff;
      text-decoration: none;
      padding: 14px 32px;
      border-radius: 999px;
      font-weight: 600;
      font-size: 1rem;
      transition: opacity 0.2s, transform 0.2s;
      box-shadow: 0 4px 20px rgba(108,99,255,0.4);
    }
    .cta-main-btn:hover { opacity: 0.9; transform: translateY(-2px); }

    /* ── Footer ───────────────────────────────────────────────── */
    footer {
      padding: 32px 0;
      border-top: 1px solid var(--border);
      text-align: center;
      color: var(--text-muted);
      font-size: 0.82rem;
    }
    footer a { color: var(--text-muted); text-decoration: underline; }

    /* ── Mobile ───────────────────────────────────────────────── */
    @media (max-width: 600px) {
      .hero { padding: 40px 0 32px; }
      .playlists-wrap { padding: 20px 16px; }
      .playlists-grid { grid-template-columns: 1fr; }
      .cta-block { padding: 28px 20px; }
      .mini-player { flex-direction: column; align-items: flex-start; gap: 10px; }
    }
  </style>
</head>
<body>

<!-- ── SNIPPET BAIT (above fold, crawlable) ────────────── -->
<div class="snippet-answer" role="note">
  <strong>Quick answer:</strong> To play <strong>${escHtml(title)}</strong>, open PlaylistBridge, paste any playlist containing this track, and click play. Songs start instantly — no login, no account required.
</div>

<!-- ── NAVIGATION ─────────────────────────────────────── -->
<nav>
  <div class="nav-inner">
    <a class="nav-logo" href="/">Playlist<span>Bridge</span></a>
    <a class="nav-cta" href="/">Start Playing Free</a>
  </div>
</nav>

<!-- ── HERO ───────────────────────────────────────────── -->
<header class="hero">
  <div class="container">
    <p class="hero-eyebrow">Instant Playlist Player</p>
    <h1>${escHtml(title)} Playlist – Play Instantly</h1>
    <div class="hero-sub">
      <span class="count-pill">📋 Found in ${count} playlists</span>
      <span>No login required · Works on any device</span>
    </div>
  </div>
</header>

<main class="container">

  <!-- ── PLAYLISTS ────────────────────────────────────── -->
  <section class="section" aria-label="Playlists containing ${escHtml(title)}">
    <p class="section-label">Curated Collections</p>
    <h2 class="section-title">Playlists Featuring This Track</h2>
    <div class="playlists-wrap">
      <div class="playlists-grid">
        ${playlistCards}
      </div>
    </div>
  </section>

  <!-- ── CONTENT ──────────────────────────────────────── -->
  <section class="section" aria-label="About ${escHtml(title)}">
    <p class="section-label">Track Context</p>
    <h2 class="section-title">About This Track</h2>
    <div class="content-body">${contentPara}</div>
  </section>

  <!-- ── RELATED ──────────────────────────────────────── -->
  <section class="section" aria-label="Related songs">
    <p class="section-label">You Might Also Like</p>
    <h2 class="section-title">Related Songs</h2>
    <div class="related-grid">
      ${relatedLinks}
    </div>
  </section>

  <!-- ── CTA ──────────────────────────────────────────── -->
  <section class="section">
    <div class="cta-block">
      <h2>Play Any Playlist Instantly</h2>
      <p>Paste a Spotify, YouTube, or YT Music playlist and start listening in seconds — no account needed.</p>
      <a class="cta-main-btn" href="/">▶ Create Your Playlist</a>
    </div>
  </section>

  <!-- ── FAQ ──────────────────────────────────────────── -->
  <section class="section" aria-label="Frequently asked questions">
    <p class="section-label">FAQ</p>
    <h2 class="section-title">Common Questions</h2>
    ${faqHTML}
  </section>

</main>

<!-- ── MINI PLAYER ──────────────────────────────────── -->
<div class="mini-player" id="miniPlayer" role="region" aria-label="Mini player">
  <div class="player-track">
    <strong id="playerTitle">Loading…</strong>
    <span id="playerSubtitle">PlaylistBridge</span>
  </div>
  <div class="player-controls">
    <button onclick="dismissPlayer()">✕</button>
    <a class="open-btn player-controls" id="openPlayerBtn" href="/" style="display:inline-block;padding:6px 14px;border-radius:999px;background:var(--accent);color:#fff;text-decoration:none;font-size:0.8rem;font-weight:600;">▶ Open Full Player</a>
  </div>
</div>

<footer>
  <div class="container">
    <p>&copy; ${new Date().getFullYear()} PlaylistBridge &nbsp;·&nbsp; <a href="/">Home</a> &nbsp;·&nbsp; <a href="/privacy">Privacy</a></p>
  </div>
</footer>

<script>
  // ── Mini Player Logic ─────────────────────────────────
  function loadPlaylist(btn) {
    const songs = JSON.parse(btn.getAttribute('data-songs'));
    if (!songs || !songs.length) return;

    // Persist to localStorage for homepage autoload
    try {
      localStorage.setItem('pb_autoload', JSON.stringify({
        songs,
        source: window.location.pathname,
        ts: Date.now(),
      }));
    } catch(e) {}

    // Show mini player preview
    const player = document.getElementById('miniPlayer');
    document.getElementById('playerTitle').textContent = songs[0] || 'Loading…';
    document.getElementById('playerSubtitle').textContent =
      songs.length + ' tracks ready to play';
    player.classList.add('active');

    // After 1.8s navigate home (gives user a beat to see the mini player)
    setTimeout(() => { window.location.href = '/'; }, 1800);
  }

  function dismissPlayer() {
    document.getElementById('miniPlayer').classList.remove('active');
  }

  // Auto-show mini player if returning with saved playlist
  (function() {
    try {
      const saved = localStorage.getItem('pb_autoload');
      if (!saved) return;
      const data = JSON.parse(saved);
      // Only surface it if saved within last 10 minutes
      if (Date.now() - data.ts > 600_000) return;
      const player = document.getElementById('miniPlayer');
      document.getElementById('playerTitle').textContent = data.songs[0];
      document.getElementById('playerSubtitle').textContent =
        data.songs.length + ' tracks saved';
      player.classList.add('active');
    } catch(e) {}
  })();
</script>

</body>
</html>`;
}

// ─────────────────────────────────────────────
// SECTION 4 — FILE OUTPUT (Node.js)
// ─────────────────────────────────────────────

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Build all pages. In Node.js writes files to disk; in browser returns map.
 * @param {Array}  docs    — raw Firestore docs
 * @param {string} outDir  — output directory (Node only)
 * @param {number} limit   — max pages to generate in first pass (default 20)
 */
function buildAll(docs, outDir = './dist', limit = 20) {
  const index = buildSongIndex(docs);

  // Sort by frequency desc
  const sorted = [...index.values()].sort((a, b) => b.count - a.count);
  const topN   = sorted.slice(0, limit);

  const results = [];

  // Node.js path
  if (typeof require !== 'undefined') {
    const fs   = require('fs');
    const path = require('path');
    const playlistDir = path.join(outDir, 'playlist');
    fs.mkdirSync(playlistDir, { recursive: true });

    topN.forEach(songData => {
      const html = renderSongPage(songData);
      const file = path.join(playlistDir, `${songData.slug}.html`);
      fs.writeFileSync(file, html, 'utf8');
      results.push({ slug: songData.slug, title: songData.title, count: songData.count, file });
    });

    console.log(`✅ Generated ${results.length} pages in ${playlistDir}`);
    console.log(`   Top songs:`);
    results.slice(0, 5).forEach(r =>
      console.log(`   • ${r.title} (${r.count}×) → playlist/${r.slug}.html`)
    );
    return results;
  }

  // Browser path — return array of { slug, html }
  topN.forEach(songData => {
    results.push({ slug: songData.slug, title: songData.title, html: renderSongPage(songData) });
  });
  return results;
}

// ─────────────────────────────────────────────
// EXPORTS
// ─────────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { buildAll, buildSongIndex, renderSongPage, normalizeSong, toSlug };
} else if (typeof window !== 'undefined') {
  window.PlaylistSEO = { buildAll, buildSongIndex, renderSongPage, normalizeSong, toSlug };
}
