# Is this AI?

A Manifest V3 browser extension for Brave/Chromium. On request (right-click an image → context menu), it checks the image for AI-provenance signals — Content Credentials (C2PA), XMP metadata, and (via a confirmed OpenAI API call) SynthID — and marks AI-generated images with a **TÄ** badge. UI in English and Finnish.

Nothing is scanned automatically; every check starts from a user action. The full design, milestones and hard rules live in [PLAN.md](PLAN.md).

## Install (v0.1.0)

v0.1.0 is distributed as a zip only (no Web Store listing).

1. Unzip `isthisai-0.1.0.zip` into a folder (the folder must contain `manifest.json`).
2. Open `brave://extensions`, enable **Developer mode**, click **Load unpacked** and select that folder.
3. Optional: to check local `file://` images, open the extension card in `brave://extensions` and enable **Allow access to file URLs**.

## Usage

1. Right-click an image and choose **Check for AI signals** (Finnish: **Tarkista tekoälyn merkit**).
   - Local checks (Content Credentials and image metadata) run on your machine first. Nothing leaves the machine at this stage.
   - **AI signal found:** the image gets a **TÄ** badge. Click the badge to see which signal matched. TÄ alone does not open the popup.
   - **No AI signal found:** a toast and the popup explain that nothing was found. This does not prove the image is human-made.
   - **Check incomplete:** the popup explains which check could not finish; no TÄ is shown.
2. For an OpenAI check, save an API key in the extension's **options** page (toolbar icon or the extension card → details → extension options), then click **Check with OpenAI** in the popup.
   - Every upload opens a separate confirmation window showing what will be sent; **Cancel** or closing the window uploads nothing.
   - The OpenAI check detects only OpenAI's own signals (C2PA and SynthID).
3. Results are cached for the browser session by image hash, so a second OpenAI check of the same image in one session normally reuses the stored result instead of uploading again. This is best-effort: an upload interrupted mid-flight, or a cache entry lost when the service worker restarts, can mean the image is sent again.

## Privacy and network

- Local checks (C2PA and XMP) run entirely in the extension and never upload anything.
- An image is sent to OpenAI only after you confirm it in the extension's confirmation window. That request goes to OpenAI's Content Provenance API (`https://api.openai.com/v1/content_provenance_checks`), which reports whether it detects OpenAI provenance signals. OpenAI states that uploaded content is not stored unless legally required and is not used to train models.
- The options page's **Test key** button is a second upload path: it sends the bundled sample image (`sample.png`) to the same API to check whether the saved key works. It does not open the confirmation window — clicking **Test key** is the confirmation — and it never sends your own image or the image you checked.
- Checks are currently free but rate limits are strict; those two upload paths (the confirmed image check and the Test key button) are the only OpenAI calls.
- The API key is stored only in `chrome.storage.local` with access restricted to trusted extension contexts, is never shown again after saving, and is never sent to page scripts.
- No analytics, tracking or other network requests. The extension fetches only the image you chose (its original bytes) and the OpenAI call you confirmed. C2PA remote manifest/OCSP fetches are disabled.

## Known limits

- **Overlay images:** on sites that place a transparent element over images (e.g. Instagram, Pinterest), right-clicking hits the overlay and the browser does not offer the image menu item. Workaround: open the image in its own tab and right-click there.
- **Hotlink-protected or login-only images:** the image host may block the extension's download; a localized error toast is shown.
- **CDN-resized images:** the page usually displays a resized derivative (e.g. `960px-…` or `?width=…`), not the original. Resizing strips metadata, so "No AI signal found" is weaker for such images; the extension does not add a resize hint to the popup.
- **`file://` images:** need **Allow access to file URLs** on the extension card.
- **Compressed PNG XMP:** metadata in compressed PNG text chunks is not read (JPEG, WebP, GIF and uncompressed PNG containers are).
- **OpenAI detects only OpenAI signals:** a `not_detected` result proves nothing about other vendors' watermarks or metadata.
- **Wording:** a result is "AI signal found" / "No AI signal found"; no signal does not prove the image is human-made.

## Setup

Requires Node.js 24 (LTS) and npm.

```sh
npm install
```

## Everyday commands

```sh
npm run dev        # watch build into dist/ (rebuild on source, manifest and locale changes)
npm run build      # production build into dist/
npm run typecheck  # tsc --noEmit
npm test           # Vitest unit tests (no network; test/live/ excluded)
npm run test:live  # opt-in: hits the real OpenAI API, reads OPENAI_API_KEY from the environment
```

CI runs `lint`, `typecheck`, `test` and `build` on every pull request and on pushes to `main` that change code, manifest, locales, tests or workflows; documentation-only changes (`**/*.md`, `.gitignore`) skip CI. The mutation job is skipped on docs-only changes too.

### Package the release zip

```sh
npm run build
rm -f isthisai-0.1.0.zip
(cd dist && zip -r ../isthisai-0.1.0.zip .)
```

## Mutation testing

`npm run test:mutation` runs [Stryker](https://stryker-mutator.io) over the unit-tested
pure logic (`src/background/`, the unit-tested modules under `src/content/`, and the
shared types/helpers) to check that the tests actually detect faults, not just execute
lines. The injectable/MV3 surfaces (`src/content/index.ts`, `src/content/readBlob.ts`,
`src/confirm/`, `src/options/`, the chrome wiring in `src/background/index.ts`) are
covered by the manual checklist in `PLAN.md` §8 instead. It writes an HTML report to
`reports/mutation/mutation.html` (git-ignored) and exits non-zero if the mutation score
drops below the `break` threshold (90%; see `stryker.config.mjs`).

`npm run test:mutation:changed` runs the same check scoped to the files a branch changed
versus a base ref (default `origin/main`, override with `--base <ref>`): the changed
files under the mutate scope plus the sources that changed test files import. This is the
job that runs on every pull request (`ci.yml`) as a fast signal, and it is **report-only**
— it never fails the PR on the score (`stryker.pr.config.mjs`). The full, gated run is run
locally or by hand: start the **Mutation testing** workflow from the GitHub Actions tab
(pick a branch in the "Run workflow" dropdown); that job uploads the report as a
`mutation-report` artifact.

## Load in Brave (development)

1. `npm run build`
2. `brave://extensions` → enable **Developer mode** → **Load unpacked** → select `dist/`

## Project layout

```
src/background/   service worker: fetches bytes, local checks (C2PA, XMP), OpenAI call, cache
src/content/      injected UI (TÄ badge, popup) inside a Shadow DOM — injected only after a menu click
src/confirm/      extension window: OpenAI upload confirmation, fallback result view
src/options/      options page (write-only API key)
src/shared/       types and i18n helpers
test/             unit tests, hard-rule scanners and fixtures
```
