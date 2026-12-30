import { Api } from "teleproto";
import { videoExtension } from "../telegram/video-filename";
import { extractDefaultSeasonFromChannelTitle } from "./series-channel-parser";

export interface ForumVideo {
  id: number;
  date: number;
  size: number;
  season?: number;
  episode?: number;
}

// Telegram sets forumTopic on both direct posts and replies inside a topic.
// Ordinary replies in General belong to General, even if they have a thread.
export function topicOf(message: Api.Message): number | undefined {
  const reply = message.replyTo;
  if (!(reply instanceof Api.MessageReplyHeader) || !reply.forumTopic) return 1;
  return reply.replyToTopId ?? reply.replyToMsgId;
}

export function numbering(title: string, caption: string, filename: string) {
  const seasons = new Set<number>();
  const explicit = new Set<number>();
  const bare = new Set<number>();
  for (const raw of [caption, filename.replace(/\.[a-z0-9]{2,5}$/i, "")]) {
    const line = raw.replace(/[_.]/g, " ").trim();
    if (line.toLowerCase() === title.replace(/[_.]/g, " ").trim().toLowerCase()) continue;
    for (const m of line.matchAll(/\b(?:s|t|temporada|season)\s*(\d{1,2})(?=\b|e\d)/gi)) seasons.add(+m[1]);
    for (const m of line.matchAll(/\b(\d{1,2})x(\d{1,4})\b/gi)) {
      seasons.add(+m[1]);
      explicit.add(+m[2]);
    }
    for (const m of line.matchAll(/(?:\b(?:cap(?:[ií]tulo)?|ep(?:isodio)?|e)|\b[st]\d{1,2}e)\s*[-#: ]*\s*(\d{1,4})\b/gi))
      explicit.add(+m[1]);
    if (/^#?\d{1,3}$/.test(line)) bare.add(Number(line.replace("#", "")));
  }
  const numbers = explicit.size ? explicit : bare;
  const [episode] = numbers;
  const season = [...seasons][0] ?? extractDefaultSeasonFromChannelTitle(title);
  if (!season || !episode || seasons.size > 1 || numbers.size !== 1) return {};
  return { season, episode };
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
    ...numbering(title, message.message ?? "", file),
  };
}
