import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { ForumVideo, reconcileSeasons } from "./forum-parser";

export function key(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);
}

export interface Topic {
  id: number;
  title: string;
  closed: boolean;
  excluded: boolean;
  poster?: string | null;
  /** Optional, account-local artwork choice. Never used for playback or numbering. */
  posterSeries?: number;
  count: number;
}

export interface Forum {
  owner: string;
  group: string;
  name: string;
  title: string;
  enabled: boolean;
  topics: Record<number, Topic>;
  phase: "topics" | "history" | "ready";
  cursor?: { offsetId: number; offsetTopic: number; offsetDate: number };
  seen?: Record<number, boolean>;
  offset: number;
  high: number;
  latest: number;
  processed: number;
  next: number;
  blocked?: boolean;
  waiting?: boolean;
  error?: boolean;
  accessHash?: string;
}

// Keep only topic summaries resident. Each atomic page checkpoint follows
// idempotent writes of the affected topics, so replay after a crash is safe.
export class ForumIndex {
  readonly groups = new Map<string, Forum>();

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const file of readdirSync(dir)) {
      if (!/^[a-f0-9]{24}\.json$/.test(file)) continue;
      const row = JSON.parse(readFileSync(join(dir, file), "utf8")) as Forum;
      this.groups.set(key(row.owner, row.group), row);
    }
  }

  private path(row: Forum, topic?: number) {
    return join(this.dir, key(row.owner, row.group) + (topic ? "-" + topic : "") + ".json");
  }

  private write(path: string, value: unknown) {
    writeFileSync(path + ".tmp", JSON.stringify(value), { mode: 0o600 });
    renameSync(path + ".tmp", path);
  }

  save(row: Forum) {
    this.write(this.path(row), row);
    this.groups.set(key(row.owner, row.group), row);
  }

  files(row: Forum, id: number): ForumVideo[] {
    const path = this.path(row, id);
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
  }

  append(row: Forum, topic: Topic, items: ForumVideo[]) {
    const files = new Map(this.files(row, topic.id).map(file => [file.id, file]));
    for (const item of items) files.set(item.id, item);
    const videos = [...files.values()];
    reconcileSeasons(videos);
    this.write(this.path(row, topic.id), videos);
    topic.count = files.size;
  }

  clear(row: Forum, topic: Topic) {
    const path = this.path(row, topic.id);
    if (existsSync(path)) unlinkSync(path);
    topic.count = 0;
  }

  remove(row: Forum) {
    this.groups.delete(key(row.owner, row.group));
    for (const topic of Object.values(row.topics)) this.clear(row, topic);
    unlinkSync(this.path(row));
  }
}
