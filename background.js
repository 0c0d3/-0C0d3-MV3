// background.js — DNR network blocking + Firefox-only YouTube response filter.
// No content scripts, no cosmetic filters, no DOM injection.
import { installYouTubeFilter, setYouTubeFilterEnabled, isYouTubeFilterInstalled } from './youtube.js';

const api = browser;

const DEFAULT_LISTS = [
  'https://easylist.to/easylist/easylist.txt',
  'https://easylist.to/easylist/easyprivacy.txt',
  'https://filters.adtidy.org/extension/ublock/filters/2_optimized.txt',
  'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/quick-fixes.txt',
  'https://easylist-downloads.adblockplus.org/antiadblockfilters.txt'
];

const SAFE_DOMAINS = new Set([
  'googlevideo.com', 'youtube.com', 'youtu.be', 'ytimg.com', 'ggpht.com',
  'twimg.com', 'x.com', 'twitter.com', 'reddit.com', 'redd.it',
  'facebook.com', 'fbcdn.net', 'instagram.com', 'cdninstagram.com',
  'whatsapp.com', 'discord.com', 'discordapp.com',
  'duckduckgo.com', 'google.com', 'gstatic.com', 'googleapis.com'
]);

const DEFAULT_CONFIG = {
  enabled: true,
  customSubscriptions: [], // {url, enabled}
  userRules: ''
};

let status = {
  updating: false,
  lastUpdated: 0,
  lastError: '',
  totalDomains: 0,
  totalUrlRules: 0,
  totalLists: 0,
  appliedRules: 0
};

function normalizeUrl(url) {
  try {
    const u = new URL(String(url || '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.href;
  } catch (e) { return ''; }
}

async function getConfig() {
  const stored = await api.storage.local.get(['config', 'lastUpdated']);
  const cfg = { ...DEFAULT_CONFIG, ...(stored.config || {}) };
  if (!Array.isArray(cfg.customSubscriptions)) cfg.customSubscriptions = [];
  cfg.customSubscriptions = cfg.customSubscriptions
    .map(x => ({ url: normalizeUrl(x?.url || x), enabled: x?.enabled !== false }))
    .filter(x => x.url);
  if (typeof cfg.userRules !== 'string') cfg.userRules = '';
  if (typeof cfg.enabled !== 'boolean') cfg.enabled = true;
  return { cfg, lastUpdated: stored.lastUpdated || 0 };
}

async function setConfig(cfg) {
  const clean = {
    enabled: cfg.enabled !== false,
    customSubscriptions: (Array.isArray(cfg.customSubscriptions) ? cfg.customSubscriptions : [])
      .map(x => ({ url: normalizeUrl(x?.url || x), enabled: x?.enabled !== false }))
      .filter(x => x.url),
    userRules: typeof cfg.userRules === 'string' ? cfg.userRules : ''
  };
  await api.storage.local.set({ config: clean });
  return clean;
}

function isSafeHost(d) {
  return SAFE_DOMAINS.has(d) || [...SAFE_DOMAINS].some(s => d === s || d.endsWith('.' + s));
}

function extractNetworkRules(text) {
  const domains = new Set();
  const urlRules = new Set();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('!') || line.startsWith('[') || line.startsWith('@@') || line.includes('##') || line.includes('#@#') || line.includes('#?#') || line.includes('#$#')) continue;
    if (line.includes('$')) continue;
    if (line.startsWith('/') && line.endsWith('/')) continue;

    if (/^(?:0\.0\.0\.0|127\.0\.0\.1)\s+([a-z0-9.-]+)$/i.test(line)) {
      const d = line.split(/\s+/)[1].toLowerCase();
      if (d && d !== 'localhost' && !isSafeHost(d)) domains.add(d);
      continue;
    }

    let m = line.match(/^\|\|([a-z0-9.-]+)\^$/i);
    if (m) {
      const d = m[1].toLowerCase();
      if (d && !isSafeHost(d)) domains.add(d);
      continue;
    }

    m = line.match(/^\|\|([a-z0-9.-]+)(\/[^\s]*)$/i);
    if (m) {
      const d = m[1].toLowerCase();
      const rest = m[2];
      if (!d || isSafeHost(d)) continue;
      if (!/^[\/A-Za-z0-9._~:%?=&@+\-/*^]+$/.test(rest)) continue;
      const filter = `||${d}${rest}`;
      if (filter.length <= 120) urlRules.add(filter);
    }
  }
  return { domains: [...domains], urlRules: [...urlRules] };
}

async function fetchText(url, timeoutMs = 20000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => { try { ctl.abort(); } catch (e) {} }, timeoutMs);
  try {
    const r = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: ctl.signal });
    if (!r.ok) return { ok: false, text: '', error: `HTTP ${r.status}` };
    const text = await r.text();
    return { ok: true, text, error: '' };
  } catch (e) {
    return { ok: false, text: '', error: String(e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

const MAX_DYNAMIC_RULES = 5000;

function buildRules(domains, urlRules = [], limit = MAX_DYNAMIC_RULES) {
  const rules = [];
  let id = 1000; // keep away from static ruleset ids
  const perType = ['script', 'image', 'xmlhttprequest', 'sub_frame', 'media', 'font', 'other', 'ping'];

  // Prioritize precise URL rules, then domains. Keeps under the browser dynamic-rule limit.
  const urlBudget = Math.min(urlRules.length, Math.max(0, limit - Math.min(domains.length, Math.floor(limit * 0.4))));
  const urlSlice = urlRules.slice(0, urlBudget);
  const domainBudget = Math.max(0, limit - urlSlice.length);
  const domainSlice = domains.slice(0, domainBudget);

  for (const f of urlSlice) {
    rules.push({
      id: id++,
      priority: 1,
      action: { type: 'block' },
      condition: { urlFilter: f, resourceTypes: perType }
    });
  }
  for (const d of domainSlice) {
    rules.push({
      id: id++,
      priority: 1,
      action: { type: 'block' },
      condition: { urlFilter: `||${d}^`, resourceTypes: perType }
    });
  }
  return rules;
}

async function applyDNR(domains, urlRules = []) {
  let limit = MAX_DYNAMIC_RULES;
  let lastErr = '';
  for (let attempt = 0; attempt < 5; attempt++) {
    const rules = buildRules(domains, urlRules, limit);
    if (rules.length === 0) {
      try {
        const existing = await api.declarativeNetRequest.getDynamicRules();
        await api.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existing.map(r => r.id), addRules: [] });
        return { ok: true, count: 0 };
      } catch (e) { return { ok: false, count: 0, error: String(e?.message || e) }; }
    }
    try {
      const existing = await api.declarativeNetRequest.getDynamicRules();
      await api.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existing.map(r => r.id), addRules: rules });
      return { ok: true, count: rules.length, error: lastErr };
    } catch (e) {
      lastErr = String(e?.message || e);
      console.error('[0c0d3] DNR error, retrying with fewer rules:', lastErr);
      limit = Math.floor(limit / 2);
    }
  }
  return { ok: false, count: 0, error: lastErr || 'DNR error' };
}

async function clearDNR() {
  try {
    const existing = await api.declarativeNetRequest.getDynamicRules();
    await api.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existing.map(r => r.id), addRules: [] });
  } catch (e) {}
}

async function updateFilters(reason = 'manual') {
  if (status.updating) return { ok: false, error: 'Actualización ya en curso' };
  status.updating = true;
  status.lastError = '';
  try {
    const { cfg } = await getConfig();
    const defaultUrls = [...DEFAULT_LISTS];
    const customUrls = [];
    for (const s of cfg.customSubscriptions) if (s.enabled && s.url) customUrls.push(s.url);
    const allUrls = [...defaultUrls, ...customUrls];

    const [defaultFetched, customFetched] = await Promise.all([
      Promise.all(defaultUrls.map(u => fetchText(u))),
      Promise.all(customUrls.map(u => fetchText(u)))
    ]);

    let failed = 0;
    const defaultTexts = [];
    for (const t of defaultFetched) { if (t.ok && t.text) defaultTexts.push(t.text); else failed++; }
    const customTexts = [];
    for (const t of customFetched) { if (t.ok && t.text) customTexts.push(t.text); else failed++; }

    // Priority order: user rules, then lists added in the UI, then the default
    // lists. The browser caps dynamic rules at 5000, so without this the rules
    // of a list added by the user would be appended last and silently dropped.
    const okTexts = [];
    if (cfg.userRules && cfg.userRules.trim()) okTexts.push(cfg.userRules);
    okTexts.push(...customTexts);
    okTexts.push(...defaultTexts);

    const domainSet = new Set();
    const urlRuleSet = new Set();
    for (const text of okTexts) {
      const net = extractNetworkRules(text);
      for (const d of net.domains) domainSet.add(d);
      for (const r of net.urlRules) urlRuleSet.add(r);
    }

    const domains = [...domainSet];
    const urlRules = [...urlRuleSet];
    const dnr = cfg.enabled ? await applyDNR(domains, urlRules) : (await clearDNR(), { ok: true, count: 0 });

    const lastUpdated = Date.now();
    await api.storage.local.set({
      networkDomains: domains,
      networkUrlRules: urlRules,
      lastUpdated,
      lastStatus: {
        lastUpdated,
        totalDomains: domains.length,
        totalUrlRules: urlRules.length,
        totalLists: allUrls.length,
        appliedRules: dnr.count || 0,
        failedLists: failed,
        enabled: cfg.enabled,
        reason
      }
    });

    status.lastUpdated = lastUpdated;
    status.totalDomains = domains.length;
    status.totalUrlRules = urlRules.length;
    status.totalLists = allUrls.length;
    status.appliedRules = dnr.count || 0;
    if (!dnr.ok) status.lastError = dnr.error || 'DNR error';
    return { ok: dnr.ok, status: { ...status, failedLists: failed } };
  } catch (e) {
    status.lastError = String(e?.message || e);
    return { ok: false, error: status.lastError };
  } finally {
    status.updating = false;
  }
}

async function restoreFromStorage() {
  const stored = await api.storage.local.get(['networkDomains', 'networkUrlRules', 'lastUpdated', 'config', 'lastStatus']);
  const cfg = { ...DEFAULT_CONFIG, ...(stored.config || {}) };
  status.lastUpdated = stored.lastUpdated || 0;
  status.totalDomains = (stored.networkDomains || []).length;
  status.totalUrlRules = (stored.networkUrlRules || []).length;
  if (stored.lastStatus) status = { ...status, ...stored.lastStatus };

  if (cfg.enabled !== false) {
    const domains = Array.isArray(stored.networkDomains) ? stored.networkDomains : [];
    const urlRules = Array.isArray(stored.networkUrlRules) ? stored.networkUrlRules : [];
    await applyDNR(domains, urlRules);
  } else {
    await clearDNR();
  }
}

api.runtime.onMessage.addListener((msg) => {
  return (async () => {
    const type = msg?.type || msg?.action;
    if (type === 'getStatus') {
      const { cfg, lastUpdated } = await getConfig();
      const stored = await api.storage.local.get(['networkDomains', 'networkUrlRules', 'lastStatus']);
      return {
        ok: true,
        config: cfg,
        status: {
          ...status,
          lastUpdated: lastUpdated || status.lastUpdated || 0,
          totalDomains: (stored.networkDomains || []).length,
          totalUrlRules: (stored.networkUrlRules || []).length,
          totalLists: DEFAULT_LISTS.length + (cfg.customSubscriptions || []).length,
          appliedRules: (stored.lastStatus && stored.lastStatus.appliedRules) || status.appliedRules || 0,
          youtubeFilter: isYouTubeFilterInstalled(),
          lastStatus: stored.lastStatus || null
        },
        defaults: DEFAULT_LISTS
      };
    }
    if (type === 'saveConfig') {
      const cfg = await setConfig(msg.config || {});
      return { ok: true, config: cfg };
    }
    if (type === 'updateNow') {
      return await updateFilters('manual');
    }
    if (type === 'setEnabled') {
      const { cfg } = await getConfig();
      cfg.enabled = !!msg.enabled;
      const saved = await setConfig(cfg);
      setYouTubeFilterEnabled(saved.enabled);
      if (saved.enabled) await restoreFromStorage();
      else await clearDNR();
      return { ok: true, config: saved };
    }
    return { ok: false, error: 'Unknown message' };
  })();
});

async function init() {
  console.log('[0c0d3] Iniciando (DNR + filtro YouTube)...');
  const { cfg, lastUpdated } = await getConfig();
  setYouTubeFilterEnabled(cfg.enabled);
  await restoreFromStorage();

  const oneHour = 60 * 60 * 1000;
  if (DEFAULT_LISTS.length && (!lastUpdated || (Date.now() - lastUpdated) > oneHour)) {
    await updateFilters('startup');
  }

  api.alarms.create('updateFilters', { periodInMinutes: 120 });
  api.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'updateFilters' && DEFAULT_LISTS.length) updateFilters('alarm');
  });
  console.log('[0c0d3] Listo.');
}

// Register blocking webRequest listeners synchronously at page load: Firefox
// requires that for "blocking" listeners, otherwise they may not be active
// when the first requests happen.
installYouTubeFilter(true);
init();
