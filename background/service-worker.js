import { loadConfig, solveQuestionWithAI } from '../lib/ai-client.js';

async function configureSidePanel() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.error('Failed to configure side panel behavior:', err);
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  await configureSidePanel();
});

configureSidePanel();

async function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

async function fetchImageAsDataUrl(url) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const mimeType = (res.headers.get('content-type') || 'image/png').split(';')[0].trim();
  const buf = await res.arrayBuffer();
  if (buf.byteLength > 4 * 1024 * 1024) {
    throw new Error('Image too large (>4MB)');
  }
  const base64 = await arrayBufferToBase64(buf);
  return { mimeType, dataUrl: `data:${mimeType};base64,${base64}` };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'CVH_SOLVE_ONE_FROM_PAGE') {
    (async () => {
      try {
        const config = await loadConfig();
        const result = await solveQuestionWithAI(message.question, config);
        sendResponse({ ok: true, result, config });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (message.type === 'CVH_FETCH_IMAGE_DATA_URL') {
    (async () => {
      try {
        const img = await fetchImageAsDataUrl(message.url);
        sendResponse({ ok: true, data: img });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (message.type === 'CVH_OPEN_SIDE_PANEL') {
    const windowId = sender?.tab?.windowId;
    if (windowId !== undefined) {
      const openPromise = chrome.sidePanel.open({ windowId });
      (async () => {
        try {
          await openPromise;
          sendResponse({ ok: true });
        } catch (err) {
          sendResponse({ ok: false, error: String(err) });
        }
      })();
      return true;
    }
    sendResponse({ ok: false, error: '无法定位当前浏览器窗口。' });
    return false;
  }

  return false;
});
