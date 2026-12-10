# 0c0d3 Ad-Blocker (Firefox MV3)

Firefox Manifest V3 ad-blocker. It uses two complementary, maintenance-light
mechanisms and never injects scripts into pages or touches the DOM:

1. **declarativeNetRequest (DNR)** — the browser natively blocks ad/tracker
   requests from curated filter lists and packaged static rules.
2. **Firefox response filter for YouTube** — rewrites the watch/shorts/live/embed
   page HTML and the first-party `youtubei/v1/player`, `get_watch`, `next`,
   `browse`, `resolve_url`, `reel/reel_item_watch` and SPA `watch?` / `playlist`
   JSON in flight. It renames only the ad keys (`adPlacements`, `playerAds`,
   `adSlots`) so the player finds no ad schedule. This removes pre-roll, mid-roll
   and SPA-navigation ads without breaking playback. Everything else (video
   formats, captions, playback data) is passed through unchanged.

## Architecture

- `manifest.json` — MV3 manifest, static ruleset + popup + options page.
- `rules/base_rules.json` — packaged static DNR rules (work offline, no network).
- `background.js` — downloads the curated filter lists, extracts safe network
  rules (domains, `||domain^`, `||domain/path`, hosts lines), applies them as
  dynamic DNR rules, and restores them on startup.
- `youtube.js` — Firefox-only `webRequest.filterResponseData` filter that strips
  YouTube ad placements from player responses.
- `popup.html/js` — toolbar popup with status and quick actions.
- `options.html/js` — dashboard: enable/disable, custom list URLs, custom rules.
- `build-reproducible.sh` — deterministic packaging (fixed timestamps, sorted files).

## Default filter lists

The extension ships with a curated default set and downloads it at startup:

- EasyList
- EasyPrivacy
- AdGuard Base (optimized)
- uBlock Origin quick-fixes
- Anti-Adblock Filters

`DEFAULT_LISTS` in `background.js` is empty only if you explicitly change it.

## Safety / stability

- Safe hosts (YouTube playback, Google, DuckDuckGo, social CDNs, etc.) are excluded
  from DNR domain blocking so normal browsing and video playback keep working.
- The YouTube filter only rewrites when the response is valid JSON and the rewrite
  succeeds. On any error, non-JSON body, or missing API, the original response is
  passed through unchanged, so playback is never broken.
- Dynamic rules are capped and retried with fewer rules if the browser rejects the
  batch, so a limit error does not leave the extension without any rules.
- Cosmetic filtering is intentionally not used: DOM/CSS rewriting is what breaks
  YouTube and needs constant maintenance.

## Build (reproducible)

Requirements: Linux + Python 3 (standard library only). No network required.

```bash
chmod +x build-reproducible.sh
./build-reproducible.sh
```

Output: `dist/0c0d3-3.2.xpi` (unsigned, deterministic ZIP/XPI).

The build is deterministic: sorted files, fixed ZIP timestamps, stable permissions,
and `META-INF/`, `dist/`, `.git/`, the build script and this README excluded.

Verify:

```bash
./build-reproducible.sh
cp dist/0c0d3-3.2.xpi /tmp/build1.xpi
./build-reproducible.sh
sha256sum /tmp/build1.xpi dist/0c0d3-3.2.xpi
```

## Permissions

- `declarativeNetRequest`, `declarativeNetRequestWithHostAccess` — network blocking.
- `storage`, `alarms` — settings and periodic list refresh.
- `webRequest`, `webRequestBlocking`, `webRequestFilterResponse` — YouTube
  response rewriting (Firefox-only API).
- `host_permissions: <all_urls>` — filter lists cover the whole web.

## Lint (AMO)

```bash
npx --yes web-ext@7.12.0 lint --source-dir=dist/0c0d3-3.2.xpi
```

## AMO notes

- No `eval` / `new Function`.
- No remote code execution; only filter list text is downloaded and parsed as data.
- The YouTube filter modifies a JSON response body; it does not execute or inject code.
- `META-INF` signatures are not included in source; AMO adds signatures when signing.

## License

MIT (see `LICENSE`).
