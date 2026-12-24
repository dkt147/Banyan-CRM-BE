import { Router } from "express";
import mongoose from "mongoose";
const r = Router();
r.get("/", (_req, res) =>
  res.json({
    success: true,
    status: "ok",
    database:
      mongoose.connection.readyState === 1 ? "connected" : "disconnected",
    timestamp: new Date().toISOString(),
    // 25 Dec, item 5: shows restarts (uptime resets), memory use, and which commit is live on Render.
    uptimeSeconds: Math.round(process.uptime()),
    memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    commit: process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 7) : null,
  }),
);
export default r;
