import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

export function signAccessToken(user) {
  return jwt.sign(
    {
      sub: String(user._id),
      type: "access",
      workspaceId: String(user.workspaceId),
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.ACCESS_TOKEN_EXPIRES_IN },
  );
}
export function signRefreshToken(user, tokenId) {
  return jwt.sign(
    {
      sub: String(user._id),
      jti: tokenId,
      type: "refresh",
      workspaceId: String(user.workspaceId),
    },
    env.JWT_REFRESH_SECRET,
    { expiresIn: env.REFRESH_TOKEN_EXPIRES_IN },
  );
}
export function verifyAccessToken(token) {
  return jwt.verify(token, env.JWT_ACCESS_SECRET);
}
/**
 * The user id of an access token we signed, even if it has expired (25 Dec, item 5). Only for keying
 * the rate limit: requests are still authenticated by verifyAccessToken. null for anything else.
 */
export function accessTokenSubject(token) {
  try {
    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET, { ignoreExpiration: true });
    return payload?.type === "access" && payload.sub ? String(payload.sub) : null;
  } catch {
    return null;
  }
}
export function verifyRefreshToken(token) {
  return jwt.verify(token, env.JWT_REFRESH_SECRET);
}
export function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
export function newTokenId() {
  return crypto.randomUUID();
}
