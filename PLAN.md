# Browser extension: on-demand AI image check ("TÄ" badge)

Plan for a Manifest V3 extension for Brave (works in any Chromium browser). The user right-clicks an image and picks a menu item to check whether it carries AI-provenance signals. If it does, the image is marked with the text **TÄ** (tekoäly).

Work through the milestones in order. Each has acceptance criteria; do not start the next milestone until they pass.

**Method: pragmatic TDD.** Logic that is easy to test (sniffing, XMP scanning, C2PA result mapping, verdict, API parsing, error mapping, caching) is built test-first (red, green, refactor), as described in `CLAUDE.md`. Where TDD is impractical (browser UI, context menu, permissions, service worker behaviour), skip it and rely on manual testing in Brave instead of writing complicated test code; add those items to the manual checklist in section 8. At the start of each milestone, list the planned tests by name for review.

**Who runs what.** Implementation is done by a coding agent that cannot run Brave. Spike measurements and every manual check are run by the project owner in Brave. An implementer lists the manual checks for the owner in the PR and never reports them as done or invents measured values.

---

## 1. Goals and non-goals

**Goals**
- Check a single image **on user request** via the right-click context menu (never scan pages automatically).
- Free, local, private checks first. Paid/remote check only on explicit user action.
- Mark detected images with a **TÄ** badge and show a small result popup explaining which signal matched.
- The user supplies their own OpenAI API key in an options page.
- UI in Finnish and English.

**Non-goals**
- No automatic page-wide scanning, no background network calls without a user action.
- No hover button or other UI injected before the user picks the menu item.
- No ML "looks AI" classifier. Only provenance signals (C2PA, XMP metadata, SynthID via OpenAI API).
- No claim that an unmarked image is human-made. Wording is always "no AI signal found".
- No synthid.com integration of any kind (no public API; its terms prohibit automation).

---

## 2. Background facts the design depends on

- EU AI Act Article 50 has applied since 2 Aug 2026. Providers must mark AI output with signed metadata plus an imperceptible watermark, and must offer a detection mechanism. A watermark-detection interoperability solution is due 2 Feb 2027, so there is no universal detector yet.
- **OpenAI Content Provenance API** (docs: https://developers.openai.com/api/docs/guides/content-provenance):
  - `POST https://api.openai.com/v1/content_provenance_checks`, header `Authorization: Bearer <key>`, multipart field `file`, one file per request.
  - Images: PNG, JPEG, WebP and GIF, **including animated GIFs** (API reference, checked 2026-11-14). Max 50 MiB.
  - Do **not** set the `Content-Type` header manually. Let `fetch` + `FormData` set the multipart boundary. Set the file part's real media type (`image/jpeg`, not `image/jpg`).
  - Response has `results[]` with a `c2pa` entry and a `synthid` entry (images). There is no top-level verdict. Each has `outcome: "detected" | "not_detected"`. Missing details are `null`.
  - C2PA entry also has `validation_state` (`trusted | valid | invalid | not_present`), `issuer`, `model`, `generated_at`.
  - It only detects **OpenAI** signals. `not_detected` proves nothing.
  - Errors: 400 bad/unsupported file, 401 bad key, 404 org without access, 429 rate limit (honour `Retry-After`).
  - **A real 429, observed 2026-11-14 with the owner's key:** status 429, `error.code: "rate_limit_exceeded"`, and **no `Retry-After` header and no `x-ratelimit-*` headers at all**. The only retry information is the body message ("please slow down and try again after 2230.714 seconds"). The limits are genuinely strict: roughly 20 requests in about 30 minutes exhausted them. So the UI shows a retry time only when a `Retry-After` header happens to be present, and a generic "try again later" otherwise — it does not scrape the prose message (PLAN §5).
  - Rate limits are described as strict (no numbers published). **Checks are currently free and subject to those limits** (OpenAI Help Center, "Provenance signals in OpenAI-generated content", checked 2026-11-14); the API pricing page lists no Content Provenance entry. The confirmation and test-key text therefore warn about rate limits, not billing. No number is published, so none is quoted.
  - Real responses for both fixtures are in `test/fixtures/openai-*.json`.
- Re-encoding the image (for example drawing it on a canvas) destroys both metadata and watermark. **Always send/inspect the original bytes.**
- C2PA metadata is often stripped by CDNs, screenshots and re-saves. SynthID lives in the pixels and survives more edits. Either signal is enough to show TÄ.
- Verified OpenAI API results from the project owner's own key:
  - `ai-test-halloween.png` (original ChatGPT image): `c2pa` detected (trusted, issuer "OpenAI OpCo, LLC", model "ChatGPT / gpt-image") and `synthid` detected.
  - `ai-tes-iceland.jpg` (phone photo): both `not_detected`, c2pa `validation_state: "not_present"`.
  - `ai-test-halloween-resaved.jpg` (the halloween image re-saved as JPEG, metadata stripped): c2pa `not_detected` (`not_present`), **synthid `detected`**. Local C2PA gives `JumbfNotFound` and the file has no XMP packet. The watermark survives a re-save; the metadata does not.
- **Observed in the owner's own samples (2026-11-14; `scanXmp` plus `WasmReader` with remote fetches disabled):** ChatGPT (PNG), Google Gemini and Microsoft Bing Image Creator (JPEG) all write `trainedAlgorithmicMedia` into a signed C2PA manifest and carry **no** loose XMP packet. Meta AI (`ai-meta-bunny.jpg`) is the opposite: no manifest at all, the value only as loose XMP, serialised by Exiv2 under the prefix `iptcExt:` rather than Adobe's `Iptc4xmpExt:`. Both local paths are therefore load-bearing, and a vendor's prefix is not fixed — which is why the scanner matches the namespace URI, not the prefix (section 3). The Meta file also carries an `8BIM`/`FBMD` block that the scanner does not read.
- **What the OpenAI check makes of other vendors' images (owner's key, 2026-11-15, two requests through the shipped client):** the Gemini image (signer "Google LLC") and the Microsoft image (signer "Microsoft Corporation") both return `c2pa` `not_detected` and `synthid` `not_detected`. So the API does not see Google's SynthID, and the "OpenAI signals only" claim above and the UI text hold (this closes §10 Q3). Two limits on what that shows: Google states SynthID is on all media from its tools, but a watermark surviving in one particular download is not something we can confirm independently, so the honest statement is "not detected by OpenAI", never "proven absent"; and the outcome is `not_detected` *while* the third-party manifest is still described (`validation_state` `trusted` for Google, `valid` for Microsoft, with the issuer named). That combination is why "verified by OpenAI" wording is banned in section 5.
- **The three real AI images, as of 2026-11-15:** `ai-test-halloween.png` (OpenAI) → local `present`; `ai-gemini-bunny.jpg` (Google) → local `present`; `ai-microsoft-bunny.jpg` (Microsoft) → local `invalid` with an intact binding, because the signer's certificate is outside the C2PA profile (it carries `1.3.6.1.4.1.311.76.59.1.9` where the other two carry `c2pa-kp-claimSigning`, `1.3.6.1.4.1.62558.2.1`). All three carry a `trainedAlgorithmicMedia` action. Section 4, "Why `integrity` exists", covers what follows from that.
- **Local C2PA library, verified 2026-10-31:**
  - The `c2pa` npm package is deprecated in favour of `@contentauth/c2pa-web`.
  - `@contentauth/c2pa-web` always spawns a Web Worker (`new Worker(...)`; a custom `workerSrc` must be `https:`). Service workers have no `Worker`, so it cannot be used in the service worker.
  - Its lower-level dependency `@contentauth/c2pa-wasm` (0.13.x) exposes `WasmReader.fromBytes(format, Uint8Array, contextJson?)`, which uses no browser-only APIs. Run in Node against the fixtures:
    - `ai-test-halloween.png`: parsed in ~50 ms. Issuer "OpenAI OpCo, LLC". Active manifest action `c2pa.created` with `softwareAgent` `{name: "ChatGPT", version: "gpt-image"}` and `digitalSourceType` `http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia`, plus `c2pa.watermarked.unbound`. `validation_state: "Valid"` (not `Trusted`: `signingCredential.untrusted`, because no trust anchors are configured).
    - `ai-tes-iceland.jpg`: throws `C2pa(JumbfNotFound)`. This means "no manifest". GIF, WebP and JPEG files without a manifest give the same error. Truncated or garbage files give `InvalidAsset`.
  - **It makes network requests by default.** An image whose XMP contains `dcterms:provenance="<url>"` (a remote manifest reference) makes `fromBytes` call `fetch(<url>)`, so any page could use a checked image as a tracking beacon. Passing `{"verify":{"remote_manifest_fetch":false,"ocsp_fetch":false}}` as `contextJson` stops it; the call then fails with `C2pa(RemoteManifestUrl("<url>"))` and no fetch happens. **Always pass this setting.**
  - The `.wasm` is about 9 MB. The glue has no default wasm URL; pass the module or `chrome.runtime.getURL(...)` explicitly.
  - **Verified in the MV3 service worker (M0 spike, 2026-11-08; Brave 1.99.55, Chromium 157.0.8103.39, arm64; `@contentauth/c2pa-wasm` 0.13.4): it runs.** Owner-measured on the halloween fixture with remote fetches disabled:
    - Warm worker: wasm init 21 ms, fixture fetch 4 ms, parse 160 ms, total 185 ms.
    - Cold worker (stopped via `brave://serviceworker-internals`, then a menu click): init 41 ms, fetch 5 ms, parse 444 ms, total 489 ms.
    - Manifest as in Node: issuer "OpenAI OpCo, LLC", `softwareAgent` "ChatGPT / gpt-image", `trainedAlgorithmicMedia`, watermarked, `validation_state: "Valid"`.
    - **Loader recipe:** import the glue with a **static** `import init, { WasmReader } from "@contentauth/c2pa-wasm"`. Dynamic `import()` is banned in the service worker global scope (HTML spec, [w3c/ServiceWorker#1356](https://github.com/w3c/ServiceWorker/issues/1356)) and throws `TypeError: import() is disallowed on ServiceWorkerGlobalScope`. Enforced by the `no-dynamic-import` rule in `test/rules.ts`.
    - Vite trap: dynamic imports are wrapped in `__vitePreload`, whose error path calls `window.dispatchEvent`; with no `window` in the worker that ReferenceError **masks the real error** (it hid the TypeError above in the first spike build). Static imports produce no wrapper.
    - Initialise lazily inside the event handler (no top-level `await`; register listeners synchronously): `init({ module_or_path: chrome.runtime.getURL("c2pa.wasm") })`, cache the promise, drop it on rejection so the next click retries; `reader.free()` in `finally`.
    - Build config: `closeBundle` copies `node_modules/@contentauth/c2pa-wasm/pkg/c2pa_bg.wasm` → `dist/c2pa.wasm`; the static import bundles the ~22 KB glue into `background.js`. CSP needs `'wasm-unsafe-eval'` (already in the manifest).
  - **An assertion box the claim does not reference is a hard read error, never a signal (measured 2026-11-21, c2pa-wasm 0.13.4; resolves §10 Q9).** Appending a second, unreferenced `c2pa.actions` box to the assertion store of `ai-test-halloween.png` makes `WasmReader.fromBytes` throw `C2pa(AssertionMissing { url: "c2pa.actions" })`, so `readC2pa` returns `manifest: "error"` and the verdict is `incomplete` (no TÄ). The craft is a copy of the store's own actions assertion with its `jumd` label changed (the label is a NUL-terminated `CString`, `sdk/src/jumbf/boxes.rs`, so the assertion box and every ancestor JUMBF box size, plus the PNG `caBX` chunk length and CRC, have to be fixed up); it is built in a throwaway script, not committed. c2pa-rs backs both directions: `from_jumbf_impl` (`sdk/src/store/store_core.rs`) loops over every box in the assertion store and returns `AssertionMissing` for a label the claim does not reference (a store is also bounded by `MAX_ASSERTIONS`), and the JSON `assertions` list is built by iterating `claim.assertions()` and resolving each hashed URI from the store (`sdk/src/manifest.rs`) — which is why the store's own `c2pa.icon` and `c2pa.hash.data` boxes do not appear in that list either. Re-gate this on any c2pa-wasm bump before the badge is trusted.
- **exifr** (considered for XMP) supports only JPEG, TIFF, PNG, HEIC, AVIF (no WebP, no GIF) and has not been released since May 2022. Not used.
- **Chrome extension facts (developer.chrome.com, checked 2026-10-31):**
  - Extension messaging uses JSON serialisation; the maximum message size is 64 MiB.
  - `activeTab` grants host permission for the tab's **main frame** origin only, after a context-menu click (among other gestures).
  - A service worker is stopped when "a `fetch()` response takes more than 30 seconds to arrive", when a single event or API call takes over 5 minutes, or after 30 s of inactivity.
  - `chrome.storage.local` is exposed to content scripts by default; `storage.local.setAccessLevel()` can restrict it to trusted contexts. `storage.session` is not exposed to content scripts, has a 10 MB quota and is cleared on browser restart and extension reload/update.
  - Web pages cannot message the extension unless `externally_connectable` is declared (it is not).
- **Measured in Brave (M0 spike #3, run by the owner 2026-11-09; Brave 1.99.55, Chromium 157.0.8103.39, arm64).** Spike code was throwaway and is not merged; it is in the history of PR #24.
  - **Message size:** a 60 MiB base64 string (62,914,560 characters) came back as a `tabs.sendMessage` reply in 134 ms with the content intact. The 64 MiB ceiling itself was not tested.
  - **`permissions.request` in `contextMenus.onClicked`:** works and shows the Brave prompt. Denying resolves `false` (no throw); allowing resolves `true` and `contains` then reports it. Run as its own click, with no `await` before the call; whether an earlier `await` drops the user gesture was not measured.
  - **`permissions.contains` does not reflect `activeTab`:** on a context-menu click with `activeTab` only, `contains` for the tab's own origin and for `<all_urls>` both returned `false`.
  - **Injection with `activeTab` only:** the main frame works (the owner revoked `<all_urls>` first; `containsAllUrls` was not logged for that run). A cross-origin iframe is refused (`containsAllUrls=false` logged): `Cannot access contents of the page. Extension manifest must request permission to access the respective host.` With `<all_urls>` granted (`containsAllUrls=true` logged), the same iframe was injected and the content script replied. A same-origin frame was not measured separately.
  - **Worker lifetime (valid only with the worker DevTools closed; an attached DevTools keeps the worker alive and all three runs completed in 35-39 s):** a 40 MiB download with headers delayed 35 s, a 40 MiB download with headers at once and the body at ~1 MB/s (~42 s), and a 40 MiB upload at ~1 MB/s (~42 s) all failed to finish. The worker never reported completion, and the server saw the upload connection reset (`ECONNRESET`). The worker being stopped was inferred from the missing report; it was not confirmed in `brave://extensions`. A fetch that runs past ~30 s is lost, whether the delay is in the headers, the body or the upload.
  - **`setAccessLevel(TRUSTED_CONTEXTS)` on `storage.local` works:** with `TRUSTED_AND_UNTRUSTED_CONTEXTS` the content script read the worker's value; with `TRUSTED_CONTEXTS` the read was rejected with `Access to storage is not allowed from this context.`
  - **What `srcUrl` is (4 images; fetch with `credentials: "omit"`, `activeTab` only):**

    | Image | Page vs image host | `srcUrl` = `currentSrc` | Worker fetch |
    |---|---|---|---|
    | Webshop product (CDN-resized URL) | same origin | yes | 200, 117 KiB |
    | Members-area photo | different host; host sends CORS `*` | yes | 200, 146 KiB |
    | Wikipedia thumbnail (`960px-…`, `thumb.wikimedia.org`) | different host | yes | 200, 210 KiB |
    | Reddit feed preview (`preview.redd.it`) | different host, no CORS header | yes | **fails**: `blocked by CORS policy: No 'Access-Control-Allow-Origin' header` (`TypeError: Failed to fetch`) |

    - `srcUrl` is the image the page displays, usually a resized CDN derivative, not the original. Decoded size does not follow the URL's width parameter (Reddit: `width=1080` in the URL, 750x1220 decoded).
    - With `activeTab` only, a worker fetch of an image on another host works only if that host sends permissive CORS headers. `optional_host_permissions` is the planned answer (section 3).
    - Not measured: `blob:` and `data:` images, a click where the menu item does not appear (overlay or CSS background), `srcset` with `currentSrc` different from `src`, and an image that needs the user's cookies (the members-area image was served without them).

---

## 3. Architecture

```
┌──────────────┐  context-menu click (srcUrl, frameUrl, frameId)
│ Context menu │ ───────────────────────────────────▶ ┌─────────────────────┐
└──────────────┘                                      │ Service worker      │
┌──────────────┐  injected on demand into that frame  │ (background)        │
│ Content      │ ◀─────────────────────────────────── │ - fetch image bytes │
│ script (UI)  │   checkUpdate messages               │ - local checks      │
│ - TÄ badge   │ ───────────────────────────────────▶ │ - OpenAI API call   │
│ - popup      │   openaiRequest {checkId}, blob read │ - cache             │
└──────────────┘                                      └─────────┬───────────┘
┌──────────────────────────────┐   confirmUpload {checkId}      │
│ Confirmation window          │ ◀──────────────────────────────┘
│ (extension page, popup type) │   opened with chrome.windows.create
└──────────────────────────────┘
        Options page: API key (write-only), test-key button, privacy text
```

- **Service worker** does everything that needs the network or heavy parsing. The API key is only ever read here and never sent to page scripts.
- **Content script** is not declared in the manifest. The worker injects it with `chrome.scripting.executeScript` into `info.frameId` only after a menu click. Injection must be idempotent (a global "already loaded" guard), because the user may check several images on the same page.
- The content script only handles UI on the page. Put all injected UI in a **closed Shadow DOM** so page CSS cannot break it. Page scripts can still restyle, hide or move the host element, so the in-page UI is **never trusted for consent**: the OpenAI upload is confirmed in an extension-origin window.
- **Confirmation window:** `confirm.html`, an extension page opened with `chrome.windows.create({type: "popup"})`. It shows the image origin, type and size and the billing note, with Upload / Cancel. It does not load the image (no extra request). Shown before **every** upload; there is no "don't ask again".
- **Restricted frames** (`chrome://`, the Web Store, other extensions' pages, `about:blank`/`srcdoc` frames that cannot be injected): if injection fails, show the result in the same extension window instead of on the page.
- **Messaging is JSON-only.** Never put raw binary in a message.
- **`data:` URLs:** the worker fetches them directly.
- **`blob:` URLs:** only the page can read them. The worker asks the content script (`readBlob`), which fetches the blob and replies base64-encoded. Cap this path at 45 MiB (60 MiB base64, under the 64 MiB message limit). A revoked blob URL gives `fetch_failed`.

### Messages and storage
Defined in `src/shared/types.ts` (add new message types there first):

```ts
// worker -> content script
type CheckUpdate =
  | { type: "checkUpdate"; checkId: string; srcUrl: string; status: "checking" }
  | { type: "checkUpdate"; checkId: string; srcUrl: string; status: "done"; result: CheckResult; openai: OpenAiAvailability }
  | { type: "checkUpdate"; checkId: string; srcUrl: string; status: "failed"; error: CheckError };
type OpenAiAvailability = { available: true } | { available: false; reason: "no_key" };
// worker -> content script, request/response
type ReadBlob = { type: "readBlob"; checkId: string; url: string };        // reply: { ok: true; base64: string } | { ok: false }
// content script -> worker
type OpenAiRequest = { type: "openaiRequest"; checkId: string };            // worker validates sender.tab.id/frameId against the stored check
// confirmation window -> worker
type ConfirmUpload = { type: "confirmUpload"; checkId: string; confirmed: boolean };
// options page -> worker, request/response
type TestKey = { type: "testKey" };                                         // reply: { ok: true } | { ok: false; error: OpenAiError }
type KeyStatus = { type: "keyStatus" };                                     // reply: { hasKey: boolean }
```

Storage:
- `chrome.storage.local`: `{ apiKey?: string }`. The worker calls `chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })` on every start, so content scripts cannot read it. The options page writes or clears the key and never reads it back.
- `chrome.storage.session`:
  - `check:<checkId>`: `{ checkId, srcUrl, frameUrl, tabId, frameId, imageHash, mediaType, size }`, written when the local check finishes. A `data:` `srcUrl` is stored with its payload removed (`data:<media>,`) — the payload is the image itself and would otherwise count as cached bytes and count against the 10 MiB session quota. The upload flow re-reads `data:` images from the page like `blob:` ones (#16).
  - `result:<imageHash>`: `CheckResult`.

### Tech choices
- TypeScript, Vite (or esbuild) multi-entry build, Vitest for unit tests.
- `@contentauth/c2pa-wasm` for Content Credentials, pinned to an exact version in `package.json` (no `^`/`~`; 0.x releases change the API and the settings format). Upgrade deliberately, with the fixture tests as the gate. Called via `WasmReader.fromBytes` directly in the service worker, always with remote fetches disabled (section 2). Needs `'wasm-unsafe-eval'` in the extension CSP and the `.wasm` bundled in the extension. **Static import only** — dynamic `import()` is banned in the service worker global scope (verified by the M0 spike, section 2; enforced by the `no-dynamic-import` rule). Initialise lazily inside the event handler (module service workers do not allow top-level `await`; listeners must be registered synchronously). Call `free()` on readers.
- No C2PA trust list in v0.1 (bundling one goes stale; downloading one breaks the no-extra-requests rule). Locally read issuer and model are shown as **claimed (signer not verified)**.
- XMP: a small own scanner that finds the XMP packet (`<x:xmpmeta` … `</x:xmpmeta>`) in the raw bytes, which works for JPEG, PNG (uncompressed iTXt), WebP, GIF and AVIF/HEIC alike. A prefix is only a local alias, so the property is matched by its namespace URI: Adobe's `Iptc4xmpExt:` and Exiv2's `iptcExt:` are the same property. Compressed PNG text chunks are not supported (documented limitation). No XMP library.
- No remote code, no analytics, no external fonts.

### Planned file layout
```
/
├─ manifest.json
├─ package.json, tsconfig.json, vite.config.ts, vitest.live.config.ts
├─ _locales/en/messages.json
├─ _locales/fi/messages.json
├─ src/
│  ├─ background/
│  │  ├─ index.ts            # menu registration, injection, message router
│  │  ├─ check.ts            # orchestration: fetch -> sniff -> cache -> local checks -> verdict -> notify
│  │  ├─ fetchImage.ts       # download bytes, timeout, streaming size limit
│  │  ├─ sniff.ts            # magic-byte media type detection
│  │  ├─ c2pa.ts             # c2pa-wasm call + result mapping
│  │  ├─ xmp.ts              # XMP packet scanner + DigitalSourceType mapping
│  │  ├─ openai.ts           # request building, response parsing, error mapping
│  │  ├─ openaiFlow.ts       # confirmation, re-fetch, upload, merge
│  │  ├─ verdict.ts          # verdict from signals, merge OpenAI result
│  │  └─ cache.ts            # session cache of checks and results
│  ├─ content/
│  │  ├─ index.ts            # injected entry, idempotent guard, find <img> for a URL, readBlob
│  │  ├─ badge.ts            # TÄ badge overlay
│  │  └─ popup.ts            # result popup, toasts (Shadow DOM)
│  ├─ confirm/               # confirmation / fallback result window (extension page)
│  ├─ options/
│  │  ├─ options.html
│  │  └─ options.ts
│  ├─ assets/sample.png      # tiny image without provenance, for the test-key button
│  └─ shared/
│     ├─ types.ts            # CheckResult, errors, messages, storage shapes
│     └─ i18n.ts             # getMessage wrapper; key naming convention
└─ test/
   ├─ fixtures/              # see section 8
   ├─ live/*.live.ts         # only run by npm run test:live
   └─ *.test.ts
```

### Manifest outline (MV3)
- `permissions`: `contextMenus`, `storage`, `activeTab`, `scripting` (~~add `offscreen` only if the C2PA spike needs it~~ not needed: the spike proved c2pa-wasm runs in the worker).
- `host_permissions`: `https://api.openai.com/*`.
- `optional_host_permissions: ["<all_urls>"]`, requested once at first use ("Allow the extension to download images you check"). Needed because `activeTab` covers only the main frame's origin; images from another origin (CDN) and cross-origin iframes need it.
- No `content_scripts` entry. No `externally_connectable`.
- `content_security_policy.extension_pages`: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`.
- `background.service_worker` (type module), `options_ui`.
- `default_locale: "en"`, `name`/`description` via `__MSG_...__`.
- `minimum_chrome_version`: the owner supplies the Chromium version of the current Brave release in M0.

---

## 4. Check pipeline (service worker)

Triggered only by a context-menu click. Input: `info.srcUrl`, `info.frameUrl`, `tab.id`, `info.frameId`. A new `checkId` is created per click.

1. **Host permission.** Needed for the frame origin (injection) and the image origin (fetch); `data:` and `blob:` image URLs need none. `permissions.contains` does not reflect the `activeTab` grant (measured, section 2), so it cannot decide whether to prompt. Compare the image's origin with the tab's main-frame origin: if they differ and `contains` is false for the image origin, call `permissions.request` for `<all_urls>` as the first thing in the `onClicked` handler, with no `await` before it (it works there and shows the Brave prompt; **measured by the owner in Brave 2026-11-10: an `await` before the call — even an awaited `permissions.contains` — drops the user gesture and `request` throws "This function must be called during a user gesture"**). Same-origin images need no request. An already-granted permission resolves `request` `true` without prompting (Chromium keeps granted permissions across removes), so no `contains` pre-check is needed to suppress redundant prompts. Declined: `permission_denied`.
2. **Inject the UI script** into the frame and send `checkUpdate {status: "checking"}`. If injection fails, use the extension window for the result.
3. **Fetch bytes.** `fetch(url, {credentials: "omit", headers: {Accept: <Brave's image Accept value>}, signal})`. Use one 25 s deadline for the whole download, headers and body (`timeout`; Chrome stops the worker at 30 s, and a body that trickles in past that point also loses it, measured in section 2). Stop reading once more than 50 MiB has arrived (`too_large`; do not download everything and then check). `blob:` bytes come from the content script (section 3). A fetch that throws because the image's host sends no CORS header, while the origin is not covered by host permission, is `permission_denied` (for example `preview.redd.it` with `activeTab` only). Other non-2xx or network failure: `fetch_failed` with the "the site blocked the download" hint (hotlink protection, login-only images).
4. **Sniff** the media type from magic bytes (never `Content-Type` or the extension). Local checks run for PNG, JPEG, WebP, GIF, AVIF and HEIC; anything else (unknown bytes, SVG, BMP): `unsupported_type`. Compute SHA-256.
5. **Cache lookup** by SHA-256 (`result:<hash>`). If found, use it.
6. **Local checks** (free, offline, nothing leaves the machine):
   - C2PA: `WasmReader.fromBytes(mediaType, bytes, '{"verify":{"remote_manifest_fetch":false,"ocsp_fetch":false}}')`. Mapping in section 4 "Result model".
   - XMP: scan for the XMP packet and read `DigitalSourceType` from the IPTC Extension namespace (match on the IPTC URI ending; the property prefix is resolved from the packet's `xmlns` declarations, so `Iptc4xmpExt:` and `iptcExt:` both work). Generator names in `xmp:CreatorTool` / software fields are a weak hint only.
7. **Verdict, cache, notify.** Compute the verdict, write `result:<hash>` and `check:<checkId>`, send `checkUpdate {status: "done"}` with `openai` availability (`no_key` if no key is stored; the media type does not disable the button, see step 8.4).
8. **OpenAI check** (only after the user clicks the popup button):
   1. Content script sends `openaiRequest {checkId}`. The worker loads `check:<checkId>` and checks that `sender.tab.id` and `sender.frameId` match. Missing record (browser restarted, extension reloaded): `check_expired` ("check the image again").
   2. The worker opens the confirmation window. Nothing is uploaded unless the user clicks Upload there.
   3. The worker fetches the stored `srcUrl` again (or asks for the blob again), under the same 25 s deadline as step 3 and checks the SHA-256 against the record (`hash_mismatch` otherwise; no upload).
   4. If the bytes are AVIF or HEIC (not accepted by OpenAI; GIF is accepted as `image/gif`), the worker fetches again with `Accept: image/webp,image/png,image/jpeg`. If the server returns an accepted type, that version is uploaded and the result is marked `serverConverted: true` (the popup says the server may have re-encoded the image, which can remove signals). If not: `unsupported_type`. The hash check does not apply to this second fetch.
   5. Upload the bytes with the sniffed media type (section 2), with a 25 s deadline for the whole request (`timeout`); a slower upload would lose the worker (section 2). Parse the response, merge into the cached result, send `checkUpdate {status: "done"}`. OpenAI errors are shown but never cached.
9. **Interrupted checks.** If the content script gets no `done`/`failed` within 60 s of `checking` (worker stopped), it shows "Check interrupted, try again".

### Cache
- `chrome.storage.session` only (cleared when the browser closes; image hashes are not kept as long-term history). So "not sent twice" is best-effort within one browser session: the worker also keeps the uploads it has made in memory, so a result entry that was never written (session quota) is still not repeated; only a worker stopped mid-upload can send that one image again.
- Store results and check records only, never image bytes.
- Whole-check failures (`CheckError`) and OpenAI errors are never cached, so a retry really retries. Local signal-level errors (for example a corrupt manifest) are deterministic and are cached with the result.
- No "check again" in v0.1: a cached result is shown as is.

### Result model
```ts
interface CheckResult {
  imageHash: string;
  mediaType: string;
  verdict: "ai_signal" | "no_signal" | "incomplete";
  localC2pa: {
    manifest: "absent" | "present" | "invalid" | "remote_unfetched" | "error";
    aiAction: boolean;                 // see TÄ rule
    integrity?: "verified" | "unverified"; // set only when a manifest was found; see below
    claimedIssuer?: string;            // from the signing certificate; not verified without a trust list
    claimedModel?: string;             // softwareAgent "name / version"
    generatedAt?: string;
  };
  localXmp: { state: "detected" | "not_detected" | "error"; digitalSourceType?: string; generatorHint?: string };
  openai:
    | { state: "not_checked" }
    | { state: "done"; serverConverted: boolean;
        c2pa: { outcome: "detected" | "not_detected"; validation?: "trusted" | "valid" | "invalid" | "not_present"; issuer?: string; model?: string; generatedAt?: string };
        synthid: { outcome: "detected" | "not_detected"; model?: string; generatedAt?: string } };
}

type CheckError = { code: "permission_denied" | "fetch_failed" | "timeout" | "too_large" | "unsupported_type" };

type OpenAiError = {
  code: "no_key" | "cancelled" | "check_expired" | "hash_mismatch" | "unsupported_type" | "fetch_failed" | "timeout"
      | "http_400" | "http_401" | "http_404" | "http_4xx" | "http_5xx" | "rate_limited" | "network" | "bad_response"
      | "invalid_key"; // the stored key cannot be sent as a header value (fetch would throw before sending)
  retryAfterSec?: number;
};
```

C2PA mapping:
- `JumbfNotFound` → `absent`. `RemoteManifestUrl(...)` → `remote_unfetched`. Other parser errors (`InvalidAsset`, …) → `error`.
- `validation_state` `Valid` or `Trusted` → `present`; `Invalid` → `invalid`.
- `aiAction` is true if the active manifest, or an ingredient manifest that the active manifest references and whose own validation passed, has an action whose `digitalSourceType` ends in `trainedAlgorithmicMedia` or `compositeWithTrainedAlgorithmicMedia`.
- `integrity` is `verified` when the validator reported `claimSignature.validated` **and** `claimSignature.insideValidity` **and** one hard-binding match (`assertion.dataHash.match`, `bmffHash.match`, `boxesHash.match` or `collectionHash.match`), **and** every failure — in the active manifest and in every ingredient delta — is tolerated; `unverified` otherwise. It is set only for `present` and `invalid`, because there is no binding to assess for the other states.
- Tolerated failures are an allowlist, so an unrecognised code fails closed (including a component hash mismatch, and any code a future c2pa-wasm adds):
  - `signingCredential.untrusted`, and the `cawg.x509.`/`cawg.identity.` prefixes — the same set c2pa-rs tolerates.
  - `signingCredential.invalid` **only** when its `explanation` is one of the EKU messages c2pa-rs 0.91.7 can emit (`crypto/cose/certificate_profile.rs`): "certificate missing required EKU", "…missing digitalSignature EKU", "…missing mandatory EKU", "…'any' EKU not allowed", "…invalid set of EKUs", "the certificate contains an invalid extended key usage (EKU) value". Every other profile failure (key length, self-signed, expired) shares the `signingCredential.invalid` code, so the explanation is what tells the EKU case apart; a c2pa-wasm bump that rewords a message fails closed rather than open.
  - `claim.malformed` **only** when the entry's `url` points into `/c2pa.assertions/`. The code's documented meaning is "the claim cbor is invalid", which is more severe than the cause observed on the Microsoft fixture (a vendor soft-binding assertion c2pa-rs cannot decode); a failure naming the claim box itself is never tolerated.

#### Why `integrity` exists (policy, decided 2026-11-15)

c2pa-wasm's `validation_state` collapses two unlike things into `Invalid`:

1. **A broken binding** — the image bytes no longer match the claim, or the claim signature does not validate. The AI claim is not evidence about these bytes.
2. **A signer certificate outside the C2PA profile** — the signature and the data hash both verify, but the signer's certificate is rejected, for example for an EKU the profile does not accept.

Both land in the failure list, so `Invalid` alone cannot tell them apart. The status codes can. Verified against c2pa-rs 0.91.7 (`sdk/src/validation_results.rs`, `validation_state` and `is_tolerated_manifest_failure_code`; the codes are the standard status codes of the C2PA specification):

- **Tampering withholds the match code.** Flipping one byte of `ai-test-halloween.png` moved `assertion.dataHash.match` out of `success` and added `assertion.dataHash.mismatch` to `failure`. Requiring a match code as positive evidence is therefore what keeps a broken binding out of the verdict.
- **A rejected signer keeps the match code.** `ai-microsoft-bunny.jpg` (Bing Image Creator, signed "Microsoft Corporation") reports `claimSignature.validated`, `claimSignature.insideValidity` and `assertion.dataHash.match` alongside failures `signingCredential.invalid` ("certificate missing required EKU") and `claim.malformed`, and its leaf certificate carries `1.3.6.1.4.1.311.76.59.1.9` where the accepted OpenAI and Google files carry `c2pa-kp-claimSigning` (`1.3.6.1.4.1.62558.2.1`).
- **BMFF containers bind differently.** AVIF and HEIC use `bmffHash`, not `dataHash`; an integrity check that only looked for `dataHash.match` would silently drop TÄ for them.
- **An altered assertion is a separate attack.** Changing one byte inside the `c2pa.actions` assertion (the softwareAgent name) leaves the claim signature *and* the image data hash valid — the image is untouched and the claim's own bytes are untouched — so only the assertion's hashed URI reveals it. Measured: `assertion.hashedURI.match` for that assertion became `assertion.hashedURI.mismatch` while `claimSignature.validated` and `assertion.dataHash.match` stayed in `success`. An earlier version of this check required specific mismatch codes and so missed it; the allowlist covers it instead, along with every code not named.
- **Ingredients are a third axis.** c2pa-rs's own validity test also requires that no ingredient delta carries a non-tolerated failure (0.91.7 `validation_results.rs`, the `ingredient_deltas` clause), so a mismatch reported only there still makes the store `Invalid`. Checking only `activeManifest.failure` therefore reported `verified` for a store c2pa-rs had judged invalid; the allowlist now covers `ingredientDeltas[].validationDeltas.failure` too.

This is a deliberate departure from c2pa-wasm's own verdict for case 2: the library calls such a manifest invalid, and we treat it as a signal because the binding is cryptographically intact. The `present` arm of the TÄ rule below is kept as well, so a manifest the validator accepts still counts even if its binding code is one we do not list.

### TÄ rule
`verdict = "ai_signal"` if any of:
- `localC2pa.aiAction` and (`localC2pa.manifest === "present"` or `localC2pa.integrity === "verified"`).
- `localXmp.state === "detected"` (DigitalSourceType ends in `trainedAlgorithmicMedia` or `compositeWithTrainedAlgorithmicMedia`). The popup labels it as unsigned metadata.
- OpenAI `c2pa.outcome === "detected"` with validation `trusted` or `valid` (same validation policy as local).
- OpenAI `synthid.outcome === "detected"`.

Otherwise `verdict = "incomplete"` if `localC2pa.manifest` is `error` or `remote_unfetched`, or `localXmp.state === "error"`; else `"no_signal"`.

Not an AI signal (show details in the popup, no TÄ):
- A C2PA manifest from a non-AI source (for example a camera).
- A C2PA manifest with AI actions whose **binding is broken** (`invalid` and `integrity === "unverified"`): the bytes no longer match the claim, so the claim says nothing about this image. Shown as "manifest present but did not verify; the image may have been edited".
- `algorithmicMedia` and `compositeSynthetic` (not machine-learning generated by IPTC definition).
- Generator-name hints in software fields.

An AI signal **with** a caveat (TÄ, but the popup must qualify it):
- A manifest whose binding is intact while the signer certificate is outside the C2PA profile (`invalid` and `integrity === "verified"`). Shown as "manifest verified, but the signer certificate is not in the C2PA profile", together with the claimed issuer.

---

## 5. UI behaviour

**Trigger:** one context menu item on images: title "Check for AI signals" / "Tarkista tekoälyn merkit". Uses `contexts: ["image"]`; click info gives `srcUrl`, `frameUrl` and `frameId`. The worker restarts constantly (any event, ~30 s idle), so registration must be idempotent: `contextMenus.removeAll(() => create(...))` — a bare `create()` logs `Cannot create item with duplicate id` on every restart (seen in the M0 spike).

**Known limitation:** on sites that lay a transparent element over images (for example Instagram, Pinterest), the right-click hits that element, so the browser does not offer the image menu item. Workaround for users: open the image in its own tab and right-click it there. State this in the README.

**States shown on the image**
- Checking: small spinner over the image corner.
- AI signal found: **TÄ** badge over the image corner (tooltip "Tekoäly" / "AI signal found (tekoäly)"); clicking it opens the popup.
- No signal: no badge. A brief toast "No AI signal found. This does not prove the image is human-made." and the popup.
- Check incomplete: no badge; popup explains which check could not finish.
- Error: toast with a short message. For 429, show the retry time when the response carried a `Retry-After` header; when it did not (the observed case), say "try again later" rather than inventing a number or parsing the sentence in the body (section 2).

**Popup content** (Shadow DOM, closes on Esc / outside click)
- Headline: "AI signal found", "No AI signal found" or "Check incomplete".
- Three labelled lines, each with state and details:
  - "Content Credentials (C2PA)": local result (issuer and model shown as claimed, signer not verified). Three distinct states, and the wording must not run them together:
    - validated ("manifest present", issuer and model);
    - did not verify — the binding is broken, so "manifest present but did not verify; the image may have been edited";
    - profile failure — the binding is intact but the signer certificate is not in the C2PA profile, so "manifest verified, but the signer certificate is not in the C2PA profile" (§4). This state still shows TÄ.
    - "manifest stored elsewhere, not downloaded" for `remote_unfetched`.
    After an OpenAI check, show OpenAI's result as its own line with its validation state and issuer — never as "verified by OpenAI": a *third-party* manifest can come back `validation_state: "trusted"` (observed: a Google-signed file), so that word would read as OpenAI vouching for another vendor's image (§2).
  - "Metadata (XMP, unsigned)".
  - "Watermark (SynthID, via OpenAI)": "not checked" plus the "Check with OpenAI" button (disabled with the reason if no key), or the result. If `serverConverted`, say the server may have re-encoded the image.
- Always show the caveat line: "No signal does not mean the image is human-made."
- Next to the OpenAI result: "OpenAI detects only OpenAI signals."

**Page scripts must not be able to trigger uploads.** Button handlers in the injected UI ignore events where `event.isTrusted` is false, and the upload itself is only confirmed in the extension window.

**Finding the element for a URL:** the content script is injected after the click, so it cannot know which element was right-clicked. It looks in its frame for `<img>` elements whose `currentSrc` or `src` matches `srcUrl` and badges all of them. If none match (CSS background images, `<picture>` edge cases), show the popup in a fixed corner of the viewport and skip the badge.

**Cross-origin iframes (decided 2026-11-09):** with `activeTab` only, a menu click on an image in a cross-origin iframe falls back to the extension result window (observed in Brave in M1 manual testing; the injection error text was not captured). Accepted as the behaviour for M1, which requests no host permission. From M2 the planned `optional_host_permissions` flow (section 3, section 4 step 1) is requested at first use; once granted, a cross-origin iframe can be injected (measured, section 2), so the window fallback remains only for frames that cannot be injected. The result window must show the full result, not only the popup content. Same-origin iframes and the top frame get the in-page popup. Repeated fallback clicks focus the one existing window.

**Badge persistence:** keep badges only for the life of the page (a `WeakMap` of element to result inside the injected script). Do not store browsing history.

---

## 6. API key, privacy and safety

- Options page field for the OpenAI API key (password-type input). **Write-only:** it shows "key saved" / "no key" (from the worker's `keyStatus`) and a clear button; it never reads the key back.
- "Test key" button: the worker uploads the bundled tiny sample (`src/assets/sample.png`, no provenance) and reports success/401/404/429. The button text says it sends a sample image to OpenAI, that checks are currently free but strict rate limits apply, and that it sends the sample rather than the user's image; clicking it is the confirmation.
- Store in `chrome.storage.local` with access level `TRUSTED_CONTEXTS` (not `sync`). Read only in the service worker. Never log it, never put it in URLs, never send it to content scripts.
- Advise users in the options text to create a **dedicated project key with a spend limit** in the OpenAI dashboard.
- **Confirmation in the extension window before every OpenAI upload:** "This image will be sent to OpenAI to check for provenance signals. Checks are currently free but subject to strict rate limits." No "don't ask again".
- Uploaded content is "not stored unless legally required and is not used to train OpenAI models" (OpenAI Help Center, checked 2026-11-14). Used verbatim in the options privacy text.
- The extension makes no network requests other than: fetching the image the user chose, and the OpenAI call the user confirmed. c2pa-wasm remote fetches are always disabled.
- Privacy section in the options page and README, stating exactly this.
- Handle `data:`/`blob:` and cross-origin fetch failures gracefully (explain that the site blocked the download).
- Never try to evade or reverse watermarks (OpenAI's usage guidance forbids repeated queries to do so). Cache by hash so the same image is not re-sent.

---

## 7. Internationalisation

- `_locales/en` and `_locales/fi`. All user-visible strings through `chrome.i18n.getMessage` via `src/shared/i18n.ts`, from the first UI issue on (no hardcoded strings at any stage).
- Badge text is the literal **TÄ** in both locales. Tooltip "Tekoäly" (fi) and "AI signal found (tekoäly)" (en).
- Before release, check the final Finnish wording used in the EU Code of Practice icon annex (the EU "AI" icon is localised per language) and align the badge/tooltip if it differs. **Checked 2026-12-29 (§10 Q4):** the Annex uses "AI" and defines no Finnish localisation; TÄ stays.

---

## 8. Testing

**Fixtures** (`test/fixtures/`):
- `ai-test-halloween.png`: original ChatGPT image. Expect OpenAI c2pa `detected` (trusted) and synthid `detected`. Expect local C2PA `present` with an AI action, claimed issuer "OpenAI OpCo, LLC", claimed model "ChatGPT / gpt-image".
- `ai-tes-iceland.jpg`: phone photo. Expect local C2PA `absent`, XMP `not_detected`, OpenAI both `not_detected` with c2pa `not_present`.
- `ai-meta-bunny.jpg`: Meta AI image. Expect local C2PA `absent` (no manifest at all) and XMP `detected` alone — the file carries the IPTC `DigitalSourceType` `trainedAlgorithmicMedia` as loose XMP, under Exiv2's `iptcExt:` prefix (not `Iptc4xmpExt:`), with no `CreatorTool`. This is the fixture that pins the XMP path: it is the only signal, so the verdict is `ai_signal` from XMP or not at all.
- `ai-gemini-bunny.jpg`: Google Gemini image. Expect local C2PA `present` with an AI action, `integrity: "verified"` and claimed issuer "Google LLC" (signer certificate CN "Google Media Processing Services", EKU `c2pa-kp-claimSigning`). OpenAI reports `not_detected` for both signals — the API does not see Google's SynthID (section 2).
- `ai-microsoft-bunny.jpg`: Microsoft Bing Image Creator image. Expect local C2PA **`invalid`** with an AI action and `integrity: "verified"`, claimed issuer "Microsoft Corporation", claimed model "Bing Image Creator" (section 4, "Why `integrity` exists"). This is the fixture for the profile-failure row: a real AI image whose signer certificate is outside the C2PA profile, which must still show TÄ with the caveat. OpenAI reports `not_detected` for both signals.
- Tampered copies are **not** committed; `test/helpers/images.ts` builds them, each differing from a real fixture by one byte. They exist to pin the two failure modes separately: `tamperPngDataHash` and `tamperJpegScan` alter the image data (`assertion.dataHash.mismatch`, the PNG and JPEG containers), while `tamperText` alters the `softwareAgent` name inside an assertion (`assertion.hashedURI.mismatch`) and leaves the image and the claim untouched.
- `ai-test-halloween-resaved.jpg`: JPEG re-save of the halloween image (metadata stripped, made outside the extension). Expect local C2PA `absent`, XMP `not_detected`, OpenAI c2pa `not_detected` and synthid `detected`.
- `openai-halloween.json`, `openai-iceland.json`, `openai-halloween-resaved.json`: real OpenAI responses, used as parser fixtures.
- Small test inputs (XMP packets in JPEG/PNG/WebP/GIF containers, a PNG with a remote manifest reference, truncated files) are built by test helpers in code, not committed as files. Do **not** commit a file over 50 MiB: test the size limit with a fake stream.

**Unit tests (Vitest):** magic-byte sniffing, XMP scanning in every container, C2PA mapping (runs `@contentauth/c2pa-wasm` in Node against the fixtures; asserts that `fetch` is never called, including for the remote-reference PNG), verdict (every row of the TÄ rule and the not-an-AI-signal cases), OpenAI request building, response parsing and error mapping, streaming size limit, cache rules, OpenAI flow decisions (expired check, sender mismatch, hash mismatch, server conversion, cancel).

**Rules test:** `test/rules.test.ts` scans `src/`, `_locales/` and `manifest.json` for broken hard rules (re-encoding APIs, hand-set `Content-Type`, `image/jpg`, c2pa-wasm without remote fetches disabled, `apiKey` outside the worker and options page or in a log call, forbidden result words, differing locale keys, dynamic `import()` in the service worker, `content_scripts`/`externally_connectable`, a "don't ask again" control in the confirmation window). Each rule is a pure function with a test that feeds it a known-bad snippet, so a rule that silently matches nothing is caught.

**CI:** GitHub Actions runs `npm ci`, `typecheck`, `test` and `build` on every pull request and on pushes to `main`.

**Mutation testing (issue #30):** `npm run test:mutation` runs Stryker (`@stryker-mutator/core` with the Vitest runner and the TypeScript checker) over the unit-tested pure logic to check the tests detect faults, not just execute lines. The browser/injection surfaces that PLAN §8 covers manually are excluded (see `stryker.config.mjs`). The full, gated run (break 90%) is local or manual; `npm run test:mutation:changed` runs a report-only, changed-files-only version on every pull request (`ci.yml`). The manual `Mutation testing` workflow uploads `reports/mutation/` as an artifact.

**Mocking:** mock `fetch` for the OpenAI endpoint. No real API calls in `npm test`. `npm run test:live` uses a separate Vitest config that includes only `test/live/*.live.ts`; it reads `OPENAI_API_KEY` from the environment, checks the two fixtures against `test/fixtures/openai-*.json`, exits non-zero with a message when the key is missing, and never prints the key.

**Manual test checklist** (run by the owner in Brave with the extension loaded via `brave://extensions` > Developer mode > Load unpacked):
0. M0: `dist/` loads with no errors on `brave://extensions`; the service worker starts and the options page renders its strings (i18n fill, `setAccessLevel` succeeds).
1. Right-click an image on a normal site: menu item appears; non-image elements do not show it.
2. Works in a tab that was already open before the extension was installed or reloaded.
3. Works for an image inside a same-origin and a cross-origin iframe (badge appears in the right frame).
4. Checking a second image on the same page works (injection is idempotent, no duplicate UI).
5. Image from a different origin (CDN): host permission prompt appears once and the fetch works; declining shows a clear message.
6. Restricted page (for example the Web Store): result appears in the extension window.
7. Brave Shields on and off: note any difference in image fetching.
8. Dark mode and light mode pages: popup and badge stay readable.
9. No key set: OpenAI button disabled with an explanation. Wrong key: clear 401 message. Rate limit: shows the retry time when a `Retry-After` header was sent, otherwise a plain "try again later".
10. OpenAI upload always opens the confirmation window; Cancel uploads nothing.
11. AVIF image from a CDN: OpenAI check uses the server-converted version and the popup says so.
12. Halloween re-saved JPEG: local checks find nothing; the OpenAI check finds SynthID and shows TÄ.
13. M1: popup closes on Esc and on a click outside it (in a normal page and in an iframe).
14. From M2 (M1 never badges, the worker only sends `checking`): the TÄ badge follows its image on scroll and resize, and is hidden while the image is outside the viewport.
15. M1: after `chrome://extensions` → reload extension, a menu click on an already-open page still injects and shows the checking spinner over the image (or the corner checking popup when no element carries the URL), with no stale state.
16. M1: the placeholder result view in the extension window (`?view=result`) renders headline and caveat in both UI languages.
17. M1: a page script dispatching synthetic click, mousedown or Escape events does not open or close the popup; a page rule like `div { transform: translateZ(0) }` does not displace the popup.
18. M1: check an image in the main frame, then one in an iframe (and the reverse): only the newest popup stays.
19. M2: right-click a `blob:` image (e.g. canvas `toBlob` → `<img src=blob:…>`) twice in a row on the same page: the first check reads the blob (no `fetch_failed`), and the worker logs one `image collected` line per check (no duplicate reads from stacked listeners).
20. M2: decline the permission prompt on a cross-origin image: the extension window opens with the localized "access not allowed" text (no content script exists yet). Block or break an image download after injection: a toast shows the localized error and the spinner is cleared (every terminal outcome except a TÄ result shows the popup, PLAN §5). Then check an image on a restricted page (e.g. the Web Store) with that result window still open: it switches to the checking view instead of keeping the old permission error.
21. M2: right-click an image inside a cross-origin iframe (including a `data:` image there): the permission prompt appears once, then the in-page popup shows in that frame.
22. M2: decline-then-allow cycle: after granting `<all_urls>` once, a second cross-origin image click shows no second prompt (measures the "request resolves true silently when already granted" claim).
23. M2 (#13): click the TÄ badge on a flagged image: the popup opens with the headline, the claimed issuer (a name, not a literal `$1`) and the "no signal does not mean human-made" caveat. An AI-signal result does not open the popup by itself (PLAN §5) — the badge is the only way in.
24. M2: start a check on a slow image, then check another: the first result never replaces the second popup.
25. M2: an image flagged earlier whose recheck is `incomplete` keeps its TÄ badge; a recheck that finds no signal removes it.
19. M1: when the result window is the fallback, repeated menu clicks focus the one window instead of opening more.
26. M3 (#16): with the extension loaded, check the same image twice in one browser session and confirm the session cache is populated (`chrome.storage.session` in the worker DevTools) and cleared after a browser restart; entries must never contain image bytes.
27. M3 (#20): check the same image twice in a session: both checks finish and the second is served from `chrome.storage.session` (`result:<hash>` present in the worker DevTools); an image whose only AI signal is XMP `DigitalSourceType` shows TÄ (`test/fixtures/ai-meta-bunny.jpg` is such a file: no C2PA at all, loose XMP under the Exiv2 prefix `iptcExt:`). The second check still downloads the bytes (the SHA-256 key needs them); the cache skips the local C2PA/XMP work, which has no log line of its own.
28. M4 (#18, #11): open the confirmation window from the worker console — `brave://extensions` → the extension card → "service worker" → Console, then `chrome.windows.create({ type: "popup", url: chrome.runtime.getURL("src/confirm/confirm.html?view=confirm&checkId=c1&origin=https%3A%2F%2Fexample.com&mediaType=image%2Fjpeg&sizeBytes=459248"), width: 420, height: 320 })`. (Typing a `chrome-extension://…` URL into the address bar works too, but the real 32-character id must be substituted; the literal `<extension id>` placeholder is not a URL and the browser searches for it.) Expect: the origin, type and size lines render ("448.5 KiB"), the body says checks are currently free with strict rate limits and no longer mentions billing, the page console shows no errors, and dropping `origin` hides that line instead of showing "Image from: ". Adding `&converted=1` (or using `mediaType=image%2Favif`) shows the server-converted-copy note; without it that note is absent. Cancel, the window's ✕ and closing the tab all decline, and with no check `c1` open the worker ignores the answer (no error, nothing uploaded).
29. M4 (#10): open the options page (in current Brave it is under the extension card's **Details** → Extension options, or open `chrome-extension://<real id>/src/options/options.html` in a tab — substitute the actual 32-character id). Paste a key and save: the field empties, the status line says a key is saved, and the key survives a browser restart without ever being shown again. "Test key" with a valid key says the key works; with a wrong key it shows the 401 message; on a rate-limited key it shows the rate-limit message. "Clear key" returns the status to "no key saved" and disables the test button. Double-clicking "Test key" starts one upload, not two, and saving a different key (or clearing it) clears the previous verdict so no result is left describing a key that is no longer saved.
30. M4 (#11, needs #13's popup button): with a key set, a second OpenAI check of the same image in the same session returns the stored result and does not upload again (no second confirmation window).
31. M4 (#11, needs #13): closing the confirmation window with the window's own close button declines it (no upload), the same as Cancel.
32. M4 (#11, needs #13): a `data:` image (a page that embeds the bytes) is uploaded from the page's own copy rather than the payload-free cached URL, so the check ends with an OpenAI result instead of an error. When that result is TÄ, the badge appears on the `data:` image too — the worker's OpenAI done update repeats the URL without its payload, so the badge match uses the full URL the check saw. That also holds when the page's `data:` URL was too large to remember (over ~8 Mi characters) or its remembered entry was evicted: the badge the local check already placed is refreshed by the check's own id, validated against the stored form of the URL, rather than by matching the image again.
33. M5 (#13): `ai-test-halloween.png` and `ai-gemini-bunny.jpg` (a C2PA AI manifest) show "AI signal found" and the popup (opened by clicking the badge) with the C2PA line "Present and claims an AI-generated image." plus the claimed issuer and model, the XMP line, the SynthID line "Not checked." and the "Check with OpenAI" button, the "No signal does not mean the image is human-made." caveat, and no "real", "fake", "verified human" or "authentic" wording anywhere.
34. M5 (#13): `ai-microsoft-bunny.jpg` (profile failure) shows the C2PA line "The signature matches the file, but the signer certificate is not in the C2PA profile." with claimed issuer "Microsoft Corporation" and still TÄ; a tampered copy built by `test/helpers/images.ts` shows "Present but did not verify; the image may have been edited." with no TÄ; the remote-manifest helper PNG shows "Stored elsewhere, not downloaded." with headline "Check incomplete".
35. M5 (#13): `ai-tes-iceland.jpg` (nothing found) shows the toast "No AI signal found. This does not prove the image is human-made." and an automatically opened popup with all three lines reporting nothing found; `ai-meta-bunny.jpg` shows the XMP line claiming AI generation with its `DigitalSourceType` while the C2PA line reports that none was found.
36. M5 (#13, no key): with no key saved, the popup's "Check with OpenAI" button is disabled and the reason "No API key saved. Add one in the extension's options." appears next to it.
37. M5 (#13, with key): clicking "Check with OpenAI" opens the confirmation window (item 10); after Upload the popup updates — the SynthID line shows the result, the button is gone, and the note "OpenAI detects only OpenAI signals." is present. After an AI result (halloween, or the re-saved JPEG) the badge appears and clicking it reopens the popup with the OpenAI line visible (item 12). Checking `ai-gemini-bunny.jpg` or `ai-microsoft-bunny.jpg` shows the OpenAI C2PA line as "A Content Credentials manifest was found, but with no AI signal." with its validation state and claimed issuer — never "No Content Credentials manifest found.", and never a word like "verified" (the API reports a third-party manifest while flagging no OpenAI signal). Clicking the button again while a check is in flight does nothing (no second window, no second upload).
38. M5 (#13): during a check a small spinner appears over the image corner and follows the image on scroll, resize and reconnect; a no-signal check also shows the toast; an image whose host blocks the download shows a localized error toast and leaves no spinner behind.
39. M5 (#13): interrupt a check — `brave://extensions` → the extension card → "service worker" → stop the worker while a check is in flight (or block the image host so it never answers) — and the toast "Check interrupted, try again." appears about 60 s after "checking", with the spinner (and any corner "Checking…" popup) gone rather than animating on.
40. M5 (#13): Esc and an outside click close the new popup (which extends item 13), and a page script dispatching synthetic click, mousedown or Escape events neither opens the popup nor clicks the "Check with OpenAI" button (which extends item 17).
41. M5 (#13): the A → B → A sequence — check image A (TÄ, badge) and image B on the same page, then click A's badge and run "Check with OpenAI" on A. The popup updates with A's OpenAI result and A's badge is refreshed, because the frame follows the check the user opened and must not drop its completion as stale merely because B was checked in between. Starting yet another check afterwards supersedes A and drops its late update (no popup appears over the newer result). Also: click A's badge while B is still checking — B's spinner keeps animating and B's result (toast/badge) still arrives afterwards. Also: with A's OpenAI upload running, let B finish with no signal (B's toast and popup show) and then A's upload complete — A's badge and popup still update; and open A's badge while B is checking, then interrupt B — A's popup stays open, only B's spinner goes and the toast shows. If B's image has no matching element (a CSS background), B's corner "Checking…" popup also survives A's completion.
42. M5 (#13): in a short frame (check an image inside a ~300 px-tall iframe) or a window resized to a similar height, the popup scrolls inside itself so the "Check with OpenAI" button and the caveat stay reachable; the popup never runs off the bottom of the viewport.
43. M6: clicking the extension's toolbar icon opens the options page.
44. M6: keyboard and screen-reader pass: Tab reaches the TÄ badge on a flagged image, Enter and Space open the popup, focus moves into the popup and returns to the badge when it closes with Esc or an outside click; the badge announces as a button, the popup as a dialog labelled by its headline, and the spinner and toast as status messages.
45. M6: options and confirmation pages use the new shared stylesheet and stay readable in light and dark browser themes with a visible focus ring; the confirmation window opens with focus on Cancel so Enter does not upload; the options page shows the placeholder "Paste your key" / "Liitä avain tähän" and the new "Check that the key works" / "Tarkista, että avain toimii" heading instead of a duplicate "Test key".
46. M6: switch Brave's language to Finnish and check every surface (options, confirmation window, result window, popup, toasts, menu item, error messages) shows Finnish text with no English leftovers.
47. M7: in a fresh browser profile, unzip `isthisai-0.1.0.zip`, load the folder via Load unpacked, and check the extension appears with its icon and name, the options page opens from the toolbar icon, and a local check on `file://` works after enabling "Allow access to file URLs" (or on an `https://` page).

---

## 9. Milestones

**M0. Scaffold and spike**
- Repo, TypeScript, build, manifest, empty service worker, message and storage types from section 3, i18n wrapper, loads in Brave without errors.
- Spike (throwaway code written by the implementer, measurements run by the owner in Brave, results written into this plan):
  1. `@contentauth/c2pa-wasm` in the service worker: loads with `'wasm-unsafe-eval'` and lazy init, parses the halloween fixture with remote fetches disabled, no top-level `await` in the built worker, cold-start and parse time. ~~If it fails, try the offscreen document.~~ **Done 2026-11-08: it runs; recipe and owner timings in section 2.** Record the exact loader code and build config.
  2. Messaging: confirm a 60 MiB base64 string arrives via `tabs.sendMessage` reply.
  3. `chrome.permissions.request` inside `contextMenus.onClicked`: allowed or not. Does `permissions.contains` report the `activeTab` grant?
  4. Injection into a cross-origin iframe's `frameId` with only `activeTab`: works or fails.
  5. Worker survival: a 40 MiB download and a 40 MiB upload over a throttled connection (DevTools network throttling) taking over 30 s: does the worker survive? Does `setAccessLevel` work on `storage.local`?
  6. What `srcUrl` really is: right-click about 10 images on real sites (social feeds with thumbnails, lazy-loaded pages, `srcset`/`<picture>`, a login-only image). For each, record `srcUrl`, the element's `currentSrc` and natural size, whether it is a thumbnail of a larger original, and whether the worker can fetch it with `credentials: "omit"`.
  - **Items 2-6 done 2026-11-09:** results in section 2 under "Measured in Brave" (item 6 covers 4 images, no `blob:` case).
- Accept: extension loads; `npm run build` and `npm test` run; the spike results are recorded in section 2 and the plan is adjusted.

**Thin end-to-end path first.** M1 and M2 together deliver one working path on a real page (right-click → fetch → C2PA → verdict → TÄ or "No AI signal found" in the placeholder popup) before the rest is built around it.

**M1. Context menu and UI shell**
- Menu on images; on-demand injection into the clicked frame; idempotent guard; Shadow DOM host; popup with placeholder text; fake "TÄ" badge on matching images; extension-window fallback for restricted frames.
- Accept: right-click image shows TÄ badge and popup on a normal website, including in an iframe and in a tab opened before install.

**M2. Fetch, sniff and thin end-to-end path**
- Host permission flow, `fetchImage` with timeout and streaming size limit, magic-byte sniff, SHA-256, `data:`/`blob:` handling.
- C2PA check, verdict, and the orchestration that runs them and sends the result (no XMP, no cache yet).
- Accept: on a real page the halloween fixture shows TÄ with claimed issuer OpenAI and the phone photo shows "No AI signal found"; a cross-origin CDN image is fetched.

**M3. XMP and cache**
- XMP scanner and session cache, added to the M2 pipeline.
- Accept: an image with only XMP DigitalSourceType shows TÄ; checking the same image twice reuses the cached result.
- **Accept verified in Brave 2026-11-14 (owner-run, not by the implementer; covers §8 items 26 and 27):** `ai-meta-bunny.jpg` shows TÄ with "AI signal found" — the same file read "No AI signal found" before the prefix fix (#41). Seven clicks across two URLs produced seven `check:` records sharing one `imageHash`, and exactly one `result:a4da874c…` key holding `localXmp: {state:"detected"}` with `verdict: "ai_signal"`; no entry held image bytes, and `chrome.storage.session` was empty again after a browser restart. One limit: the criterion is met as §8 words it — `result:<hash>` present. A cache hit has no log line, so the skip itself stays unobserved, and a miss would rewrite the same key.

**M4. Options and OpenAI check**
- Options page, OpenAI request/response/error handling, confirmation window, OpenAI flow (re-fetch, hash check, server conversion), `test:live`.
- Accept: with a valid key, both fixtures give the expected results; errors display the right messages; the same image is not sent twice in a session.
- **Verified in Brave 2026-11-16 (owner-run, not by the implementer; covers §8 items 28 and 29):** the confirmation window renders the origin, type and size lines ("448.5 KiB"), the free-checks/rate-limits body with no billing wording, hides the `origin` line when it is absent, and shows the server-converted-copy note only with `converted=1`; Cancel, the ✕ and closing the tab all decline, and with no check open the worker ignores the answer. The options page empties the field on save, reports "A key is saved. It is never shown again, not even to you." and keeps the key across a browser restart with it never displayed, "Test key" reports "The key works." with a valid key and the 401 message with a wrong one, a double-click starts one upload, "Clear key" returns to "No key saved." and disables the test button, and saving a different key (or clearing) wipes the previous verdict.
- **Outstanding:** the rate-limit wording (§8 item 29, only reachable with a currently limited key; not exercised), and items 9, 11 and 30–32 — key error messages, AVIF server conversion and the remaining retry/close/`data:` edges. The core OpenAI check itself was exercised through the M5 popup on 2026-12-29 (see M5, item 37).

**M5. Result UI**
- Final popup layout with three lines, three headlines and caveats; toasts; interrupted-check message.
- Accept: every row of the TÄ rule renders sensibly; the re-saved JPEG shows "No AI signal found" locally and TÄ after the OpenAI check.
- **Implemented in #13 (no longer a placeholder popup):** the layout is rendered from a pure `popupModel(result, availability)`. Per PLAN §5 an AI-signal result shows only the badge (the popup opens on click), a no-signal result shows the toast and the popup, an incomplete result shows the popup, and a failure shows only a toast; §8 items 15, 20 and 23 were reworded for that change, and items 33–40 are the new manual checks. **Owner-run in Brave 2026-12-29 (not by the implementer):** the fixture checks behaved as expected, including the "Check with OpenAI" upload and result (covers items 33–37 and 12, with the badge/badge-click path in 23 and the confirmation window in 10). Not yet exercised: items 9, 11, 15, 20, 29 (rate limit), 30–32, 38–42.

**M6. i18n and polish**
- Finnish and English string review, tooltips, icons for the extension, error wording review, a11y (aria-labels, focus handling, contrast).
- Accept: switching browser language to Finnish shows Finnish UI everywhere.
- **Implemented 2026-12-29:** extension icons added and copied into `dist/icons`; toolbar action opens the options page; options page now has a "Check that the key works" heading (not a duplicate "Test key") and uses the previously unused key placeholder; en/fi wording fixes (`error_openai_invalid_key` jargon, fi `options_test_note` "mallikuvan", `toast_interrupted`, `popup_xmp_generator`, fi `error_openai_http_400`), fi key order matches en; shared `pages.css` with `color-scheme: light dark` and focus-visible rings; confirmation window focuses Cancel first; injected badge is a keyboard-operable `role="button"` with `aria-label` and focus ring, popup is a labelled `role="dialog"` that takes focus and returns it on close, spinner has an accessible name; new rules check `i18n-key-usage` (literal keys in source/HTML resolve in both locales). **Owner-run in Brave 2026-12-29:** items 43, 45 and 46 and the acceptance criterion passed (toolbar opens options, styling/dark mode/focus/placeholder/heading, Finnish UI everywhere); item 44's keyboard and focus path passed, but the screen-reader announcement itself (badge as button, popup as dialog, spinner/toast status) was **not exercised**. Also fixed after that run: the duplicate "free but strict rate limits" sentence in the privacy paragraph and the Finnish sample-image wording (commit `603abbe`); both still need a reload check.

**M7. Packaging**
- Production build, README (install from zip via Load unpacked, usage, privacy, limits: overlay images, hotlink-protected images, `file://` images need "Allow access to file URLs", compressed PNG XMP not read, OpenAI detects only OpenAI signals), version 0.1.0 zip. No store listing.
- Accept: fresh-profile install works from the zip.
- **Implemented 2026-12-29:** README expanded with install, usage, privacy/network, known limits (including the CDN-resized derivative caveat and compressed PNG XMP), development and packaging instructions; production build runs clean; release zip built from `dist/` as `isthisai-0.1.0.zip` (contents at zip root, `manifest.json` included). **Verified in Brave 2026-12-29 (owner-run, not by the implementer):** §8 item 47 passed and the fresh-profile acceptance criterion is met — the zip unzips and loads via Load unpacked in a fresh profile, with the icon, name, options page and a local check working.

---

## 10. Open questions to resolve during implementation

1. ~~M0 spike results (section 9, M0).~~ **Done 2026-11-09:** results in section 2 ("Measured in Brave"); `blob:`/`data:` images were not measured.
2. ~~Exact pricing and default rate limits of the Content Provenance API.~~ **Resolved 2026-11-14:** checks are free and subject to strict (unpublished) rate limits; the pricing page has no entry for the endpoint. The confirmation and test-key text warn about rate limits, not billing (section 2, section 6).
3. ~~Does the OpenAI SynthID check also detect Google/other partner watermarks via this API?~~ **Resolved 2026-11-15:** measured on a Gemini-generated image — `synthid` `not_detected`. The API detects OpenAI signals only, so the UI text stands (section 2). Caveat recorded there: one download does not prove Google's watermark is absent, only that OpenAI did not detect it.
4. ~~Final Finnish label from the EU Code of Practice icon annex.~~ **Resolved 2026-12-29:** Annex 1 of the Code of Practice uses the capitalised acronym "AI" (variants "AI + GENERATED", "AI + MODIFIED") and permits a national-language version where appropriate; it defines no Finnish localisation. Decision: keep the **TÄ** badge with the existing "Tekoäly" tooltip (§7 updated).
5. Whether to bundle a C2PA trust list in a later version, so local results can show `trusted` and the issuer is verified.
6. Whether to publish to a store at all (v0.1 is a zip only).
7. Whether to add other providers' checks later (only if an official public API appears).
8. ~~Whether the popup should hint that the checked image looks like a resized derivative ...~~ **Resolved 2026-12-29: no hint.** The popup stays as is; the resize caveat is left to the README (M7).
9. ~~**Can an attacker *append* an unreferenced `c2pa.actions` assertion?** The integrity rule in section 4 catches an assertion altered in place, because its hashed URI then mismatches. An assertion that is added rather than altered would produce no mismatch, so it would go unnoticed — *if* `hasAiAction` can see it at all. That depends on whether the reader's `manifests[].assertions` list is built from the claim's assertion list (only signed, referenced assertions, in which case there is nothing to exploit) or from every assertion box present in the JUMBF (in which case an unsigned claim could be injected). Unmeasured. Settle it before M5 shows a badge, because at that point a false TÄ is user-visible: build such a file and check whether the injected action is read.~~ **Resolved 2026-11-21 (measured, not exploitable):** an unreferenced assertion box is a hard read error, not an extra signal — the crafted file makes `WasmReader.fromBytes` throw `C2pa(AssertionMissing …)` and `readC2pa` returns `manifest: "error"`, so the verdict is `incomplete` and no TÄ appears. And the reader's `assertions` list is built from the claim's hashed URIs, so an unreferenced box could not reach `hasAiAction` even if it were read. Recipe and c2pa-rs source paths in section 2.

---

## 11. Result wording (for consistency)

- Found: "AI signal found" / "Tekoälyn merkki löytyi"
- Not found: "No AI signal found. This does not prove the image is human-made." / "Tekoälyn merkkiä ei löytynyt. Se ei todista, että kuva on ihmisen tekemä."
- Incomplete: "Check incomplete" / "Tarkistus jäi kesken"
- Never use "real", "fake", "verified human" or "verified authentic".
