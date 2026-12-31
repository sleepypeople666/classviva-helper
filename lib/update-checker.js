/**
 * Lightweight, fault-tolerant GitHub Releases update checker for ClassViva Helper.
 * Never throws or blocks solving when offline or when GitHub is unreachable.
 */

export const GITHUB_REPO = 'sleepypeople666/classviva-helper';
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases/latest`;
const LATEST_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const CACHE_KEY = 'cvhUpdateCache';
const DISMISS_KEY = 'cvhDismissedVersion';

export function normalizeVersion(ver) {
  return String(ver || '')
    .trim()
    .replace(/^v/i, '');
}

/**
 * Compares two semantic version strings (e.g. "v2.6.0" vs "2.5.1").
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a, b) {
  const pa = normalizeVersion(a)
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pb = normalizeVersion(b)
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export async function dismissUpdateVersion(version) {
  try {
    await chrome.storage.local.set({ [DISMISS_KEY]: normalizeVersion(version) });
  } catch {
    // ignore
  }
}

/**
 * Checks GitHub latest release with 6-hour local cache and 5s timeout.
 * Returns { hasUpdate, latestVersion, downloadUrl, releaseUrl, title } or null on failure/no update.
 */
export async function checkForExtensionUpdate(currentVersion, force = false) {
  const curVer = normalizeVersion(currentVersion);
  if (!curVer) return null;

  let cached = null;
  let dismissedVer = '';
  try {
    const stored = await chrome.storage.local.get([CACHE_KEY, DISMISS_KEY]);
    cached = stored[CACHE_KEY] || null;
    dismissedVer = normalizeVersion(stored[DISMISS_KEY] || '');
  } catch {
    // ignore storage errors
  }

  let releaseInfo = null;
  if (!force && cached && Date.now() - (cached.checkedAt || 0) < CACHE_TTL_MS && cached.latestVersion) {
    releaseInfo = cached;
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(LATEST_API_URL, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: controller.signal
      });
      if (!res.ok) return null;
      const data = await res.json();
      const latestVersion = normalizeVersion(data?.tag_name || data?.name || '');
      if (!latestVersion) return null;

      const zipAsset = Array.isArray(data?.assets)
        ? data.assets.find((a) => /\.zip$/i.test(a?.name || '') && a?.browser_download_url)
        : null;

      releaseInfo = {
        latestVersion,
        title: String(data?.name || `v${latestVersion}`),
        releaseUrl: String(data?.html_url || RELEASES_PAGE_URL),
        downloadUrl: String(zipAsset?.browser_download_url || data?.html_url || RELEASES_PAGE_URL),
        checkedAt: Date.now()
      };

      try {
        await chrome.storage.local.set({ [CACHE_KEY]: releaseInfo });
      } catch {
        // ignore
      }
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  if (!releaseInfo?.latestVersion) return null;
  const hasUpdate = compareSemver(releaseInfo.latestVersion, curVer) > 0;
  if (!hasUpdate) {
    return { hasUpdate: false, latestVersion: releaseInfo.latestVersion, releaseUrl: releaseInfo.releaseUrl };
  }
  if (!force && dismissedVer && dismissedVer === releaseInfo.latestVersion) {
    return { hasUpdate: false, dismissed: true, latestVersion: releaseInfo.latestVersion };
  }

  return {
    hasUpdate: true,
    latestVersion: releaseInfo.latestVersion,
    title: releaseInfo.title,
    releaseUrl: releaseInfo.releaseUrl || RELEASES_PAGE_URL,
    downloadUrl: releaseInfo.downloadUrl || releaseInfo.releaseUrl || RELEASES_PAGE_URL
  };
}
