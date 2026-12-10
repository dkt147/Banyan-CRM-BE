/*
 * WordPress -> CRM intake (9 Dec): Book a tour (D3), Virtual Office sign-up (E3), referral check (F).
 * Same auth as the booking webhook: X-Banyan-Token = BANYAN_CRM_TOKEN, and X-Banyan-Signature = hex
 * HMAC-SHA256 keyed with the token, of:
 *   - POST /webhooks/banyan-tours: the raw JSON body;
 *   - POST /webhooks/banyan-applications: the raw multipart body, exactly as sent;
 *   - GET  /webhooks/banyan-referral-check?code=&email=: the query string after "?", exactly as sent.
 */
import Busboy from "busboy";
import { env } from "../config/env.js";
import { WebhookEvent } from "../models/WebhookEvent.js";
import { createApplicationFromWebsite, MAX_FILE_BYTES, MAX_TOTAL_BYTES } from "../services/applications.service.js";
import { getIntakeContext } from "../services/publicEnquiry.service.js";
import { checkReferral } from "../services/referral.service.js";
import { createTourRequest } from "../services/tours.service.js";
import { verifyWpSignature } from "../services/wpRoomBooking.service.js";
import { AppError } from "../utils/AppError.js";

const MAX_BODY_BYTES = MAX_TOTAL_BYTES + 2 * 1024 * 1024; // files + form fields and multipart overhead

function assertSigned(raw, req) {
  if (!env.BANYAN_CRM_TOKEN) throw new AppError("BANYAN_CRM_TOKEN is not configured.", 503, "INTAKE_NOT_CONFIGURED");
  if (!verifyWpSignature(raw, req.get("x-banyan-signature"), req.get("x-banyan-token")))
    throw new AppError("Invalid token or signature.", 401, "INVALID_SIGNATURE");
}

async function logEvent(eventType, status, error = null) {
  try {
    const { workspace } = await getIntakeContext();
    // No form contents are stored: they hold personal data.
    await WebhookEvent.create({ workspaceId: workspace._id, provider: "banyan_wordpress", eventType, payload: {}, status, error: error ? String(error).slice(0, 300) : undefined, processedAt: new Date() });
  } catch {
    /* logging never blocks intake */
  }
}

/** POST /webhooks/banyan-tours (JSON). */
export async function receiveTourRequest(req, res) {
  assertSigned(req.rawBody, req);
  let body;
  try {
    body = JSON.parse(req.rawBody.toString("utf8"));
  } catch {
    throw new AppError("Body is not valid JSON.", 400, "INVALID_JSON");
  }
  try {
    const data = await createTourRequest(body || {});
    await logEvent("tour.requested", "processed");
    res.status(data.created ? 201 : 200).json({ success: true, data });
  } catch (error) {
    await logEvent("tour.requested", "failed", error.code || error.message);
    throw error;
  }
}

/** Reads the whole request (up to max bytes) into a Buffer. */
function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.get("content-length"));
    if (Number.isFinite(declared) && declared > max) return reject(new AppError("The upload is larger than 30 MB in total.", 413, "PAYLOAD_TOO_LARGE"));
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > max) {
        reject(new AppError("The upload is larger than 30 MB in total.", 413, "PAYLOAD_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.once("end", () => resolve(Buffer.concat(chunks)));
    req.once("error", reject);
  });
}

/** multipart Buffer -> { fields: { name: value | [values] }, files: [{ field, filename, buffer, truncated }] } */
export function parseMultipart(raw, headers) {
  return new Promise((resolve, reject) => {
    let bb;
    try {
      bb = Busboy({ headers, limits: { fileSize: MAX_FILE_BYTES + 1, files: 12, fields: 60, fieldSize: 16 * 1024, parts: 80 } });
    } catch {
      return reject(new AppError("Send the application as multipart/form-data.", 400, "INVALID_MULTIPART"));
    }
    const fields = {};
    const files = [];
    const add = (name, value) => {
      if (name in fields) fields[name] = [].concat(fields[name], value);
      else fields[name] = value;
    };
    bb.on("field", (name, value) => add(name, value));
    bb.on("file", (name, stream, info) => {
      const chunks = [];
      let truncated = false;
      stream.on("data", (c) => chunks.push(c));
      stream.on("limit", () => {
        truncated = true;
      });
      stream.on("end", () => files.push({ field: name, filename: info.filename, buffer: Buffer.concat(chunks), truncated }));
    });
    bb.on("filesLimit", () => reject(new AppError("Too many files.", 422, "VALIDATION_ERROR", { fields: { files: "Too many files." } })));
    bb.once("error", () => reject(new AppError("The upload could not be read.", 400, "INVALID_MULTIPART")));
    bb.once("close", () => resolve({ fields, files }));
    bb.end(raw);
  });
}

/** POST /webhooks/banyan-applications (multipart/form-data). */
export async function receiveVoApplication(req, res) {
  if (!/^multipart\/form-data/i.test(req.get("content-type") || ""))
    throw new AppError("Send the application as multipart/form-data.", 400, "INVALID_MULTIPART");
  const raw = await readRaw(req, MAX_BODY_BYTES);
  assertSigned(raw, req);
  const { fields, files } = await parseMultipart(raw, req.headers);
  try {
    const data = await createApplicationFromWebsite(fields, files);
    await logEvent("vo_application.submitted", "processed");
    res.status(201).json({ success: true, data });
  } catch (error) {
    await logEvent("vo_application.submitted", "failed", error.code || error.message);
    throw error;
  }
}

/** GET /webhooks/banyan-referral-check?code=&email= -> { valid, discountPercent } */
export async function receiveReferralCheck(req, res) {
  const query = String(req.originalUrl.split("?")[1] || "");
  assertSigned(Buffer.from(query, "utf8"), req);
  const { workspace } = await getIntakeContext();
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: await checkReferral(workspace._id, { code: req.query.code, email: req.query.email }) });
}
