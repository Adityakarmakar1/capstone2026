import { evaluateQuickChecks, extractSnapshot } from './quick-checks.js';

/**
 * Content script injected on demand (activeTab + scripting) when the
 * popup opens — it is not declared in the manifest, so it never runs
 * on pages the user did not explicitly open SiteIQ on. It only reads
 * DOM metadata for the quick local checks; nothing is sent anywhere
 * except back to the popup.
 */
const FLAG = '__siteiqQuickChecksInstalled';

interface SiteIQWindow {
  [FLAG]?: boolean;
}

const w = window as unknown as SiteIQWindow;
if (!w[FLAG]) {
  w[FLAG] = true;
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if ((message as { type?: string })?.type !== 'siteiq:quick-checks') return;
    const snapshot = extractSnapshot(document, window.location.href);
    sendResponse({ snapshot, checks: evaluateQuickChecks(snapshot) });
  });
}
