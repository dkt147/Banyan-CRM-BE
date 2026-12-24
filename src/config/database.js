import mongoose from "mongoose";
import { env } from "./env.js";

export async function connectDatabase() {
  mongoose.set("strictQuery", true);
  // MONGODB_AUTO_INDEX=false stops the app from building indexes on startup, so schema
  // changes happen only through `npm run migrate` (recommended for production).
  // 25 Dec, item 5: give up on a database call after 10 s instead of the driver's 30 s, so a page shows
  // an error the frontend can retry rather than hanging.
  await mongoose.connect(env.MONGODB_URI, { autoIndex: env.MONGODB_AUTO_INDEX, serverSelectionTimeoutMS: 10_000 });
  console.log("MongoDB connected");
}
