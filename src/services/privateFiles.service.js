/*
 * Private files (9 Dec, E): identity and company documents for Virtual Office applications.
 *
 *  - Stored in MongoDB GridFS, bucket "privateFiles", in the CRM's own database. Never at a public URL.
 *  - Opened only through a signed link (10 minutes) to GET /documents/:id/file, served inline with
 *    no caching. Issuing the link and opening it are both audit-logged.
 *  - The file type is checked from the content (magic bytes), not from the name or the sender's type.
 */
import crypto from "node:crypto";
import { Readable } from "node:stream";
import mongoose from "mongoose";
import { env } from "../config/env.js";

export const BUCKET = "privateFiles";
export const LINK_TTL_MS = 10 * 60 * 1000;

export function bucket() {
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: BUCKET });
}

/** PDF, JPG, PNG or HEIC from the first bytes -> { contentType, ext } | null. */
export function sniffFileType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return { contentType: "application/pdf", ext: "pdf" };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { contentType: "image/jpeg", ext: "jpg" };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { contentType: "image/png", ext: "png" };
  if (buf.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = buf.subarray(8, 12).toString("latin1");
    if (["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].includes(brand)) return { contentType: "image/heic", ext: "heic" };
  }
  return null;
}

/** Saves a buffer; returns the GridFS id. */
export function putPrivateFile(buffer, { filename, contentType, metadata = {} }) {
  return new Promise((resolve, reject) => {
    const upload = bucket().openUploadStream(filename, { metadata: { ...metadata, contentType } });
    upload.once("error", reject);
    upload.once("finish", () => resolve(upload.id));
    Readable.from([buffer]).pipe(upload);
  });
}

export const openPrivateFile = (id) => bucket().openDownloadStream(new mongoose.Types.ObjectId(String(id)));

export async function deletePrivateFile(id) {
  try {
    await bucket().delete(new mongoose.Types.ObjectId(String(id)));
    return true;
  } catch (error) {
    if (/FileNotFound|not found/i.test(error.message)) return false;
    throw error;
  }
}

/* ---------- signed links ---------- */
function signingKey() {
  const secret = env.JWT_ACCESS_SECRET || "";
  if (!secret) throw new Error("JWT_ACCESS_SECRET is not set.");
  return crypto.createHmac("sha256", secret).update("banyan-private-files-v1").digest();
}
const signature = (docId, exp, uid) => crypto.createHmac("sha256", signingKey()).update(`${docId}.${exp}.${uid}`).digest("base64url");

/** { exp, uid, sig } query for a document link valid for 10 minutes. */
export function signFileLink(docId, userId, now = Date.now()) {
  const exp = now + LINK_TTL_MS;
  const uid = String(userId || "");
  return { exp, uid, sig: signature(String(docId), exp, uid) };
}

/** true when the link is genuine and not expired. */
export function verifyFileLink(docId, { exp, uid, sig } = {}, now = Date.now()) {
  const e = Number(exp);
  if (!Number.isFinite(e) || e < now || e > now + LINK_TTL_MS + 60000) return false;
  const given = Buffer.from(String(sig || ""));
  const expected = Buffer.from(signature(String(docId), e, String(uid || "")));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
