import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CoverRequest, RenderRequest } from "./api";
import { NEEDS_PASSWORD, WORD_COVER } from "./types";

// renderCache keeps module state (cache, queue), so each test gets a fresh copy.
// The Tauri mock is re-imported after the reset so it is the same instance the
// fresh renderCache talks to.
let rc: typeof import("./renderCache");
let tauriMock: typeof import("../test/tauri").tauriMock;
beforeEach(async () => {
  vi.resetModules();
  rc = await import("./renderCache");
  tauriMock = (await import("../test/tauri")).tauriMock;
});

let n = 0;
const req = (extra: Partial<RenderRequest> = {}): RenderRequest => ({
  docId: 1,
  pageIndex: n++,
  width: 240,
  format: "jpeg",
  rotation: 0,
  edits: null,
  watermark: null,
  priority: "thumb",
  ...extra,
});

/** A render backend whose replies the test releases by hand. */
function manualBackend(bytes = 4) {
  const pending: { args: RenderRequest; resolve: () => void; reject: (e: unknown) => void }[] = [];
  tauriMock.handle(
    "render_page",
    (a) =>
      new Promise((resolve, reject) =>
        pending.push({ args: a.args as RenderRequest, resolve: () => resolve(new Uint8Array(bytes).buffer), reject }),
      ),
  );
  return pending;
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("renderKey", () => {
  it("ignores priority but not anything that changes pixels", () => {
    const base = req();
    expect(rc.renderKey({ ...base, priority: "view" })).toBe(rc.renderKey({ ...base, priority: "thumb" }));
    expect(rc.renderKey({ ...base, width: 360 })).not.toBe(rc.renderKey(base));
    expect(rc.renderKey({ ...base, rotation: 90 })).not.toBe(rc.renderKey(base));
  });
});

describe("requestRender", () => {
  it("caches results: a second request does not hit the backend", async () => {
    tauriMock.handle("render_page", () => new Uint8Array(4).buffer);
    const r = req({ priority: "view" });
    const url = await rc.requestRender(r);
    expect(url).toMatch(/^blob:/);
    expect(rc.cached(r)).toBe(url);
    expect(await rc.requestRender(r)).toBe(url);
    expect(tauriMock.calls("render_page")).toHaveLength(1);
  });

  it("de-duplicates identical in-flight requests", async () => {
    const pending = manualBackend();
    const r = req({ priority: "view" });
    const a = rc.requestRender(r);
    const b = rc.requestRender({ ...r });
    expect(pending).toHaveLength(1);
    pending[0].resolve();
    expect(await a).toBe(await b);
  });

  it("runs at most three thumbnails at once, newest first", async () => {
    const pending = manualBackend();
    const reqs = Array.from({ length: 5 }, () => req());
    const results = reqs.map((r) => rc.requestRender(r));
    expect(pending.map((p) => p.args.pageIndex)).toEqual(reqs.slice(0, 3).map((r) => r.pageIndex));
    pending[0].resolve();
    await flush();
    // The newest queued request (index 4) goes before the older one (index 3).
    expect(pending[3].args.pageIndex).toBe(reqs[4].pageIndex);
    for (const p of pending.slice(1)) p.resolve();
    await flush();
    pending[4].resolve();
    await Promise.all(results);
    expect(pending).toHaveLength(5);
  });

  it("view requests skip the thumbnail queue", async () => {
    const pending = manualBackend();
    for (let i = 0; i < 4; i++) rc.requestRender(req());
    expect(pending).toHaveLength(3);
    rc.requestRender(req({ priority: "view" }));
    expect(pending).toHaveLength(4);
  });

  it("sends at most two page views at once and runs the lowest rank next", async () => {
    const pending = manualBackend();
    const ranks = new Map<number, number>();
    const view = (rank: number) => {
      const r = req({ priority: "view" });
      ranks.set(r.pageIndex, rank);
      return { r, p: rc.requestRender(r, undefined, () => ranks.get(r.pageIndex)!) };
    };
    const jobs = [view(3), view(2), view(5), view(1), view(4)];
    expect(pending).toHaveLength(2);
    // Ranks are read when a job is picked: the reader moved, so job 2 is now nearest.
    ranks.set(jobs[2].r.pageIndex, 0);
    pending[0].resolve();
    await flush();
    expect(pending[2].args.pageIndex).toBe(jobs[2].r.pageIndex);
    pending[1].resolve();
    await flush();
    expect(pending[3].args.pageIndex).toBe(jobs[3].r.pageIndex);
    pending[2].resolve();
    await flush();
    expect(pending[4].args.pageIndex).toBe(jobs[4].r.pageIndex);
    for (const p of pending.slice(3)) p.resolve();
    await Promise.all(jobs.map((j) => j.p));
  });

  it("page views without a rank run in request order", async () => {
    const pending = manualBackend();
    const reqs = Array.from({ length: 3 }, () => req({ priority: "view" }));
    const results = reqs.map((r) => rc.requestRender(r));
    pending[0].resolve();
    await flush();
    expect(pending[2].args.pageIndex).toBe(reqs[2].pageIndex);
    for (const p of pending.slice(1)) p.resolve();
    await Promise.all(results);
  });

  it("drops page views that were aborted before starting", async () => {
    const pending = manualBackend();
    rc.requestRender(req({ priority: "view" }));
    rc.requestRender(req({ priority: "view" }));
    const ctrl = new AbortController();
    const queued = rc.requestRender(req({ priority: "view" }), ctrl.signal);
    ctrl.abort();
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    pending[0].resolve();
    await flush();
    expect(pending).toHaveLength(2);
  });

  it("drops queued thumbnails that were aborted before starting", async () => {
    const pending = manualBackend();
    for (let i = 0; i < 3; i++) rc.requestRender(req());
    const ctrl = new AbortController();
    const queued = rc.requestRender(req(), ctrl.signal);
    ctrl.abort();
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    pending[0].resolve();
    await flush();
    expect(pending).toHaveLength(3);
  });

  it("rejects a job whose signal aborted while it waited in the queue", async () => {
    const pending = manualBackend();
    for (let i = 0; i < 3; i++) rc.requestRender(req());
    const ctrl = new AbortController();
    const queued = rc.requestRender(req(), ctrl.signal);
    // Abort without the listener path: mark aborted, then let pump() find it.
    Object.defineProperty(ctrl.signal, "aborted", { value: true });
    pending[0].resolve();
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
  });

  it("a queued duplicate of an in-flight thumbnail shares its result", async () => {
    const pending = manualBackend();
    const view = req({ priority: "view" });
    const first = rc.requestRender(view);
    for (let i = 0; i < 3; i++) rc.requestRender(req());
    const dup = rc.requestRender({ ...view, priority: "thumb" });
    expect(dup).toBe(first);
    pending[0].resolve();
    expect(await dup).toBe(await first);
  });

  it("queued jobs whose key became in-flight share it", async () => {
    const pending = manualBackend();
    const fillers = Array.from({ length: 3 }, () => req());
    for (const f of fillers) rc.requestRender(f);
    const r = req();
    const queued = rc.requestRender(r);
    // Same key starts as a view render while the thumb waits.
    rc.requestRender({ ...r, priority: "view" });
    pending[0].resolve();
    await flush();
    pending[3].resolve();
    await expect(queued).resolves.toMatch(/^blob:/);
    expect(pending).toHaveLength(4);
  });

  it("propagates backend errors and does not cache them", async () => {
    let fail = true;
    tauriMock.handle("render_page", () => {
      if (fail) throw new Error("render failed");
      return new Uint8Array(4).buffer;
    });
    const r = req();
    await expect(rc.requestRender(r)).rejects.toThrow("render failed");
    fail = false;
    await expect(rc.requestRender(r)).resolves.toMatch(/^blob:/);
  });

  it("evicts old entries past the byte budget and revokes their URLs", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    let u = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:big/${++u}`);
    // 200 MB each: the view budget (128 MB) holds one (the newest always stays).
    tauriMock.handle("render_page", () => ({ byteLength: 0 }));
    const big = 200 * 1024 * 1024;
    vi.spyOn(globalThis, "Blob").mockImplementation(function (this: Blob) {
      return { size: big, type: "image/jpeg" } as Blob;
    } as unknown as typeof Blob);
    const a = req({ priority: "view" });
    const b = req({ priority: "view" });
    await rc.requestRender(a);
    await rc.requestRender(b);
    expect(rc.cached(a)).toBeUndefined();
    expect(rc.cached(b)).toBeDefined();
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it("keeps separate budgets, so page views never evict thumbnails", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    let u = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:kind/${++u}`);
    let size = 1;
    vi.spyOn(globalThis, "Blob").mockImplementation(function (this: Blob) {
      return { size, type: "image/png" } as Blob;
    } as unknown as typeof Blob);
    tauriMock.handle("render_page", () => ({ byteLength: 0 }));

    const thumb = req();
    await rc.requestRender(thumb);
    size = rc.BUDGET.view.bytes; // each view fills the view budget on its own
    const views = Array.from({ length: 3 }, () => req({ priority: "view" }));
    for (const v of views) await rc.requestRender(v);

    expect(rc.cached(thumb)).toBeDefined();
    expect(rc.cached(views[0])).toBeUndefined();
    expect(rc.cached(views[1])).toBeUndefined();
    expect(rc.cached(views[2])).toBeDefined();
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it("caps the number of entries per kind, least recently used first", async () => {
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    tauriMock.handle("render_page", () => new Uint8Array(1).buffer);
    const max = rc.BUDGET.view.entries;
    const views = Array.from({ length: max + 1 }, () => req({ priority: "view" }));
    await rc.requestRender(views[0]);
    await rc.requestRender(views[1]);
    rc.cached(views[0]); // touch: views[1] is now the oldest
    for (const v of views.slice(2)) await rc.requestRender(v);
    expect(rc.cached(views[0])).toBeDefined();
    expect(rc.cached(views[1])).toBeUndefined();
    expect(rc.cached(views[max])).toBeDefined();
  });
});

let c = 0;
const cover = (extra: Partial<CoverRequest> = {}): CoverRequest => ({
  id: c++,
  stamp: "1",
  pageIndex: 0,
  width: 180,
  hold: false,
  ...extra,
});
/** The `render_cover` reply: page count (u32 LE), then the JPEG bytes. */
function coverReply(pages: number, bytes = 4): ArrayBuffer {
  const buf = new ArrayBuffer(4 + bytes);
  new DataView(buf).setUint32(0, pages, true);
  return buf;
}
/** A cover backend whose replies the test releases by hand. */
function manualCovers(pages = 3) {
  const pending: { args: CoverRequest; resolve: () => void; reject: (e: unknown) => void }[] = [];
  tauriMock.handle(
    "render_cover",
    (a) =>
      new Promise((resolve, reject) =>
        pending.push({ args: a.args as CoverRequest, resolve: () => resolve(coverReply(pages)), reject }),
      ),
  );
  return pending;
}

describe("coverKey", () => {
  it("ignores hold, not the stamp, page or width, and never matches a render key", () => {
    const base = cover();
    expect(rc.coverKey({ ...base, hold: true })).toBe(rc.coverKey(base));
    expect(rc.coverKey({ ...base, stamp: "2" })).not.toBe(rc.coverKey(base));
    expect(rc.coverKey({ ...base, pageIndex: 1 })).not.toBe(rc.coverKey(base));
    expect(rc.coverKey({ ...base, width: 360 })).not.toBe(rc.coverKey(base));
    expect(rc.coverKey(base)).toMatch(/^c/);
    expect(rc.coverKey(base)).not.toMatch(/^[0-9a-z]+$/);
  });
});

describe("requestCover", () => {
  it("caches a cover with its page count", async () => {
    tauriMock.handle("render_cover", () => coverReply(3));
    const r = cover();
    expect(rc.cachedCover(r)).toBeUndefined();
    const got = await rc.requestCover(r);
    expect(got).toEqual({ url: expect.stringMatching(/^blob:/), pages: 3 });
    expect(rc.cachedCover({ ...r, hold: true })).toEqual(got);
    expect(await rc.requestCover(r)).toEqual(got);
    expect(tauriMock.calls("render_cover")).toHaveLength(1);
  });

  it("a new stamp is a new cover", async () => {
    tauriMock.handle("render_cover", () => coverReply(3));
    const r = cover();
    await rc.requestCover(r);
    expect(rc.cachedCover({ ...r, stamp: "2" })).toBeUndefined();
    await rc.requestCover({ ...r, stamp: "2" });
    expect(tauriMock.calls("render_cover")).toHaveLength(2);
  });

  it("de-duplicates identical in-flight covers", async () => {
    const pending = manualCovers();
    const r = cover();
    const a = rc.requestCover(r);
    const b = rc.requestCover({ ...r, hold: true });
    expect(pending).toHaveLength(1);
    pending[0].resolve();
    expect(await a).toEqual(await b);
  });

  it("sends at most two at once and runs on-screen covers before preloads", async () => {
    const pending = manualCovers();
    const preload = () => rc.COVER_RANK.preload;
    const reqs = Array.from({ length: 5 }, () => cover());
    const results = reqs.map((r) => rc.requestCover(r, undefined, preload));
    const shown = cover();
    results.push(rc.requestCover(shown, undefined, () => rc.COVER_RANK.shown));
    expect(pending.map((p) => p.args.id)).toEqual([reqs[0].id, reqs[1].id]);
    pending[0].resolve();
    await flush();
    expect(pending[2].args.id).toBe(shown.id);
    pending[1].resolve();
    await flush();
    // Oldest preload next.
    expect(pending[3].args.id).toBe(reqs[2].id);
    for (const p of pending.slice(2)) p.resolve();
    await flush();
    for (const p of pending.slice(4)) p.resolve();
    await Promise.all(results);
    expect(pending).toHaveLength(6);
  });

  it("covers do not wait behind thumbnails", async () => {
    manualBackend();
    const pending = manualCovers();
    for (let i = 0; i < 4; i++) rc.requestRender(req());
    rc.requestCover(cover());
    expect(pending).toHaveLength(1);
  });

  it("remembers a locked file without asking again", async () => {
    tauriMock.handle("render_cover", () => {
      throw NEEDS_PASSWORD; // Tauri rejects with the error string
    });
    const r = cover();
    expect(await rc.requestCover(r)).toEqual({ locked: true });
    expect(rc.cachedCover(r)).toEqual({ locked: true });
    expect(await rc.requestCover(r)).toEqual({ locked: true });
    expect(tauriMock.calls("render_cover")).toHaveLength(1);
  });

  it("remembers a Word file, which has no cover, without asking again", async () => {
    tauriMock.handle("render_cover", () => {
      throw WORD_COVER;
    });
    const r = cover();
    expect(await rc.requestCover(r)).toEqual({ word: true });
    expect(rc.cachedCover(r)).toEqual({ word: true });
    expect(await rc.requestCover(r)).toEqual({ word: true });
    expect(tauriMock.calls("render_cover")).toHaveLength(1);
  });

  it("forgets the oldest locked file past the thumbnail entry budget", async () => {
    tauriMock.handle("render_cover", () => {
      throw new Error(NEEDS_PASSWORD);
    });
    const reqs = Array.from({ length: rc.BUDGET.thumb.entries + 1 }, () => cover());
    await Promise.all(reqs.map((r) => rc.requestCover(r)));
    expect(rc.cachedCover(reqs[0])).toBeUndefined();
    expect(rc.cachedCover(reqs[1])).toEqual({ locked: true });
    expect(rc.cachedCover(reqs.at(-1)!)).toEqual({ locked: true });
  });

  it("remembers a failed cover until the file changes", async () => {
    let fail = true;
    tauriMock.handle("render_cover", () => {
      if (fail) throw "Couldn't read the file.";
      return coverReply(2);
    });
    const r = cover();
    expect(await rc.requestCover(r)).toEqual({ failed: true });
    expect(rc.cachedCover(r)).toEqual({ failed: true });
    expect(await rc.requestCover({ ...r, hold: true })).toEqual({ failed: true });
    expect(tauriMock.calls("render_cover")).toHaveLength(1);
    fail = false;
    expect(await rc.requestCover(r)).toEqual({ failed: true });
    // A changed file has a new stamp and is tried again.
    await expect(rc.requestCover({ ...r, stamp: "2" })).resolves.toMatchObject({ pages: 2 });
    expect(tauriMock.calls("render_cover")).toHaveLength(2);
  });

  it("forgets the oldest failed cover past the thumbnail entry budget", async () => {
    tauriMock.handle("render_cover", () => {
      throw new Error("Timed out");
    });
    const reqs = Array.from({ length: rc.BUDGET.thumb.entries + 1 }, () => cover());
    await Promise.all(reqs.map((r) => rc.requestCover(r)));
    expect(rc.cachedCover(reqs[0])).toBeUndefined();
    expect(rc.cachedCover(reqs[1])).toEqual({ failed: true });
    expect(rc.cachedCover(reqs.at(-1)!)).toEqual({ failed: true });
  });

  it("drops covers aborted before they start", async () => {
    const pending = manualCovers();
    rc.requestCover(cover());
    rc.requestCover(cover());
    const ctrl = new AbortController();
    const queued = rc.requestCover(cover(), ctrl.signal);
    ctrl.abort();
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    pending[0].resolve();
    await flush();
    expect(pending).toHaveLength(2);
  });

  it("shares the thumbnail budget", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    let u = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:share/${++u}`);
    tauriMock.handle("render_page", () => new Uint8Array(1).buffer);
    tauriMock.handle("render_cover", () => coverReply(1, 1));
    const thumb = req();
    await rc.requestRender(thumb);
    // A page view stays: it has its own budget.
    const view = req({ priority: "view" });
    await rc.requestRender(view);
    const covers = Array.from({ length: rc.BUDGET.thumb.entries }, () => cover());
    await Promise.all(covers.map((r) => rc.requestCover(r)));
    expect(rc.cached(thumb)).toBeUndefined();
    expect(revoke).toHaveBeenLastCalledWith("blob:share/1");
    expect(rc.cached(view)).toBeDefined();
    await rc.requestCover(cover());
    expect(rc.cachedCover(covers[0])).toBeUndefined();
    expect(revoke).toHaveBeenLastCalledWith("blob:share/3");
  });
});

describe("pauseThumbnails", () => {
  it("holds queued thumbnails until every pause is lifted; page views go on", async () => {
    tauriMock.handle("render_page", () => new Uint8Array(4).buffer);
    const first = rc.pauseThumbnails();
    const second = rc.pauseThumbnails();
    const thumb = rc.requestRender(req({ priority: "thumb" }));
    await rc.requestRender(req({ priority: "view" }));
    const sent = () => tauriMock.calls("render_page").map((c) => (c.args as RenderRequest).priority);
    expect(sent()).toEqual(["view"]);

    first();
    first(); // a second call does nothing: still paused by the other holder
    await flush();
    expect(sent()).toEqual(["view"]);

    second();
    await thumb;
    expect(sent()).toEqual(["view", "thumb"]);
  });

  it("holds Home covers too, which run on the thumbnail workers", async () => {
    tauriMock.handle("render_cover", () => coverReply(1));
    const resume = rc.pauseThumbnails();
    const got = rc.requestCover(cover());
    await flush();
    expect(tauriMock.calls("render_cover")).toHaveLength(0);
    resume();
    expect(await got).toMatchObject({ pages: 1 });
  });
});
