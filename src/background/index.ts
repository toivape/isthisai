// Service worker entry: context-menu registration, on-demand injection.
// Nothing runs before a menu click (hard rule 1). The worker can be stopped
// at any time, so listeners are registered synchronously and no state is
// kept in module variables.

import type {
  CheckError,
  CheckUpdate,
  DismissPopup,
  KeyStatusReply,
  OpenAiRequestReply,
  ReadBlobReply,
  TestKeyReply,
} from "../shared/types";
import { resultWindowPath } from "../shared/errors";
import { isConfirmUpload, isKeyStatus, isOpenAiRequest, isTestKey } from "../shared/types";
import { isOptionsPageSender, keyStatus, testKey } from "./apiKey";
import { sessionStore } from "./cache";
import { runCheckSteps } from "./check";
import { PendingConsents } from "./consent";
import { readC2pa } from "./c2pa";
import { collectImage, readBlobRequest } from "./fetchImage";
import { runOpenAiFlow, uploadRegistry } from "./openaiFlow";
import { scanXmp } from "./xmp";
import { needsPermissionRequest } from "./permissions";

const MENU_ID = "check-ai-signals";

// Storage must be restricted to trusted contexts on every worker start,
// so content scripts can never read the stored API key.
void chrome.storage.local
  .setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
  .catch(console.error);

// The worker restarts constantly (any event, ~30 s idle), so registration
// must be idempotent: a bare create() logs "duplicate id" on every restart.
void chrome.contextMenus.removeAll(() => {
  void chrome.contextMenus.create({
    id: MENU_ID,
    title: chrome.i18n.getMessage("menu_check_ai_signals"),
    contexts: ["image"],
  });
});

// The toolbar icon opens the options page, where the API key is managed.
chrome.action.onClicked.addListener(() => {
  void chrome.runtime.openOptionsPage().catch(console.error);
});

// Restricted frames (chrome://, the Web Store, other extensions' pages)
// cannot be injected; the result window shows the result there instead.
const RESULT_WINDOW_KEY = "resultWindowId";

async function openResultWindow(error?: CheckError): Promise<void> {
  const stored = await chrome.storage.session.get(RESULT_WINDOW_KEY);
  const existingId: unknown = stored[RESULT_WINDOW_KEY];
  const url = resultWindowPath(error);
  if (typeof existingId === "number") {
    try {
      // Re-point the open window at this request so it never shows a stale error.
      const existing = await chrome.windows.get(existingId, { populate: true });
      const existingTabId = existing.tabs?.[0]?.id;
      if (existingTabId !== undefined) await chrome.tabs.update(existingTabId, { url: chrome.runtime.getURL(url) });
      await chrome.windows.update(existingId, { focused: true });
      return;
    } catch {
      // window was closed; open a new one
    }
  }
  const created = await chrome.windows.create({ type: "popup", url, width: 420, height: 320 });
  if (created?.id !== undefined) await chrome.storage.session.set({ [RESULT_WINDOW_KEY]: created.id });
}

// Reads a blob: URL in the frame that owns it (only the page can); the reply
// is base64 (messages are JSON-only). A missing reader (frame not injected)
// behaves like a revoked blob: fetch_failed.
async function readBlobInFrame(tabId: number, frameId: number, checkId: string, url: string): Promise<ReadBlobReply> {
  try {
    const reply: unknown = await chrome.tabs.sendMessage(tabId, readBlobRequest(checkId, url), { frameId });
    if (reply && typeof reply === "object" && "ok" in reply) return reply as ReadBlobReply;
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

async function notifyFailed(
  tabId: number,
  frameId: number,
  checkId: string,
  srcUrl: string,
  error: CheckError,
): Promise<void> {
  const update = { type: "checkUpdate", checkId, srcUrl, status: "failed", error } satisfies CheckUpdate;
  try {
    await chrome.tabs.sendMessage(tabId, update, { frameId });
  } catch {
    // No content script in the frame (e.g. permission denied before injection).
    await openResultWindow(error).catch(console.error);
  }
}

// The API key is read only here (hard rule 3) and only to decide whether the
// OpenAI check is offered; the key itself never leaves the worker.
async function hasApiKey(): Promise<boolean> {
  const stored: unknown = await chrome.storage.local.get("apiKey");
  return typeof (stored as { apiKey?: unknown })?.apiKey === "string" && (stored as { apiKey: string }).apiKey !== "";
}

async function runCheck(input: {
  tabId: number;
  frameId: number;
  srcUrl: string;
  mainFrameUrl: string;
  frameUrl: string;
  permissionGranted: boolean;
}): Promise<void> {
  const { tabId, frameId, srcUrl, permissionGranted } = input;
  const checkId = crypto.randomUUID();

  if (!permissionGranted) {
    // Establish the check in the frame first: a failed update with an
    // unknown checkId is dropped by the stale-update guard, and a live
    // content script would swallow the denial message otherwise.
    const checking: CheckUpdate = { type: "checkUpdate", checkId, srcUrl, status: "checking" };
    await chrome.tabs.sendMessage(tabId, checking, { frameId }).catch(() => undefined);
    await notifyFailed(tabId, frameId, checkId, srcUrl, { code: "permission_denied" });
    return;
  }

  const dismiss = { type: "dismissPopup" } satisfies DismissPopup;

  try {
    await chrome.tabs.sendMessage(tabId, dismiss).catch(() => undefined); // no frame has the script yet
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ["content/index.js"] });
  } catch (error) {
    console.error("injection failed", error);
    await openResultWindow().catch(console.error);
    return;
  }

  await runCheckSteps(
    {
      sendUpdate: (update) => chrome.tabs.sendMessage(tabId, update, { frameId }).catch(() => undefined),
      readBlob: (url) => readBlobInFrame(tabId, frameId, checkId, url),
      readC2pa,
      scanXmp,
      store: sessionStore,
      wasmSource: chrome.runtime.getURL("c2pa.wasm"),
      hasApiKey,
    },
    { checkId, srcUrl, frameUrl: input.frameUrl, tabId, frameId },
  );
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || tab?.id === undefined || !info.srcUrl || info.frameId === undefined) return;
  const tabId = tab.id;
  const frameId = info.frameId;
  const srcUrl = info.srcUrl;
  // The main-frame origin decides whether the image origin is cross-origin;
  // tab.url is the main frame's URL.
  const mainFrameUrl = tab.url ?? "";
  const frameUrl = info.frameUrl ?? mainFrameUrl;

  const start = (permissionGranted: boolean): void => {
    void runCheck({ tabId, frameId, srcUrl, mainFrameUrl, frameUrl, permissionGranted }).catch((error: unknown) => {
      console.error("check failed", error);
    });
  };

  // permissions.request must run synchronously here, while the menu click's
  // user gesture is live: any await before it drops the gesture ("This
  // function must be called during a user gesture"; measured by the owner in
  // Brave, PLAN §4 step 1). An already-granted permission resolves request()
  // true without prompting, so the URL analysis alone decides.
  if (!needsPermissionRequest(mainFrameUrl, frameUrl, srcUrl)) {
    start(true);
    return;
  }
  chrome.permissions.request({ origins: ["<all_urls>"] }).then(start, (error: unknown) => {
    console.error("permission request failed", error);
    start(false);
  });
});

// Options-page requests (issue #10). The decisions live in apiKey.ts so they are
// unit-tested; this only wires storage and the bundled sample to them. Reading
// the sample is not a network request: it is the extension's own resource.
async function readStoredKey(): Promise<string | undefined> {
  const stored: unknown = await chrome.storage.local.get("apiKey");
  const value = (stored as { apiKey?: unknown } | undefined)?.apiKey;
  return typeof value === "string" && value !== "" ? value : undefined;
}

async function loadSample(): Promise<Uint8Array> {
  const response = await fetch(chrome.runtime.getURL("sample.png"));
  return new Uint8Array(await response.arrayBuffer());
}

// Returning true keeps the message channel open for the async reply. Key
// management is answered only for the extension's own options page: an injected
// content script must not be able to test or read about the key, and must not be
// able to make the worker upload anything (PLAN §5, §6).
const OPTIONS_URL_PREFIX = chrome.runtime.getURL("src/options/");
const CONFIRM_URL_PREFIX = chrome.runtime.getURL("src/confirm/");

// The open upload confirmations, and which window is waiting on which check, so
// that a window the user simply closes counts as a decline (PLAN §4 step 8.2).
const pendingConsents = new PendingConsents(CONFIRM_URL_PREFIX);
const consentWindows = new Map<number, string>();
// One registry for the whole worker: it serializes OpenAI uploads per image and
// remembers the ones that succeeded (see uploadRegistry). Ephemeral: a restart
// falls back to the session cache.
const uploads = uploadRegistry();

chrome.windows.onRemoved.addListener((windowId) => {
  const checkId = consentWindows.get(windowId);
  if (checkId === undefined) return;
  consentWindows.delete(windowId);
  pendingConsents.decline(checkId);
});

async function requestConsent(checkId: string, path: string): Promise<boolean> {
  // A window is already open for this check: never open a second one, because
  // both carry the same checkId and the stale one could answer (or close) the
  // replacement. The duplicate is declined; the open window owns the answer.
  if (pendingConsents.isWaiting(checkId)) {
    const existingWindow = windowForCheck(checkId);
    if (existingWindow !== undefined) {
      await chrome.windows.update(existingWindow, { focused: true }).catch(() => undefined);
    }
    return false;
  }
  const answer = pendingConsents.open(checkId);
  try {
    const created = await chrome.windows.create({
      type: "popup",
      url: chrome.runtime.getURL(path),
      width: 420,
      height: 320,
    });
    if (created?.id !== undefined) consentWindows.set(created.id, checkId);
  } catch (error) {
    // No window means no consent: decline rather than hang on an answer that
    // can never arrive.
    console.error("consent window failed", error);
    pendingConsents.decline(checkId);
  }
  return answer;
}

function windowForCheck(checkId: string): number | undefined {
  for (const [windowId, id] of consentWindows) if (id === checkId) return windowId;
  return undefined;
}

// The OpenAI check (PLAN §4 step 8). The flow decides everything and answers the
// content script; this only wires chrome to it. An ignored request (a sender
// that does not own the check) gets no reply, and a worker-side failure closes
// the channel unanswered, which the popup reads as an unusable reply.
async function runOpenAiRequest(checkId: string, sender: chrome.runtime.MessageSender): Promise<OpenAiRequestReply | undefined> {
  const tabId = sender.tab?.id;
  const frameId = sender.frameId;
  const outcome = await runOpenAiFlow(
    {
      store: sessionStore,
      readKey: readStoredKey,
      requestConsent: ({ checkId: id, path }) => requestConsent(id, path),
      readImage: (record) =>
        collectImage(record.srcUrl, {
          readBlob: (url) => readBlobInFrame(record.tabId, record.frameId, record.checkId, url),
        }),
      // One registry for the whole worker, so two checks of one image coalesce.
      uploads,
      sendUpdate: (update) => {
        if (tabId === undefined || frameId === undefined) return undefined;
        return chrome.tabs.sendMessage(tabId, update, { frameId }).catch(() => undefined);
      },
    },
    { checkId, sender: { tabId, frameId } },
  );
  if (outcome.kind === "ignored") return undefined;
  if (outcome.kind === "error") return { ok: false, error: outcome.error };
  return { ok: true };
}

chrome.runtime.onMessage.addListener(
  (incoming: unknown, sender, sendResponse: (reply?: KeyStatusReply | TestKeyReply | OpenAiRequestReply) => void) => {
    if (isOpenAiRequest(incoming)) {
      void runOpenAiRequest(incoming.checkId, sender).then(sendResponse, (error: unknown) => {
        console.error("openai request failed", error);
        sendResponse(undefined);
      });
      return true;
    }
    if (isConfirmUpload(incoming)) {
      // The sender and the checkId are both checked in PendingConsents; a
      // forged answer changes nothing.
      pendingConsents.answer(incoming.checkId, sender, incoming.confirmed);
      return undefined;
    }
    if (!isKeyStatus(incoming) && !isTestKey(incoming)) return undefined;
    if (!isOptionsPageSender(sender, OPTIONS_URL_PREFIX)) return undefined;
    if (isKeyStatus(incoming)) {
      void keyStatus({ readKey: readStoredKey }).then(sendResponse, console.error);
      return true;
    }
    if (isTestKey(incoming)) {
      void testKey({ readKey: readStoredKey, loadSample }).then(sendResponse, console.error);
      return true;
    }
    return undefined;
  },
);
