import { EventEmitter } from "events";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { ConfigService } from "@nestjs/config";
import { Request } from "express";
import bigInt from "big-integer";
import { Api } from "teleproto";
import { ForumService } from "./forum-service";
import { numbering, reconcileSeasons, videoOf, ForumVideo } from "./forum-parser";
import { SeriesChannelController } from "./series-channel.controller";
import { StreamController } from "./stream.controller";
import { InstanceProfile } from "../user/instance-profile";

const title = "Cyberpunk: Edgerunners 2";
describe("forum numbering", () => {
  it.each([
    ["Cyberpunk Edgerunners s2 - cap 1", "", 2, 1],
    ["Cyberpunk Edgerunners s2 - cap 2", "", 2, 2],
    ["", "Sample.S02E03.mkv", 2, 3], ["2x03", "", 2, 3],
    ["cap 03", "", 1, 3], ["", "10.mp4", 1, 10],
  ])("%s %s", (caption, filename, season, episode) => {
    expect(numbering(title, caption, filename)).toEqual({ season, episode });
  });
  it.each([
    ["Galaxy 3rd season - cap 07", "Galaxy.mp4", 3, 7],
    ["Galaxy 2ª temporada - capítulo 12", "Galaxy.mp4", 2, 12],
    ["Galaxy 07", "Galaxy_7.mp4", 1, 7],
    ["Galaxy 07 (final)", "", 1, 7],
    ["Galaxy cap 05", "GAL2_05.mp4", 2, 5],
    ["Galaxy (S2) - cap 13", "A&S 13.mp4", 2, 13],
    ["Galaxy S2 - cap 1", "Galaxy cap 2-1.mp4", 2, 1],
  ])("interprets %s with %s", (text, file, season, episode) => {
    expect(numbering("Galaxy", text, file)).toEqual({ season, episode });
  });

  it("rejects title digits, dates, ambiguous suffixes and conflicting numbers", () => {
    expect(numbering("Galaxy 2", "Galaxy 2", "Galaxy 2.mp4")).toEqual({});
    expect(numbering("Galaxy", "Galaxy 2026", "2026.mp4")).toEqual({});
    expect(numbering("Galaxy", "Galaxy 10", "Galaxy 09.mp4")).toEqual({});
    expect(numbering("Galaxy", "Galaxy 720", "Galaxy 720.mp4")).toEqual({});
    expect(numbering("Galaxy", "Galaxy parte 2", "Galaxy parte 2.mp4")).toEqual({});
    expect(numbering("Galaxy", "Galaxy cap 01", "Galaxy cap 02.mp4")).toEqual({});
  });

  it("retains a single special for ranges and explicit zero, without fabricating episodes", () => {
    expect(videoOf(post(15, "Manga 120 al 124"), "Galaxy")?.special).toBe("Manga 120–124");
    expect(videoOf(post(16, "Galaxy Cap 0"), "Galaxy")?.special).toBe("Episodio 0");
    expect(numbering("Galaxy", "Manga 120 al 124", "124.mp4")).toEqual({});
    expect(videoOf(post(17, "Galaxy caps 1, 2, 3 y 4"), "Galaxy")?.special).toBe("Capítulos 1–4");
    expect(numbering("Galaxy", "Galaxy S3 caps 6, 7 y 8", "Galaxy S3 cap 6.mp4"))
      .toEqual({ season: 3, episode: 6 });
  });

  it("ignores dates before temporada and validates a conflicting caption against both neighbors", () => {
    expect(numbering("Galaxy", "Galaxy S2 cap 12", "2025_03_23_temporada_file.mp4"))
      .toEqual({ season: 2, episode: 12 });
    const files: ForumVideo[] = [
      { id: 1, season: 2, episode: 12, size: 2, date: 1 },
      { id: 2, candidate: { season: 2, episode: 13 }, size: 2, date: 2 },
      { id: 3, season: 2, episode: 14, size: 2, date: 3 },
    ];
    reconcileSeasons(files);
    expect(files[1].episode).toBe(13);
    files[2].season = 3;
    reconcileSeasons(files);
    expect(files[1].episode).toBeUndefined();
  });

  it("fills only continuous season runs bounded by consistent markers", () => {
    const files: ForumVideo[] = [1,2,3,4,6].map(episode => ({
      episode, id: episode, date: episode, size: 12, season: episode % 2 ? 3 : 1, implicit: episode % 2 === 0,
    }));
    reconcileSeasons(files.reverse());
    expect(files.reverse().map(f => f.season)).toEqual([3,3,3,1,1]);
  });

  it("keeps titles, resolutions and conflicting numbers unnumbered", () => {
    expect(numbering(title, title, "Cyberpunk Edgerunners 2.mp4")).toEqual({});
    expect(numbering(title, "cap 2", "S02E03.mp4")).toEqual({});
    expect(numbering(title, "avance", "1080.mp4")).toEqual({});
  });
});

const group = "-100555";
const user = { token: "fixture-a", session_string: "fake", language: "es" } as InstanceProfile;
const other = { ...user, token: "fixture-b" };
const fixture = (token: string) => ({ token, sessionString: "fake", selectedSeriesChannels: ["-100777"] });
function post(id: number, text: string, topic = 20, parent?: number) {
  return new Api.Message({
    id, message: text, date: 1000 + id, peerId: new Api.PeerChannel({ channelId: bigInt(555) }),
    replyTo: new Api.MessageReplyHeader({ forumTopic: true,
      replyToMsgId: parent ?? topic, replyToTopId: parent ? topic : undefined }),
    media: new Api.MessageMediaDocument({ document: new Api.Document({
      id: bigInt(id), accessHash: bigInt(1), fileReference: Buffer.alloc(0), date: 1000,
      mimeType: "video/mp4", size: bigInt(500), dcId: 2, attributes: [],
    }) }),
  });
}
function topic(id: number, name: string) {
  return new Api.ForumTopic({ id, title: name, closed: id === 20, date: 100, topMessage: id + 50 } as any);
}

describe("personal forum series", () => {
  let service: ForumService;
  let dir: string;
  let config: ConfigService;
  let name: string;
  let now: number;
  const accounts = {
    events: new EventEmitter(), getConfig: () => ({ publicUrl: "https://fixture.invalid" }),
    isEmbedded: () => false, getProfile: () => user,
    getUsers: () => ({ a: fixture(user.token), b: fixture(other.token) }),
    getUserByToken: fixture,
  };
  const client = {
    getEntity: jest.fn(async () => new Api.Channel({ id: bigInt(555), forum: true,
      accessHash: bigInt(888), title: "Test group" } as any)),
    getForumTopics: jest.fn(async (_peer, options) => ({
      count: 5, messages: [], topics: options.offsetTopic ?
        [topic(21, title), topic(22, "Anuncios")] :
        [topic(1, "General"), topic(19, "Clips"), topic(20, name)],
    })),
    invoke: jest.fn(async (q: Api.messages.GetHistory) => ({
      messages: q.minId ? (q.offsetId ? [] : [post(61, "cap 11")]) :
        q.offsetId === 0 ? [post(60, title), post(59, "cap 10"), post(58, "cap 2", 20, 45)] :
        q.offsetId === 58 ? [post(57, "cap 2"), post(56, "cap 3", 21), post(55, "teaser")] : [],
    })),
  };
  function start() {
    return new ForumService(config, accounts as any, {
      getOrInitializeClient: async () => client, retainClient: () => () => undefined,
    } as any, { findForumPoster: async () => null } as any);
  }
  async function ticks(n: number) {
    for (let i = 0; i < n; i++) await service.tick();
  }
  async function enable() {
    service.configure(user, group, { action: "preview" });
    await ticks(2);
    expect(client.invoke).not.toHaveBeenCalled();
    expect(service.status(user, group).topics.filter(t => t.excluded).map(t => t.id)).toEqual([1,19,22]);
    service.configure(user, group, { action: "save", enabled: true, name: "Fixture row" });
  }
  beforeEach(() => {
    jest.clearAllMocks();
    now = 100000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    name = title;
    dir = mkdtempSync(join(tmpdir(), "forum-fixture-"));
    config = new ConfigService({ storage: { dataDir: dir } });
    service = start();
  });
  afterEach(() => {
    service.onApplicationShutdown();
    jest.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("resumes pages and resolves manifest → catalog → closed topic → streams in isolation", async () => {
    expect(service.catalogs(user)).toEqual([]);
    await enable();
    await ticks(3);
    service.onApplicationShutdown();
    service = start();
    await ticks(2);
    expect(client.invoke.mock.calls.map(([q]) => q.offsetId)).toEqual([0,58,55]);
    const req = { user } as Request;
    const manifest = await new StreamController(null!, null!, config, null!, null!, accounts as any, service).getManifest(req);
    expect(manifest.catalogs.map(c => c.id).slice(0,5)).toEqual([
      "telegram_live", "telegram_channels", "telegram_series", "telegram_folders", "tg_library",
    ]);
    const row = manifest.catalogs[5];
    expect(row).toMatchObject({ type: "series", name: "Fixture row" });
    const controller = new SeriesChannelController(null!, accounts as any, config, service);
    const cards = controller.forumCatalog(req, row.id.slice("forum_".length)).metas;
    expect(cards).toHaveLength(2);
    expect(row).toMatchObject({ extra: [{ name: "search", isRequired: false }] });
    const suffix = row.id.slice("forum_".length);
    expect(controller.forumCatalog(req, suffix, "CYBERPÚNK edge").metas).toEqual(cards);
    for (const query of ["Clips", "Other title", "   "]) {
      expect(controller.forumCatalog(req, suffix, query).metas).toEqual([]);
    }
    expect(service.catalog(other, row.id, "", "Cyberpunk").metas).toEqual([]);
    expect(cards[0].id).not.toBe(cards[1].id);
    const id = cards[0].id.slice("tg_series_".length);
    const { meta } = await controller.meta(req, id) as any;
    expect(meta.videos.map((v: any) => v.title)).toEqual(["T1E2","T1E10","Sin numerar","Sin numerar"]);
    expect(meta.videos[2].released < meta.videos[3].released).toBe(true);
    const streamId = encodeURIComponent(meta.videos[0].id.slice("tg_series_".length));
    const { streams } = await controller.streams(req, streamId);
    expect(streams.map(s => s?.url)).toEqual([
      "https://fixture.invalid/fixture-a/watch/channel/555/888/58",
      "https://fixture.invalid/fixture-a/watch/channel/555/888/57",
    ]);
    expect(service.catalog(other, row.id, "").metas).toEqual([]);
    expect((await controller.streams({ user: other } as Request, streamId)).streams).toEqual([]);
    name = "Renamed";
    now += 601000;
    await ticks(4);
    expect(client.invoke.mock.calls[3][0].minId).toBe(60);
    expect(service.meta(user, cards[0].id, "").meta).toMatchObject({ name, id: cards[0].id });
    expect(service.meta(user, cards[0].id, "").meta?.videos).toHaveLength(5);
    service.configure(user, group, { action: "save", enabled: true, name, known: [20], excluded: [20] });
    expect((await controller.streams(req, streamId)).streams).toEqual([]);
    service.configure(user, group, { action: "save", enabled: false });
    expect(service.catalogs(user)).toEqual([]);
  });

  it("discovers a new topic and its first video on a scheduled incremental pass", async () => {
    await enable();
    await ticks(5);
    const catalog = service.catalogs(user)[0].id;
    const before = service.catalog(user, catalog, "").metas.map(c => c.id);
    client.getForumTopics.mockResolvedValueOnce({
      count: 6, messages: [], topics: [topic(1, "General"), topic(19, "Clips"),
        topic(20, title), topic(21, title), topic(22, "Anuncios"), topic(61, "New show")],
    });
    client.invoke.mockResolvedValueOnce({ messages: [post(62, "cap 1", 61)] })
      .mockResolvedValueOnce({ messages: [] });
    now += 601000;
    await ticks(3);
    const after = service.catalog(user, catalog, "").metas;
    expect(after).toHaveLength(3);
    const added = after.find(c => !before.includes(c.id));
    expect(added?.name).toBe("New show");
    expect(service.meta(user, added?.id ?? "", "").meta?.videos).toMatchObject([{ season: 1, episode: 1 }]);
  });

  it("keeps a personal poster selection across topic refreshes without changing episode IDs", async () => {
    await enable();
    await ticks(5);
    const id = service.catalogs(user)[0].id;
    const card = service.catalog(user, id, "").metas[0];
    const before = service.meta(user, card.id, "").meta?.videos;
    service.configure(user, group, { action: "save", enabled: true, name: "Row",
      posters: [{ topic: 20, series: 42 }] });
    service.onApplicationShutdown();
    service = start();
    now += 601000;
    await ticks(4);
    expect(service.status(user, group).topics.find(t => t.id === 20)?.posterSeries).toBe(42);
    expect(service.status(other, group).topics).toHaveLength(0);
    expect(service.meta(user, card.id, "").meta?.videos).toEqual(expect.arrayContaining(before ?? []));
    service.configure(user, group, { action: "save", enabled: true, name: "Row",
      posters: [{ topic: 20, series: 0 }] });
    expect(service.status(user, group).topics.find(t => t.id === 20)?.posterSeries).toBeUndefined();
  });

  it("hides stale cards after a permission failure and supports a manual rebuild", async () => {
    await enable();
    await ticks(5);
    const id = service.catalogs(user)[0].id;
    const card = service.catalog(user, id, "").metas[0];
    client.getEntity.mockRejectedValueOnce({ errorMessage: "CHANNEL_PRIVATE" });
    now += 601000;
    await ticks(1);
    expect(service.catalogs(user)).toEqual([]);
    expect(service.meta(user, card.id, "").meta).toBeNull();
    expect(service.streams(user, card.id, 1, 2, "").streams).toEqual([]);
    service.configure(user, group, { action: "rescan" });
    await ticks(5);
    expect(service.streams(user, card.id, 1, 2, "").streams).toHaveLength(2);
  });

  it("honors Telegram backoff across restart", async () => {
    client.getForumTopics.mockRejectedValueOnce({ seconds: 45 });
    service.configure(user, group, { action: "preview" });
    await ticks(1);
    service.onApplicationShutdown();
    service = start();
    now += 44000;
    await ticks(1);
    expect(client.getForumTopics).toHaveBeenCalledTimes(1);
    now += 1000;
    await ticks(1);
    expect(client.getForumTopics).toHaveBeenCalledTimes(2);
  });
});
