import { BadRequestException, Injectable, OnApplicationShutdown } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { join } from "path";
import bigInt from "big-integer";
import { Api, TelegramClient } from "teleproto";
import { TelegramClientManager } from "../telegram/telegram-client.manager";
import { InstanceConfigService } from "../user/instance-config.service";
import { InstanceProfile, UserEntry } from "../user/instance-profile";
import { TmdbService } from "../tmdb/tmdb.service";
import { formatStreamForStremio } from "../../utils/stremio";
import { Forum, ForumIndex, key, Topic } from "./forum-index";
import { ForumVideo, topicOf, videoOf } from "./forum-parser";

const searchKey = (text: string) => text.normalize("NFD").toLowerCase()
  .replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, "");
const refresh = 10 * 60_000;
const ownerOf = (entry: UserEntry) => key(entry.token, entry.telegramId || entry.sessionString);
const catalogId = (row: Forum) => "forum_" + key(row.owner, row.group);
const seriesId = (row: Forum, topic: Topic) => "tg_series_f_" + key(row.owner, row.group, String(topic.id));
const included = (row: Forum) => Object.values(row.topics).filter(t => !t.excluded);

@Injectable()
export class ForumService implements OnApplicationShutdown {
  private readonly index: ForumIndex;
  private readonly timer: NodeJS.Timeout;
  private busy = false;
  private fetchingPoster = false;
  private stopped = false;

  constructor(
    config: ConfigService,
    private readonly accounts: InstanceConfigService,
    private readonly clients: TelegramClientManager,
    private readonly tmdb: TmdbService,
  ) {
    this.index = new ForumIndex(join(config.get<string>("storage.dataDir", "data"), "forums"));
    accounts.events.on("accountsChanged", this.prune);
    accounts.events.on("accountsReset", this.reset);
    this.prune();
    this.timer = setInterval(() => {
      // Storage errors must not bring down unrelated streams. Retry from the
      // last committed checkpoint without printing private filesystem paths.
      void this.tick().catch(() => undefined);
      void this.poster().catch(() => undefined);
    }, 1000);
    this.timer.unref();
  }

  private readonly prune = () => {
    const owners = new Set(Object.values(this.accounts.getUsers()).map(ownerOf));
    for (const row of this.index.groups.values()) if (!owners.has(row.owner)) this.index.remove(row);
  };

  private readonly reset = () => {
    for (const row of this.index.groups.values()) this.index.remove(row);
  };

  onApplicationShutdown() {
    this.stopped = true;
    clearInterval(this.timer);
    this.accounts.events.off("accountsChanged", this.prune);
    this.accounts.events.off("accountsReset", this.reset);
  }

  private owner(user: InstanceProfile) {
    const account = this.accounts.getUserByToken(user.token);
    if (!account || account.sessionString !== user.session_string) throw new BadRequestException();
    return ownerOf(account);
  }

  private rows(user: InstanceProfile) {
    const owner = this.owner(user);
    return [...this.index.groups.values()].filter(r => r.owner === owner && r.enabled);
  }

  selected(user: InstanceProfile) {
    return this.rows(user).map(r => ({ id: r.group, title: r.title, forum: true }));
  }

  catalogs(user: InstanceProfile) {
    return this.rows(user).filter(r => !r.blocked).map(r => ({
      type: "series", name: r.name, id: catalogId(r),
      extra: [{ name: "search", isRequired: false }],
    }));
  }

  status(user: InstanceProfile, group: string) {
    const row = this.index.groups.get(key(this.owner(user), group));
    if (!row) return { enabled: false, topics: [] };
    const { name, enabled, phase, processed, waiting, error, blocked } = row;
    return { name, enabled, phase, processed, waiting, error, blocked,
      topics: blocked ? [] : Object.values(row.topics).map(({ id, title, closed, excluded, count, posterSeries }) =>
        ({ id, title, closed, excluded, count, posterSeries })),
    };
  }

  configure(user: InstanceProfile, group: string, input: {
    posters?: { topic: number; series: number }[];
    action: "preview" | "save" | "rescan"; enabled?: boolean; name?: string; excluded?: number[]; known?: number[];
  }) {
    if (!/^-100[1-9]\d{0,15}$/.test(group)) throw new BadRequestException();
    const owner = this.owner(user);
    const previous = this.index.groups.get(key(owner, group));
    const row: Forum = previous ? structuredClone(previous) : {
      owner, group, title: "", name: "", enabled: false, topics: {},
      phase: "topics", processed: 0, offset: 0, high: 0, latest: 0, next: 0,
    };
    let rebuild = input.action === "rescan";
    if (input.action === "save") {
      if (!previous?.title || typeof input.enabled !== "boolean" ||
          (input.enabled && (!input.name?.trim() || row.blocked))) throw new BadRequestException();
      rebuild = row.enabled !== input.enabled;
      row.enabled = input.enabled;
      row.name = input.name?.trim() || row.name;
      for (const choice of input.posters ?? []) {
        const topic = row.topics[choice.topic];
        if (!topic || topic.posterSeries === choice.series) continue;
        topic.posterSeries = choice.series || undefined;
        topic.poster = undefined;
      }
      const excluded = new Set(input.excluded);
      for (const id of input.known ?? []) {
        const topic = row.topics[id];
        if (!topic || topic.excluded === excluded.has(id)) continue;
        topic.excluded = !topic.excluded;
        if (!topic.excluded) rebuild = true;
        else this.index.clear(row, topic);
      }
    }
    if (rebuild) {
      for (const topic of Object.values(row.topics)) {
        this.index.clear(row, topic);
        if (!topic.poster) topic.poster = undefined;
      }
      row.high = row.latest = 0;
    }
    if (rebuild || input.action === "preview") this.restart(row);
    if (!row.enabled && input.action === "save") row.phase = "ready";
    this.index.save(row);
    return this.status(user, group);
  }

  private restart(row: Forum) {
    row.phase = "topics";
    row.seen = {};
    row.cursor = undefined;
    row.processed = row.offset = 0;
    row.latest = row.high;
    if (!row.waiting) row.next = 0;
  }

  // A slow TMDB response must never hold a Telegram client or delay ingestion.
  private async poster() {
    if (this.fetchingPoster || this.stopped) return;
    for (const row of this.index.groups.values()) {
      if (!row.enabled || row.blocked || row.phase !== "ready") continue;
      const topic = included(row).find(t => t.poster === undefined);
      if (!topic) continue;
      const entry = Object.values(this.accounts.getUsers()).find(a => ownerOf(a) === row.owner);
      if (!entry) continue;
      this.fetchingPoster = true;
      try {
        const profile = this.accounts.getProfile(entry.token);
        const poster = await this.tmdb.findForumPoster(
          topic.title, profile.language, profile.tmdb_token ?? undefined, topic.posterSeries,
        ).catch(() => null);
        if (!this.stopped && this.index.groups.get(key(row.owner, row.group)) === row) {
          topic.poster = poster;
          this.index.save(row);
        }
      } finally { this.fetchingPoster = false; }
      return;
    }
  }

  // One bounded RPC page per tick across all accounts. Never hold a client
  // during a backoff. Commit only if configuration hasn't changed meanwhile.
  async tick() {
    if (this.busy || this.stopped) return;
    const now = Date.now();
    const rows = [...this.index.groups.values()];
    const paused = new Set(rows.filter(r => r.waiting && r.next > now).map(r => r.owner));
    const original = rows.filter(r => (r.enabled || r.phase !== "ready") &&
      r.next <= now && !paused.has(r.owner)).sort((a, b) => a.next - b.next)[0];
    if (!original) return;
    const entry = Object.values(this.accounts.getUsers()).find(a => ownerOf(a) === original.owner);
    if (!entry) return;
    const current = () => !this.stopped && this.index.groups.get(key(original.owner, original.group)) === original;
    this.busy = true;
    try {
      const row = structuredClone(original);
      if (row.phase === "ready") this.restart(row);
      row.error = row.waiting = false;
      const client = await this.clients.getOrInitializeClient(entry.token, entry.sessionString);
      const release = this.clients.retainClient(client);
      try {
        if (!current()) return;
        if (row.phase === "topics") await this.topics(client, row, current);
        else await this.history(client, row, current);
      } finally { release(); }
      if (!current()) return;
      row.next = Date.now() + (row.phase === "ready" ? refresh : 0);
      this.index.save(row);
    } catch (error) {
      const e = error as { seconds?: number; errorMessage?: string; message?: string };
      const reason = e.errorMessage || e.message || "";
      const seconds = Number(e.seconds || /FLOOD(?:_PREMIUM)?_WAIT_(\d+)/.exec(reason)?.[1]);
      if (seconds > 0) {
        for (const r of this.index.groups.values()) if (r.owner === original.owner) {
          r.waiting = true;
          r.next = Date.now() + seconds * 1000;
          this.index.save(r);
        }
      } else if (current()) {
        if (reason === "Stalled pagination") this.restart(original);
        original.error = true;
        original.waiting = false;
        original.next = Date.now() + 60_000;
        if (/CHANNEL_PRIVATE|CHANNEL_INVALID|USER_BANNED|NOT_PARTICIPANT|FORUM_MISSING/.test(reason)) {
          original.blocked = true;
          this.restart(original);
          original.next = Date.now() + refresh;
          if (!original.enabled) original.phase = "ready";
        }
        this.index.save(original);
      }
    } finally { this.busy = false; }
  }

  private peer(row: Forum) {
    if (!row.accessHash) throw new Error("Missing peer");
    return new Api.InputPeerChannel({ channelId: bigInt(row.group.slice(4)), accessHash: bigInt(row.accessHash) });
  }

  private async topics(client: TelegramClient, row: Forum, current: () => boolean) {
    if (!row.cursor) {
      const channel = await client.getEntity(row.accessHash ? this.peer(row) : row.group);
      if (!(channel instanceof Api.Channel) || !channel.forum || channel.left ||
          !channel.accessHash || channel.id.toString() !== row.group.slice(4)) throw new Error("FORUM_MISSING");
      row.accessHash = channel.accessHash.toString();
      row.title = channel.title;
      row.name ||= channel.title;
    }
    if (!current()) return;
    const page = await client.getForumTopics(this.peer(row), { ...row.cursor, limit: 50 });
    if (!current()) return;
    row.blocked = false;
    row.seen ??= {};
    let last: Api.ForumTopic | undefined;
    for (const topic of page.topics) {
      if (!(topic instanceof Api.ForumTopic)) continue;
      const old = row.topics[topic.id];
      // A topic may be created between enumeration and the first history page.
      // Its creation message bounds how far we need to replay on discovery.
      if (!old && topic.id > 1 && topic.id <= row.high) row.high = topic.id - 1;
      row.topics[topic.id] = {
        id: topic.id, title: topic.title, closed: !!topic.closed,
        excluded: old?.excluded ?? (topic.id === 1 || /^(general|clips|anuncios)$/i.test(topic.title.trim())),
        posterSeries: old?.posterSeries,
        count: old?.count ?? 0, poster: old?.title === topic.title ? old.poster : undefined,
      };
      row.seen[topic.id] = true;
      last = topic;
    }
    if (last && Object.keys(row.seen).length < page.count) {
      const topId = last.topMessage;
      const top = page.messages.find(m => m.id === topId);
      if (row.cursor?.offsetTopic === last.id) {
        throw new Error("Stalled pagination");
      }
      row.cursor = {
        offsetTopic: last.id, offsetId: last.topMessage,
        offsetDate: page.orderByCreateDate || !top || !("date" in top) ? last.date : top.date,
      };
      return;
    }
    for (const topic of Object.values(row.topics)) if (!row.seen[topic.id]) {
      this.index.clear(row, topic);
      delete row.topics[topic.id];
    }
    row.cursor = row.seen = undefined;
    row.phase = row.enabled ? "history" : "ready";
  }

  private async history(client: TelegramClient, row: Forum, current: () => boolean) {
    const page = await client.invoke(new Api.messages.GetHistory({
      peer: this.peer(row), offsetId: row.offset, offsetDate: 0, addOffset: 0,
      limit: 100, maxId: 0, minId: row.high, hash: bigInt.zero,
    }));
    if (!current()) return;
    if (!("messages" in page)) throw new Error("Missing history");
    const additions = new Map<Topic, ForumVideo[]>();
    const messages = page.messages.filter(m => m.id > row.high);
    for (const message of messages) {
      if (!(message instanceof Api.Message)) continue;
      const topic = row.topics[topicOf(message) ?? -1];
      if (!topic || topic.excluded) continue;
      const file = videoOf(message, topic.title);
      if (!file) continue;
      const files = additions.get(topic) ?? [];
      files.push(file);
      additions.set(topic, files);
    }
    for (const [topic, files] of additions) this.index.append(row, topic, files);
    row.processed += messages.length;
    if (!messages.length) {
      row.high = row.latest;
      row.phase = "ready";
      return;
    }
    const ids = messages.map(m => m.id);
    const offset = Math.min(...ids);
    if (row.offset && offset >= row.offset) throw new Error("Stalled history");
    row.offset = offset;
    row.latest = Math.max(row.latest, ...ids);
  }

  private card(row: Forum, topic: Topic, base: string) {
    return {
      id: seriesId(row, topic), type: "series", name: topic.title,
      poster: topic.poster || base.replace(/\/[^/]+$/, "") + "/logo.png",
      posterShape: "poster", description: row.name,
    };
  }

  catalog(user: InstanceProfile, id: string, base: string, search?: string) {
    const query = searchKey(search ?? "");
    if (search !== undefined && !query) return { metas: [] };
    const row = this.rows(user).find(r => !r.blocked && catalogId(r) === id);
    return { metas: row ? included(row)
      .filter(t => !query || searchKey(t.title).includes(query))
      .sort((a,b) => a.title.localeCompare(b.title))
      .map(t => this.card(row, t, base)) : [] };
  }

  private resolve(user: InstanceProfile, id: string) {
    for (const row of this.rows(user)) {
      if (row.blocked) continue;
      const topic = included(row).find(t => seriesId(row, t) === id);
      if (topic) return { row, topic, files: this.index.files(row, topic.id) };
    }
  }

  meta(user: InstanceProfile, id: string, base: string) {
    const match = this.resolve(user, id);
    if (!match) return { meta: null };
    const { row, topic, files } = match;
    const seen = new Set<string>();
    const videos = files.sort((a,b) => (a.season ?? Infinity) - (b.season ?? Infinity) ||
      (a.episode ?? 0) - (b.episode ?? 0) || a.date - b.date || a.id - b.id).flatMap(f => {
      const season = f.season ?? 0;
      const episode = f.episode ?? f.id;
      const videoId = [id, season, episode].join(":");
      if (seen.has(videoId)) return [];
      seen.add(videoId);
      return [{ id: videoId, season, episode, released: new Date(f.date * 1000).toISOString(),
        title: season ? "T" + season + "E" + episode : f.special ?? "Sin numerar" }];
    });
    return { meta: { ...this.card(row, topic, base), videos } };
  }

  streams(user: InstanceProfile, id: string, season: number, episode: number, base: string) {
    const match = this.resolve(user, id);
    if (!match) return { streams: [] };
    const { row, topic, files } = match;
    const chatId = row.group.slice(4);
    const accessHash = row.accessHash;
    if (!accessHash) return { streams: [] };
    return { streams: files.filter(f => (f.season ?? 0) === season && (f.episode ?? f.id) === episode)
      .map(f => formatStreamForStremio(user.token, {
        peer: { kind: "channel", id: chatId, accessHash }, chatId,
        channelTitle: row.name, messageId: f.id, uploadedAt: f.date, fileName: null,
        fileSize: f.size, mimeType: null, season: f.season, episode: f.episode,
      }, { title: topic.title }, base, user.language)).filter(Boolean) };
  }
}
