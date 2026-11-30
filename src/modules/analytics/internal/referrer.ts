/**
 * Reduce a Referer header to its host ("https://www.google.com/search?q=..." →
 * "google.com"). Grouping by host is what's useful in stats, and dropping the path
 * avoids storing other sites' URLs, which can contain private data.
 */
export function referrerHost(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host.replace(/^www\./, "") || null;
  } catch {
    return null; // not a valid URL — treat as no referrer
  }
}
