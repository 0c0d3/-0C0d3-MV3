// youtube.js — Firefox-only response filter that neutralises YouTube ad data.
//
// Concept (own implementation; no code copied from other projects):
// YouTube decides whether to play pre-roll / mid-roll / in-feed ads from data
// carried inside the watch page HTML (`ytInitialPlayerResponse`) and inside a
// handful of first-party JSON endpoints (`youtubei/v1/player`, `get_watch`,
// `next`, `browse`, `resolve_url`, `reel/reel_item_watch`, ...). The ad payload
// lives under the keys `adPlacements`, `playerAds` and `adSlots` (sometimes
// nested, sometimes as an array, sometimes as a string/object).
//
// declarativeNetRequest can only block whole requests, which breaks playback
// on YouTube. So we let the request through, buffer the response body, rename
// those three keys to harmless names, and forward the body. The player then
// finds no ad schedule and plays the video normally. Every other byte of the
// response is preserved (formats, captions, tracking, etc.).
//
// Safety: this never injects scripts and never touches the DOM. If the API is
// missing, the body is not text, it is compressed in a way we cannot read, or
// anything throws, the original response is forwarded untouched.

// Explicit hosts are used on purpose: Firefox 162 rejected the `*.youtube.com`
// host wildcard in webRequest match patterns here, which silently made the
// filter never fire. Listing the hosts explicitly is reliable.
const YT_XHR_URLS = [
  // Player-bearing first-party JSON endpoints.
  'https://www.youtube.com/youtubei/v1/player*',
  'https://www.youtube.com/youtubei/v1/get_watch*',
  'https://www.youtube.com/youtubei/v1/next*',
  'https://www.youtube.com/youtubei/v1/browse*',
  'https://www.youtube.com/youtubei/v1/resolve_url*',
  'https://www.youtube.com/youtubei/v1/reel/reel_item_watch*',
  'https://m.youtube.com/youtubei/v1/player*',
  'https://m.youtube.com/youtubei/v1/get_watch*',
  'https://m.youtube.com/youtubei/v1/next*',
  'https://m.youtube.com/youtubei/v1/resolve_url*',
  'https://m.youtube.com/youtubei/v1/reel/reel_item_watch*',
  'https://music.youtube.com/youtubei/v1/player*',
  'https://music.youtube.com/youtubei/v1/next*',
  'https://youtubei.googleapis.com/youtubei/v1/player*',
  'https://youtubei.googleapis.com/youtubei/v1/get_watch*',
  // SPA navigations: YouTube fetches the "watch" / "playlist" document as XHR
  // when you click a video without a full page load.
  'https://www.youtube.com/watch?*',
  'https://m.youtube.com/watch?*',
  'https://www.youtube.com/playlist?list=*'
];

const YT_PAGE_URLS = [
  'https://www.youtube.com/watch*',
  'https://www.youtube.com/live/*',
  'https://www.youtube.com/shorts/*',
  'https://www.youtube.com/embed/*',
  'https://www.youtube.com/playlist*',
  'https://m.youtube.com/watch*',
  'https://m.youtube.com/shorts/*',
  'https://music.youtube.com/watch*',
  'https://www.youtube-nocookie.com/embed/*'
];

const AD_KEYS = ['adPlacements', 'playerAds', 'adSlots'];

// Renamed key prefix. Distinct per original key so we never create duplicate
// JSON keys if one object happens to carry more than one of them.
const NEUTRAL_PREFIX = '0c0d3_no_ads_';

// A single response will never be this large; if it is, do not rewrite it.
const MAX_REWRITE_BYTES = 32 * 1024 * 1024;

let installed = false;
let enabled = true;

// Rename the ad keys wherever they appear (top level, nested, or inside the
// JSON embedded in the watch page HTML). Works for array, object and string
// values because only the key text is changed. Returns the new text, or null
// when nothing matched.
export function stripAdsFromText(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  let out = text;
  let changed = false;
  for (const key of AD_KEYS) {
    const needle = '"' + key + '"';
    if (out.indexOf(needle) !== -1) {
      out = out.split(needle).join('"' + NEUTRAL_PREFIX + key + '"');
      changed = true;
    }
  }
  return changed ? out : null;
}

function looksCompressed(bytes) {
  if (!bytes || bytes.length < 2) return false;
  // gzip magic
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return true;
  // zlib header (best-effort)
  if (bytes[0] === 0x78) return true;
  return false;
}

function bufferToUint8(chunks, total) {
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return merged;
}

function filterResponse(details) {
  if (!enabled) return {};
  let filter;
  try {
    filter = browser.webRequest.filterResponseData(details.requestId);
  } catch (e) {
    return {}; // API missing / request not filterable: let it through.
  }

  const chunks = [];
  let size = 0;

  filter.ondata = (event) => {
    try {
      const copy = new Uint8Array(event.data);
      chunks.push(copy);
      size += copy.byteLength;
    } catch (e) {
      // Ignore a bad chunk; onstop still forwards what we have.
    }
  };

  filter.onstop = () => {
    let output = null;
    try {
      const original = bufferToUint8(chunks, size);
      output = original;
      if (size > 0 && size <= MAX_REWRITE_BYTES && !looksCompressed(original)) {
        const text = new TextDecoder('utf-8').decode(original);
        const rewritten = stripAdsFromText(text);
        if (rewritten != null) output = new TextEncoder().encode(rewritten);
      }
    } catch (e) {
      output = null;
    }

    if (output == null) {
      // Could not prepare a body: resume the original stream.
      try { filter.disconnect(); } catch (e) {}
      return;
    }
    try {
      filter.write(output);
      filter.close();
    } catch (e) {
      try { filter.disconnect(); } catch (e2) {}
    }
  };

  filter.onerror = () => {
    try { filter.disconnect(); } catch (e) {}
  };

  return {};
}

function stripAcceptEncoding(details) {
  if (!enabled) return {};
  try {
    const headers = (details.requestHeaders || []).filter(
      (h) => String(h.name || '').toLowerCase() !== 'accept-encoding'
    );
    return { requestHeaders: headers };
  } catch (e) {
    return {};
  }
}

export function installYouTubeFilter(isEnabled = true) {
  enabled = isEnabled !== false;
  if (installed) return;
  const wr = browser?.webRequest;
  if (!wr || typeof wr.filterResponseData !== 'function' || !wr.onBeforeRequest) return;

  installed = true;

  const allUrls = [...YT_XHR_URLS, ...YT_PAGE_URLS];

  // Ask for uncompressed bodies so the filter can read them as text.
  try {
    wr.onBeforeSendHeaders.addListener(
      stripAcceptEncoding,
      { urls: allUrls, types: ['xmlhttprequest', 'main_frame'] },
      ['blocking', 'requestHeaders']
    );
  } catch (e) {
    console.error('[0c0d3] No se pudo registrar onBeforeSendHeaders:', e);
  }

  // Player / navigation JSON responses. onBeforeRequest is the reliable place
  // for XHR bodies in Firefox.
  try {
    wr.onBeforeRequest.addListener(
      filterResponse,
      { urls: YT_XHR_URLS, types: ['xmlhttprequest'] },
      ['blocking']
    );
  } catch (e) {
    console.error('[0c0d3] No se pudo registrar el filtro XHR de YouTube:', e);
  }

  // Watch / live / shorts / embed / playlist HTML, which embeds
  // ytInitialPlayerResponse (and ytInitialData) directly.
  try {
    wr.onHeadersReceived.addListener(
      filterResponse,
      { urls: YT_PAGE_URLS, types: ['main_frame'] },
      ['blocking', 'responseHeaders']
    );
  } catch (e) {
    console.error('[0c0d3] No se pudo registrar el filtro de página de YouTube:', e);
  }
}

export function setYouTubeFilterEnabled(value) {
  enabled = value !== false;
}

export function isYouTubeFilterInstalled() {
  return installed;
}
