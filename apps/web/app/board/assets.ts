/**
 * A board's images, kept by the realtime server (see
 * docs/decisions/0008-images-and-reactions.md): uploading a picture, after
 * shrinking it if it's big, and loading one to draw.
 *
 * An image added with no connection still goes on the board: its id is the
 * SHA-256 of the file, which this browser can work out as well as the
 * server, so the shape gets the id the upload will have. The file waits in
 * this browser (the Cache API, so it outlives a reload) and is sent once the
 * server can be reached; until then others see a placeholder, which fills
 * in by itself (the engine tries a failed image again every 10 s).
 */

/** Types the server takes. */
const ACCEPTED = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** Longest side an image is stored at, in pixels: plenty for a board, and 16 MB once decoded. */
export const MAX_IMAGE_SIDE = 2048;
/** Files up to this size are uploaded as they are when they're no bigger than `MAX_IMAGE_SIDE`. */
const KEEP_AS_IS_BYTES = 1024 * 1024;
/** The server's default limit, `NIRO_MAX_IMAGE_MB`. */
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export interface UploadedImage {
  /** The id to put on the image shape. */
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  /** True when it couldn't be sent yet: it's kept here and goes when the server can be reached. */
  readonly queued?: boolean;
}

export interface Assets {
  /** Uploads a picture; rejects with an `ImageError` that says why when it can't. */
  upload(file: Blob): Promise<UploadedImage>;
  /** Fetches and decodes an image to draw. */
  load(asset: string): Promise<ImageBitmap>;
  /**
   * Keeps copies of these images' files in this browser, for a paste into
   * another board to upload there (`adopt`). Replaces what the last copy kept.
   */
  stash(assets: readonly string[]): Promise<void>;
  /**
   * Uploads to this board an image file a copy on another board stashed,
   * and returns its id here; null when this browser doesn't have it.
   */
  adopt(asset: string): Promise<string | null>;
  /** Calls `listener` when an image added offline is later refused by the server, with why. */
  onRefused(listener: (message: string) => void): () => void;
  /** Sends the images still waiting, now; called when the connection comes back. */
  flush(): Promise<void>;
  destroy(): void;
}

/** Something to tell the person: the picture isn't one we can take, or the server said no. */
export class ImageError extends Error {
  /** The server's HTTP status, when it was the server that said no. */
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

interface AssetsOptions {
  boardId: string;
  /** The realtime server's `ws://` or `wss://` base URL; images are on the same host over HTTP. */
  realtimeUrl: string;
  /** A token for the board, from the web app. */
  token(): Promise<string>;
}

/**
 * Where copied images wait for a paste, in this browser: the Cache API, so
 * any tab of this site can read them. Images are on the realtime server per
 * board, and the clipboard holds only their ids, so a paste into another
 * board uploads them there from here.
 */
const CLIPBOARD_CACHE = "niro:clipboard-images";
const clipboardKey = (asset: string) => `/clipboard-images/${asset}`;
/** Files kept in memory for the next copy, at most: a board holds 50 MB of images. */
const MAX_REMEMBERED_BYTES = 64 * 1024 * 1024;

/** Where images added offline wait to be sent, keyed by board and id. */
const PENDING_CACHE = "niro:pending-images";
const pendingKey = (boardId: string, asset: string) =>
  `/pending-images/${encodeURIComponent(boardId)}/${asset}`;
/** Tries to send waiting images this often at first, doubling up to `RETRY_MAX_MS`. */
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 60_000;

/** The SHA-256 of `blob` in hex, as the server names it; null where the browser can't hash. */
export async function assetIdOf(blob: Blob): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** True for a failure to reach the server at all, rather than an answer from it. */
const unreachable = (error: unknown) =>
  error instanceof TypeError || (typeof navigator !== "undefined" && navigator.onLine === false);

export function createAssets({ boardId, realtimeUrl, token }: AssetsOptions): Assets {
  const base = `${realtimeUrl.replace(/^ws/, "http")}/assets/${encodeURIComponent(boardId)}`;
  const request = async (path: string, init: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${await token()}` },
    });
  // The files this tab loaded, so a copy doesn't fetch them again.
  const files = new Map<string, Blob>();
  let remembered = 0;
  const remember = (asset: string, blob: Blob) => {
    if (files.has(asset) || remembered + blob.size > MAX_REMEMBERED_BYTES) return;
    files.set(asset, blob);
    remembered += blob.size;
  };
  const fileOf = async (asset: string): Promise<Blob | null> => {
    const known = files.get(asset);
    if (known) return known;
    const response = await request(`/${asset}`);
    return response.ok ? response.blob() : null;
  };
  const send = async (blob: Blob): Promise<string> => {
    const response = await request("", {
      method: "POST",
      headers: { "content-type": blob.type },
      body: blob,
    });
    if (!response.ok) throw new ImageError(uploadRefusal(response.status), response.status);
    const { id } = (await response.json()) as { id: string };
    return id;
  };

  // Images added offline, waiting to be sent.
  const refusedListeners = new Set<(message: string) => void>();
  const pendingCache = () =>
    typeof caches === "undefined" ? Promise.resolve(null) : caches.open(PENDING_CACHE);
  const waiting = new Map<string, Blob>();
  let retryMs = RETRY_MIN_MS;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let flushing: Promise<void> | null = null;
  let destroyed = false;
  const scheduleRetry = () => {
    if (destroyed || retryTimer !== null || waiting.size === 0) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void flush();
    }, retryMs);
    retryMs = Math.min(RETRY_MAX_MS, retryMs * 2);
  };
  const queue = async (asset: string, blob: Blob) => {
    waiting.set(asset, blob);
    files.set(asset, blob);
    const cache = await pendingCache().catch(() => null);
    await cache?.put(pendingKey(boardId, asset), new Response(blob)).catch(() => {});
    scheduleRetry();
  };
  const sendWaiting = async () => {
    const cache = await pendingCache().catch(() => null);
    // Ones a reload left behind.
    if (cache) {
      const prefix = new URL(pendingKey(boardId, ""), location.href).href;
      for (const request of await cache.keys()) {
        if (!request.url.startsWith(prefix)) continue;
        const asset = request.url.slice(prefix.length);
        if (waiting.has(asset)) continue;
        const response = await cache.match(request);
        if (response) waiting.set(asset, await response.blob());
      }
    }
    for (const [asset, blob] of [...waiting]) {
      if (destroyed) return;
      try {
        await send(blob);
      } catch (error) {
        if (unreachable(error) || !(error instanceof ImageError) || error.status >= 500) {
          scheduleRetry();
          return;
        }
        // Refused for good (too big, the board full, a view-only link):
        // the shape stays, as a placeholder, and the person is told.
        for (const listener of refusedListeners)
          listener(`An image added offline couldn't be uploaded. ${error.message}`);
      }
      waiting.delete(asset);
      await cache?.delete(pendingKey(boardId, asset)).catch(() => {});
    }
    retryMs = RETRY_MIN_MS;
  };
  const flush = (): Promise<void> => {
    flushing ??= sendWaiting()
      .catch(() => scheduleRetry())
      .finally(() => {
        flushing = null;
      });
    return flushing;
  };
  const onOnline = () => void flush();
  if (typeof window !== "undefined") window.addEventListener("online", onOnline);
  // Anything a closed tab left waiting.
  void flush();

  return {
    async upload(file) {
      const prepared = await prepareImage(file);
      const { blob, width, height } = prepared;
      try {
        return { asset: await send(blob), width, height };
      } catch (error) {
        if (!unreachable(error)) throw error;
        const asset = await assetIdOf(blob);
        if (!asset) throw error;
        await queue(asset, blob);
        return { asset, width, height, queued: true };
      }
    },
    async load(asset) {
      let blob: Blob;
      try {
        const response = await request(`/${asset}`);
        if (!response.ok) throw new Error(`Image ${asset} failed with ${response.status}`);
        blob = await response.blob();
      } catch (error) {
        // One of ours that hasn't reached the server yet.
        const local = waiting.get(asset) ?? (await waitingFile(asset));
        if (!local) throw error;
        blob = local;
      }
      remember(asset, blob);
      return createImageBitmap(blob);
    },
    async stash(assets) {
      // Without the Cache API (pages not served over HTTPS), images stay on their board.
      if (typeof caches === "undefined") return;
      await caches.delete(CLIPBOARD_CACHE);
      if (assets.length === 0) return;
      const cache = await caches.open(CLIPBOARD_CACHE);
      await Promise.all(
        assets.map(async (asset) => {
          const blob = await fileOf(asset).catch(() => null);
          if (blob) await cache.put(clipboardKey(asset), new Response(blob));
        }),
      );
    },
    async adopt(asset) {
      if (typeof caches === "undefined") return null;
      const cache = await caches.open(CLIPBOARD_CACHE);
      const response = await cache.match(clipboardKey(asset));
      if (!response) return null;
      // Sent as it is (the response keeps its type), so it keeps its id.
      return send(await response.blob());
    },
    onRefused(listener) {
      refusedListeners.add(listener);
      return () => refusedListeners.delete(listener);
    },
    flush,
    destroy() {
      destroyed = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
      if (typeof window !== "undefined") window.removeEventListener("online", onOnline);
      refusedListeners.clear();
    },
  };

  /** A file waiting in this browser from before a reload. */
  async function waitingFile(asset: string): Promise<Blob | null> {
    const cache = await pendingCache().catch(() => null);
    const response = await cache?.match(pendingKey(boardId, asset));
    return response ? response.blob() : null;
  }
}

function uploadRefusal(status: number): string {
  if (status === 413) return "The image is too big, or this board has no room for more images.";
  if (status === 415) return "That file isn't a PNG, JPEG, GIF or WebP image.";
  if (status === 401 || status === 403) return "This link can't add images to the board.";
  return "The image couldn't be uploaded. Check your connection and try again.";
}

/**
 * The file to upload and its size in pixels. Small files are sent as they
 * are; big ones are drawn smaller and re-encoded (WebP keeps transparency;
 * where a browser can't write WebP, PNG, or JPEG if PNG is too big).
 */
async function prepareImage(file: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  if (!file.type.startsWith("image/")) throw new ImageError("That file isn't an image.");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ImageError("That image couldn't be read. Try a PNG, JPEG, GIF or WebP file.");
  }
  try {
    const { width, height } = bitmap;
    if (
      ACCEPTED.has(file.type) &&
      file.size <= KEEP_AS_IS_BYTES &&
      Math.max(width, height) <= MAX_IMAGE_SIDE
    )
      return { blob: file, width, height };
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ImageError("This browser can't prepare images.");
    ctx.drawImage(bitmap, 0, 0, w, h);
    let blob = await encode(canvas, "image/webp", 0.9);
    if (blob?.type !== "image/webp") blob = await encode(canvas, "image/png");
    if (!blob || blob.size > MAX_UPLOAD_BYTES) blob = await encode(canvas, "image/jpeg", 0.85);
    if (!blob || blob.size > MAX_UPLOAD_BYTES) throw new ImageError("The image is too big.");
    return { blob, width: w, height: h };
  } finally {
    bitmap.close();
  }
}

const encode = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/** The first image among dropped or pasted files, if any. */
export function firstImage(files: FileList | null | undefined): File | null {
  for (const file of files ?? []) if (file.type.startsWith("image/")) return file;
  return null;
}
