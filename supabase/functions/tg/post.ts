// Reads the public text of a Telegram channel post from Telegram's own embed
// widget (https://core.telegram.org/widgets/post). Only works for public channel
// posts. Pure functions so they can be unit tested.

export interface PostInfo {
  title: string;
  text: string;
  url: string;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });
}

export const POST_URL_RE =
  /^https?:\/\/(?:www\.)?(?:t\.me|telegram\.me)\/([A-Za-z][A-Za-z0-9_]{3,31})\/(\d{1,12})(?:[?#].*)?$/i;

export function parsePostHtml(html: string, url: string): PostInfo | null {
  const m = html.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  if (!m) return null;

  let t = m[1];
  t = t.replace(/<br\s*\/?>/gi, "\n");
  t = t.replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
    const label = decodeEntities(inner.replace(/<[^>]+>/g, "")).trim();
    const h = decodeEntities(href);
    if (!label) return h;
    if (/…|\.\.\./.test(label)) return h;
    if (/^(@|#)/.test(label) || /^(https?:\/\/|t\.me\/)/i.test(label)) return label;
    if (/\/s\/\?q=/.test(h)) return label;
    return `${label} ${h}`;
  });
  t = t.replace(/<[^>]+>/g, "");
  t = decodeEntities(t)
    .split("\n")
    .map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!t) return null;

  const o = html.match(/tgme_widget_message_owner_name[^>]*>\s*<span[^>]*>([\s\S]*?)<\/span>/);
  let title = o ? decodeEntities(o[1].replace(/<[^>]+>/g, "")).trim() : "";
  if (!title) {
    const u = POST_URL_RE.exec(url);
    title = u ? "@" + u[1] : "Telegram post";
  }
  return { title, text: t, url };
}
