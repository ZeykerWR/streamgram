import { Api } from "teleproto";
import { videoExtension } from "../telegram/video-filename";
import { extractDefaultSeasonFromChannelTitle } from "./series-channel-parser";

export interface ForumVideo {
  id: number;
  date: number;
  size: number;
  season?: number;
  episode?: number;
  implicit?: boolean;
  candidate?: { season: number; episode: number };
  special?: string;
}

// Telegram sets forumTopic on both direct posts and replies inside a topic.
// Ordinary replies in General belong to General, even if they have a thread.
export function topicOf(message: Api.Message): number | undefined {
  const reply = message.replyTo;
  if (!(reply instanceof Api.MessageReplyHeader) || !reply.forumTopic) return 1;
  return reply.replyToTopId ?? reply.replyToMsgId;
}

function compact(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function trailingNumber(title: string, value: string) {
  const clean = value.replace(/\s*\([^()\d]*\)\s*$/, "").trim();
  if (compact(clean) === compact(title)) return;
  const match = /^(.+?)[\s#–—-]+(\d{1,3})(?:\s+final)?$/i.exec(clean);
  if (!match || /(?:\b(?:s|t|season|temporada|parte|part|ova|especial|vol|op|ed|video|img|cam|file)|\d\s*[-–—])$/i.test(match[1])) return;
  const number = +match[2];
  if (!number || [240, 360, 480, 576, 720].includes(number)) return;
  const prefix = compact(match[1]);
  if (!prefix) return;
  return { number, prefix };
}

function parseVideoNumber(title: string, caption: string, filename: string): Partial<ForumVideo> {
  const seasons = new Set<number>();
  const explicit = new Set<number>();
  const bare = new Set<number>();
  const [text, file] = [caption, filename.replace(/\.[a-z0-9]{2,5}$/i, "")]
    .map(v => v.normalize("NFKC").replace(/[_.]/g, " ").trim());

  // A chapter range is one upload. In particular manga and anime numbering
  // can overlap in one topic, so never turn a range into independent episodes.
  const manga = /\bmanga\b/i.test(title + " " + text);
  const range = /(?:^|\s)(\d{1,4})\s*(?:[-–—]|al)\s*(\d{1,4})(?:\s*\([^)]*\))?\s*$/i.exec(text);
  if (range && (manga || /\bcaps?\b/i.test(text)) && +range[1] < +range[2]) {
    if (+range[2] - +range[1] > 100 || +range[2] >= 1900) return {};
    return { special: (manga ? "Manga" : "Capítulos") + " " + +range[1] + "–" + +range[2] };
  }
  const list = /(?:^|\s)(\d{1,4}(?:(?:,\s*|\s+)\d{1,4}){0,15}\s+y\s+(?:cap\s*)?\d{1,4})\b/i.exec(text);
  if (list && (manga || /\bcaps?\b/i.test(text))) {
    const nums = Array.from(list[1].matchAll(/\d+/g), m => +m[0]);
    if (nums.some((n, i) => n !== nums[0] + i)) return {};
    // Some captions describe a whole session but the files are split and
    // individually numbered. Respect an explicit chapter on such a file.
    const split = /(?:^|\b(?:cap|ep)\s*)(\d{1,4})$/i.exec(file);
    if (!manga && split && nums.includes(+split[1]) && +split[1] > 0) {
      return { season: extractDefaultSeasonFromChannelTitle(text + " " + file + " " + title), episode: +split[1] };
    }
    return { special: (manga ? "Manga" : "Capítulos") + " " + nums[0] + "–" + nums[nums.length - 1] };
  }
  if (/\bmanga\b/i.test(text) && !/\bcap/i.test(text)) {
    const single = /\bmanga\s*[-: ]*\s*(\d{1,4})$/i.exec(text);
    return single ? { special: "Manga " + +single[1] } : {};
  }
  let candidate: ForumVideo["candidate"];
  for (const line of [text, file]) {
    if (compact(line) === compact(title)) continue;
    for (const m of line.matchAll(/(?:^|[\s([\-–—])(?:[st]|temporada|season)\s*(\d{1,2})(?=\b|e\d)/gi)) seasons.add(+m[1]);
    for (const m of line.matchAll(/\b(\d{1,2})(?:st|nd|rd|th|[aºª°])\s+(?:season|temporada)\b/gi)) seasons.add(+m[1]);
    for (const m of line.matchAll(/\b(\d{1,2})x(\d{1,4})\b/gi)) {
      seasons.add(+m[1]);
      explicit.add(+m[2]);
    }
    for (const m of line.matchAll(/(?:\b(?:cap(?:[ií]tulo)?|ep(?:isodio)?|e)|\b[st]\d{1,2}e)\s*[-#: ]*\s*(\d{1,4})\b/gi)) {
      // A file named "cap 2-1" can corroborate an explicit S2 cap 1 caption.
      if (line === file && seasons.has(+m[1]) && explicit.size === 1 &&
          line.slice(m.index + m[0].length).trim() === "-" + [...explicit][0]) continue;
      explicit.add(+m[1]);
    }
    if (line === text && explicit.size === 1 && seasons.size <= 1 && [...explicit][0]) {
      candidate = { season: [...seasons][0] ?? extractDefaultSeasonFromChannelTitle(title), episode: [...explicit][0] };
    }
    if (/^#?\d{1,3}$/.test(line)) bare.add(Number(line.replace("#", "")));
  }

  if (!explicit.size && !bare.size && !/\b(?:chat|clips|pel[ií]culas|especiales|sueltos|dropeados|avisos?)\b/i.test(title)) {
    const a = trailingNumber(title, text.replace(/\s+(?:final\b|y\s+trailer\b).*$/i, ""));
    const b = trailingNumber(title, file);
    const target = compact(title);
    // A trailing note can follow the number. Hold it for neighbor checks
    // instead of accepting arbitrary numbers from prose.
    const note = /^([^\d]+?)\s+(\d{1,3})\s+[^\d]+$/u.exec(text);
    if (!a && !b && note && +note[2] && compact(note[1]) === target) {
      return { candidate: { season: extractDefaultSeasonFromChannelTitle(title), episode: +note[2] } };
    }
    const sameShow = (prefix: string) => prefix === target ||
      (prefix.length >= 5 && target.startsWith(prefix));
    if (a && b && a.number !== b.number) {
      return { candidate: { season: extractDefaultSeasonFromChannelTitle(title), episode: a.number } };
    }
    if (a && !b && !sameShow(a.prefix) && !/\d[-/]\d/.test(text)) {
      return { candidate: { season: extractDefaultSeasonFromChannelTitle(title), episode: a.number } };
    }
    if (a && (sameShow(a.prefix) || a.number === b?.number)) bare.add(a.number);
    else if (!text && b && sameShow(b.prefix)) bare.add(b.number);
  }
  const numbers = explicit.size ? explicit : bare;
  const [episode] = numbers;
  if (numbers.size > 1 && seasons.size <= 1 && candidate && !/\b(?:caps|episodios)\b/i.test(text)) return { candidate };
  if (numbers.size !== 1 || seasons.size > 1 || (!explicit.size && [240, 360, 480, 576, 720].includes(episode))) return {};
  if (episode === 0) return explicit.size ? { special: "Episodio 0" } : {};

  // Compact release filenames such as ABC2_07 only corroborate a matching
  // episode in the caption. They cannot overrule an explicit season.
  const short = /^[a-z]{2,8}([1-9])[\s-]+0*(\d{1,3})$/i.exec(file);
  if (!seasons.size && short && +short[2] === episode && explicit.size &&
      !/^(?:mp|h|x|vid|img|cam|video|clip)\d/i.test(file)) seasons.add(+short[1]);

  const season = [...seasons][0] ?? extractDefaultSeasonFromChannelTitle(title);
  if (!season) return {};
  return { season, episode, ...(!seasons.size && season === 1 ? { implicit: true } : {}) };
}

export function numbering(title: string, caption: string, filename: string) {
  const { season, episode } = parseVideoNumber(title, caption, filename);
  return season && episode ? { season, episode } : {};
}

// Replayable across page boundaries. Fill only a continuous sequence bracketed
// by two matching season markers. Do not invent missing episode numbers.
export function reconcileSeasons(files: ForumVideo[]) {
  const sorted = [...files].sort((a,b) => a.id - b.id);
  // A conflicting filename alone is insufficient. Only prefer the caption
  // if both adjacent, independently numbered uploads corroborate it.
  for (const [i, file] of sorted.entries()) {
    if (!file.candidate) continue;
    const { season, episode } = file.candidate;
    const prev = sorted[i - 1], next = sorted[i + 1];
    if (prev && next && !prev.candidate && !next.candidate &&
        prev.season === season && next.season === season &&
        prev.episode === episode - 1 && next.episode === episode + 1) {
      file.season = season;
      file.episode = episode;
    } else {
      delete file.season;
      delete file.episode;
    }
  }
  let start = -1;
  for (const [i, file] of sorted.entries()) {
    if (file.implicit) file.season = 1;
    if (!file.episode || file.episode !== (sorted[i - 1]?.episode ?? 0) + 1) start = -1;
    if (!file.episode || file.implicit) continue;
    if (start >= 0 && file.season === sorted[start].season) {
      for (let j = start + 1; j < i; j++) sorted[j].season = file.season;
    }
    start = i;
  }
}

export function videoOf(message: Api.Message, title: string): ForumVideo | null {
  const doc = message.media instanceof Api.MessageMediaDocument && message.media.document;
  if (!(doc instanceof Api.Document)) return null;
  const file = doc.attributes.find(a => a instanceof Api.DocumentAttributeFilename)?.fileName ?? "";
  if (doc.attributes.some(a => a instanceof Api.DocumentAttributeAnimated) ||
      !(doc.mimeType.startsWith("video/") || videoExtension(file) ||
        doc.attributes.some(a => a instanceof Api.DocumentAttributeVideo))) return null;
  return {
    id: message.id, date: message.date, size: Number(doc.size),
    ...parseVideoNumber(title, message.message ?? "", file),
  };
}
