/**
 * Photo uploads. The browser resizes and re-encodes to JPEG before sending (which
 * also strips camera data, GPS included). The server does not trust that: it
 * checks the bytes really are an image, caps the size, and names the file itself.
 */
import { randomBytes } from "node:crypto";
import type { CheckedUpload } from "./core";

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_UPLOADS_PER_SAVE = 6;
const MAX_BLUR_CHARS = 4000;

export type RawUpload = { key: string; data: string; blur?: string | null };

/** JPEG, PNG or WebP by magic bytes. Returns the file extension, or null. */
export function sniff(buf: Buffer): "jpg" | "png" | "webp" | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length > 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  return null;
}

export class UploadError extends Error {}

export function checkUploads(
  raw: unknown,
  cfg: { upload_dir: string; upload_url_prefix: string },
  name: () => string = () => randomBytes(8).toString("hex"),
): { checked: Map<string, CheckedUpload>; files: { path: string; content: Buffer }[] } {
  const checked = new Map<string, CheckedUpload>();
  const files: { path: string; content: Buffer }[] = [];
  if (raw == null) return { checked, files };
  if (!Array.isArray(raw)) throw new UploadError("Uploads were not readable.");
  if (raw.length > MAX_UPLOADS_PER_SAVE) throw new UploadError(`At most ${MAX_UPLOADS_PER_SAVE} photos per save.`);

  for (const u of raw as RawUpload[]) {
    if (!u || typeof u.key !== "string" || !/^[\w-]{1,40}$/.test(u.key) || typeof u.data !== "string") {
      throw new UploadError("A photo upload was not readable.");
    }
    if (checked.has(u.key)) throw new UploadError("The same photo was sent twice.");
    const buf = Buffer.from(u.data, "base64");
    if (buf.length === 0) throw new UploadError("A photo upload was empty.");
    if (buf.length > MAX_UPLOAD_BYTES) throw new UploadError("A photo is over 4 MB. Try a smaller one.");
    const ext = sniff(buf);
    if (!ext) throw new UploadError("That file is not a JPEG, PNG or WebP photo.");

    let blur: string | null = null;
    if (typeof u.blur === "string" && u.blur.length <= MAX_BLUR_CHARS && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(u.blur)) {
      blur = u.blur;
    }
    const file = `${name()}.${ext}`;
    const repoPath = `${cfg.upload_dir.replace(/\/$/, "")}/${file}`;
    checked.set(u.key, { key: u.key, repoPath, url: `${cfg.upload_url_prefix.replace(/\/$/, "")}/${file}`, blur });
    files.push({ path: repoPath, content: buf });
  }
  return { checked, files };
}
