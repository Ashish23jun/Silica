// Stock footage and photos: search providers, and fetch a pick into the project with its credit.
//
// Providers are switched on by their API key: PEXELS_API_KEY, PIXABAY_API_KEY. Results carry an id
// like "pexels:video:123"; fetching downloads one file (sized for the edit) into media/stock/ and
// records who made it and where it came from in media/stock/credits.json. Downloads are only taken
// from the providers' own hosts, and capped in size.
import fs from "node:fs";
import path from "node:path";
import { writeAtomic } from "../project/project.ts";

export type StockKind = "video" | "photo";
export type Orientation = "landscape" | "portrait" | "square";

export type StockFile = { url: string; width: number; height: number; fps?: number; type: string };
export type StockItem = {
  id: string;
  provider: string;
  kind: StockKind;
  title: string;
  width: number;
  height: number;
  duration?: number;
  author: string;
  page: string;
  preview?: string;
  files: StockFile[];
};

type Fetch = typeof fetch;

export interface Provider {
  name: string;
  /** Hosts that files and previews may be downloaded from. */
  hosts: string[];
  search(q: { query: string; kind: StockKind; orientation?: Orientation; count: number }, f: Fetch): Promise<StockItem[]>;
  get(kind: StockKind, id: string, f: Fetch): Promise<StockItem>;
  license: string;
}

async function getJson(f: Fetch, url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await f(url, { headers });
  if (res.status === 401 || res.status === 403) throw new Error(`the stock provider refused the API key (HTTP ${res.status})`);
  if (res.status === 429) throw new Error("the stock provider's rate limit was reached: try again later");
  if (!res.ok) throw new Error(`the stock provider answered HTTP ${res.status}`);
  return res.json();
}

// ---------- Pexels ----------

type PexelsVideo = {
  id: number; width: number; height: number; duration: number; url: string; image?: string;
  user: { name: string; url: string };
  video_files: { link: string; width: number | null; height: number | null; fps?: number | null; file_type: string }[];
};
type PexelsPhoto = {
  id: number; width: number; height: number; url: string; alt?: string; photographer: string; photographer_url: string;
  src: Record<string, string>;
};

const titleFromUrl = (u: string) => decodeURIComponent(u.split("/").filter(Boolean).at(-1) ?? "").replace(/-\d+$/, "").replace(/-/g, " ");

function pexels(key: string): Provider {
  const h = { Authorization: key };
  const video = (v: PexelsVideo): StockItem => ({
    id: `pexels:video:${v.id}`, provider: "Pexels", kind: "video", title: titleFromUrl(v.url) || `video ${v.id}`,
    width: v.width, height: v.height, duration: v.duration, author: v.user.name, page: v.url, preview: v.image,
    files: v.video_files
      .filter((x) => x.width && x.height && x.file_type === "video/mp4")
      .map((x) => ({ url: x.link, width: x.width!, height: x.height!, fps: x.fps ?? undefined, type: "mp4" })),
  });
  const photo = (p: PexelsPhoto): StockItem => ({
    id: `pexels:photo:${p.id}`, provider: "Pexels", kind: "photo", title: p.alt || titleFromUrl(p.url) || `photo ${p.id}`,
    width: p.width, height: p.height, author: p.photographer, page: p.url, preview: p.src.medium,
    files: [
      { url: p.src.original!, width: p.width, height: p.height, type: "jpg" },
      ...(p.src.large2x ? [{ url: p.src.large2x, width: Math.round((p.width * 1300) / p.height), height: 1300, type: "jpg" }] : []),
    ],
  });
  return {
    name: "pexels",
    hosts: ["api.pexels.com", "videos.pexels.com", "images.pexels.com", "player.vimeo.com"],
    license: "Pexels License: free to use, no attribution required (credit appreciated)",
    async search({ query, kind, orientation, count }, f) {
      const qs = new URLSearchParams({ query, per_page: String(count), ...(orientation ? { orientation } : {}) });
      if (kind === "video") return ((await getJson(f, `https://api.pexels.com/videos/search?${qs}`, h)) as { videos: PexelsVideo[] }).videos.map(video);
      return ((await getJson(f, `https://api.pexels.com/v1/search?${qs}`, h)) as { photos: PexelsPhoto[] }).photos.map(photo);
    },
    async get(kind, id, f) {
      if (kind === "video") return video((await getJson(f, `https://api.pexels.com/videos/videos/${id}`, h)) as PexelsVideo);
      return photo((await getJson(f, `https://api.pexels.com/v1/photos/${id}`, h)) as PexelsPhoto);
    },
  };
}

// ---------- Pixabay ----------

type PixabayHit = {
  id: number; pageURL: string; tags: string; user: string; duration?: number;
  imageWidth?: number; imageHeight?: number; largeImageURL?: string; webformatURL?: string; previewURL?: string;
  videos?: Record<string, { url: string; width: number; height: number; thumbnail?: string }>;
};

function pixabay(key: string): Provider {
  const toItem = (kind: StockKind) => (hit: PixabayHit): StockItem => {
    if (kind === "video") {
      const files = Object.values(hit.videos ?? {}).filter((x) => x.url && x.width && x.height);
      const big = files.reduce((a, b) => (b.width > a.width ? b : a), files[0] ?? { width: 0, height: 0, url: "" });
      return {
        id: `pixabay:video:${hit.id}`, provider: "Pixabay", kind, title: hit.tags, width: big.width, height: big.height, duration: hit.duration,
        author: hit.user, page: hit.pageURL, preview: files.find((x) => x.thumbnail)?.thumbnail,
        files: files.map((x) => ({ url: x.url, width: x.width, height: x.height, type: "mp4" })),
      };
    }
    return {
      id: `pixabay:photo:${hit.id}`, provider: "Pixabay", kind, title: hit.tags, width: hit.imageWidth ?? 0, height: hit.imageHeight ?? 0,
      author: hit.user, page: hit.pageURL, preview: hit.webformatURL ?? hit.previewURL,
      files: hit.largeImageURL ? [{ url: hit.largeImageURL, width: hit.imageWidth ?? 0, height: hit.imageHeight ?? 0, type: "jpg" }] : [],
    };
  };
  const ORIENT: Record<Orientation, string> = { landscape: "horizontal", portrait: "vertical", square: "all" };
  return {
    name: "pixabay",
    hosts: ["pixabay.com", "cdn.pixabay.com"],
    license: "Pixabay Content License: free to use, no attribution required",
    async search({ query, kind, orientation, count }, f) {
      const qs = new URLSearchParams({ key, q: query, per_page: String(Math.max(3, count)), safesearch: "true", ...(orientation ? { orientation: ORIENT[orientation] } : {}) });
      const url = kind === "video" ? `https://pixabay.com/api/videos/?${qs}` : `https://pixabay.com/api/?${qs}&image_type=photo`;
      return ((await getJson(f, url)) as { hits: PixabayHit[] }).hits.slice(0, count).map(toItem(kind));
    },
    async get(kind, id, f) {
      const qs = new URLSearchParams({ key, id });
      const url = kind === "video" ? `https://pixabay.com/api/videos/?${qs}` : `https://pixabay.com/api/?${qs}`;
      const hit = ((await getJson(f, url)) as { hits: PixabayHit[] }).hits[0];
      if (!hit) throw new Error(`pixabay has no ${kind} ${id}`);
      return toItem(kind)(hit);
    },
  };
}

/** The providers switched on by API keys in the environment. */
export function providers(env: NodeJS.ProcessEnv = process.env): Provider[] {
  const out: Provider[] = [];
  if (env.PEXELS_API_KEY) out.push(pexels(env.PEXELS_API_KEY));
  if (env.PIXABAY_API_KEY) out.push(pixabay(env.PIXABAY_API_KEY));
  return out;
}

export const NO_PROVIDERS = "stock search isn't set up: set PEXELS_API_KEY or PIXABAY_API_KEY (free keys from pexels.com/api and pixabay.com/api/docs)";

export async function searchStock(
  ps: Provider[],
  q: { query: string; kind: StockKind; orientation?: Orientation; count?: number },
  f: Fetch = fetch,
): Promise<{ items: StockItem[]; errors: string[] }> {
  if (!ps.length) throw new Error(NO_PROVIDERS);
  const count = q.count ?? 8;
  const settled = await Promise.allSettled(ps.map((p) => p.search({ ...q, count: Math.ceil(count / ps.length) }, f)));
  const items: StockItem[] = [];
  const errors: string[] = [];
  settled.forEach((r, i) => (r.status === "fulfilled" ? items.push(...r.value) : errors.push(`${ps[i]!.name}: ${(r.reason as Error).message}`)));
  return { items: items.slice(0, count), errors };
}

/** The smallest file that still covers `need` pixels on its short side (or the biggest, if none does). */
export function pickFile(item: StockItem, need: number): StockFile {
  if (!item.files.length) throw new Error(`${item.id} has no downloadable file`);
  const short = (x: StockFile) => Math.min(x.width, x.height);
  const enough = item.files.filter((x) => short(x) >= need).sort((a, b) => short(a) - short(b));
  return enough[0] ?? [...item.files].sort((a, b) => short(b) - short(a))[0]!;
}

const MAX_BYTES = 400 * 1024 * 1024;

function allowed(url: string, hosts: string[]): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

/** Download a URL from one of the provider's hosts, to a file, within the size cap. */
export async function download(url: string, hosts: string[], to: string, f: Fetch = fetch): Promise<number> {
  if (!allowed(url, hosts)) throw new Error(`won't download from ${url}: not one of the provider's hosts`);
  const res = await f(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`download failed (HTTP ${res.status})`);
  if (res.url && !allowed(res.url, hosts)) throw new Error(`the download was redirected to ${new URL(res.url).hostname}, which isn't the provider's`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) throw new Error(`the file is ${Math.round(len / 1e6)} MB, over the ${MAX_BYTES / 1e6} MB limit`);
  const part = `${to}.part`;
  const out = fs.createWriteStream(part);
  let n = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      n += chunk.length;
      if (n > MAX_BYTES) throw new Error(`the file is over the ${MAX_BYTES / 1e6} MB limit`);
      if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
  } catch (e) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw e;
  }
  fs.renameSync(part, to);
  return n;
}

export type Credit = { file: string; id: string; provider: string; title: string; author: string; page: string; license: string; fetchedAt: string };

/**
 * Fetch a stock item into <projectDir>/media/stock/, sized so its short side covers `need` pixels.
 * Returns the file (relative to the project) and its credit. Already fetched: returns the same file.
 */
export async function fetchStock(ps: Provider[], id: string, projectDir: string, need: number, f: Fetch = fetch): Promise<{ file: string; credit: Credit; bytes: number; reused: boolean }> {
  const m = /^([a-z]+):(video|photo):([\w-]+)$/.exec(id);
  if (!m) throw new Error(`"${id}" isn't a stock id (they look like pexels:video:123)`);
  const p = ps.find((x) => x.name === m[1]);
  if (!p) throw new Error(ps.length ? `${m[1]} isn't set up (set ${m[1]!.toUpperCase()}_API_KEY)` : NO_PROVIDERS);
  const dir = path.join(projectDir, "media", "stock");
  const creditsFile = path.join(dir, "credits.json");
  const credits: Credit[] = fs.existsSync(creditsFile) ? (JSON.parse(fs.readFileSync(creditsFile, "utf8")) as Credit[]) : [];
  const known = credits.find((c) => c.id === id && fs.existsSync(path.join(projectDir, c.file)));
  if (known) return { file: known.file, credit: known, bytes: fs.statSync(path.join(projectDir, known.file)).size, reused: true };
  const item = await p.get(m[2] as StockKind, m[3]!, f);
  const pick = pickFile(item, need);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${m[1]}-${m[2]}-${m[3]}.${pick.type}`;
  const bytes = await download(pick.url, p.hosts, path.join(dir, name), f);
  const credit: Credit = { file: `media/stock/${name}`, id, provider: item.provider, title: item.title, author: item.author, page: item.page, license: p.license, fetchedAt: new Date().toISOString() };
  writeAtomic(creditsFile, `${JSON.stringify([...credits.filter((c) => c.id !== id), credit], null, 1)}\n`);
  return { file: credit.file, credit, bytes, reused: false };
}

/** Small preview images for results (only from the provider's hosts), for the agent to look at. */
export async function previews(ps: Provider[], items: StockItem[], f: Fetch = fetch): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  await Promise.all(
    items.map(async (it) => {
      const p = ps.find((x) => it.id.startsWith(`${x.name}:`));
      if (!p || !it.preview || !allowed(it.preview, p.hosts)) return;
      try {
        const res = await f(it.preview);
        if (res.ok) out.set(it.id, Buffer.from(await res.arrayBuffer()));
      } catch {
        // a missing preview is fine
      }
    }),
  );
  return out;
}
