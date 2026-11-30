/**
 * Photo uploads. The browser shrinks and re-encodes to JPEG before sending, so the
 * request stays small on a phone connection. The server trusts none of it: it
 * checks the bytes really are an image, caps the size, then makes the site's own
 * files with sharp (the image library Next.js already installs): the format and
 * sizes the site's config asks for, rotated upright, camera data (GPS) removed.
 */
import type { PortalConfig, ProcessedUpload } from "./core";

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_UPLOADS_PER_SAVE = 6;
const MAX_BLUR_CHARS = 4000;
const MAX_PIXELS = 60_000_000; // refuses decompression bombs before resizing

export type RawUpload = { key: string; data: string; blur?: string | null };

/** JPEG, PNG or WebP by magic bytes. */
export function sniff(buf: Buffer): "jpg" | "png" | "webp" | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length > 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  return null;
}

export class UploadError extends Error {}

/** The resize step, injectable so tests do not need native image code. */
export type Resizer = (input: Buffer, max: number, format: "jpeg" | "webp") => Promise<{ content: Buffer; width: number; height: number }>;

export const sharpResizer: Resizer = async (input, max, format) => {
  let sharp: any;
  try {
    sharp = (await import("sharp")).default;
  } catch {
    throw new UploadError("Photo processing is not available on this server. Your web team needs to check the install.");
  }
  const img = sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error" }).rotate();
  const out = await img
    .resize({ width: max, height: max, fit: "inside", withoutEnlargement: true })
    [format === "webp" ? "webp" : "jpeg"]({ quality: 82 })
    .toBuffer({ resolveWithObject: true });
  return { content: out.data, width: out.info.width, height: out.info.height };
};

export async function checkUploads(raw: unknown, cfg: PortalConfig, resize: Resizer = sharpResizer): Promise<Map<string, ProcessedUpload>> {
  const out = new Map<string, ProcessedUpload>();
  if (raw == null) return out;
  if (!Array.isArray(raw)) throw new UploadError("Uploads were not readable.");
  if (raw.length > MAX_UPLOADS_PER_SAVE) throw new UploadError(`At most ${MAX_UPLOADS_PER_SAVE} photos per save.`);
  const ext = cfg.upload.format === "webp" ? "webp" : "jpg";

  for (const u of raw as RawUpload[]) {
    if (!u || typeof u.key !== "string" || !/^[\w-]{1,40}$/.test(u.key) || typeof u.data !== "string") {
      throw new UploadError("A photo upload was not readable.");
    }
    if (out.has(u.key)) throw new UploadError("The same photo was sent twice.");
    const buf = Buffer.from(u.data, "base64");
    if (buf.length === 0) throw new UploadError("A photo upload was empty.");
    if (buf.length > MAX_UPLOAD_BYTES) throw new UploadError("A photo is over 4 MB. Try a smaller one.");
    if (!sniff(buf)) throw new UploadError("That file is not a JPEG, PNG or WebP photo.");

    let blur: string | null = null;
    if (typeof u.blur === "string" && u.blur.length <= MAX_BLUR_CHARS && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(u.blur)) {
      blur = u.blur;
    }

    const variants: ProcessedUpload["variants"] = [];
    let width: number | null = null;
    let height: number | null = null;
    for (const v of cfg.upload.variants) {
      let r;
      try {
        r = await resize(buf, v.max, cfg.upload.format);
      } catch (e) {
        if (e instanceof UploadError) throw e;
        throw new UploadError("That photo could not be read. Try another, or save it as a JPEG first.");
      }
      variants.push({ suffix: v.suffix, ext, content: r.content });
      if (width === null || r.width > width) {
        width = r.width;
        height = r.height;
      }
    }
    out.set(u.key, { key: u.key, variants, width, height, blur });
  }
  return out;
}
