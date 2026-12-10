import { Router } from "express";
import { requireAuth } from "../middleware/auth.middleware.js";
import { resourceRouter } from "./resource.routes.js";
import { resourceRegistry } from "../utils/resourceRegistry.js";
import { rejectRoomCalendarEventWrite } from "../middleware/roomCalendarGuard.middleware.js";
import { normaliseNewTour } from "../services/tours.service.js";

// Events imported from a shared room calendar are read-only (feedback 17 Nov, #7).
const r = Router();
r.use(requireAuth);
r.patch("/:id", rejectRoomCalendarEventWrite);
r.put("/:id", rejectRoomCalendarEventWrite);
r.delete("/:id", rejectRoomCalendarEventWrite);
// "Log a tour" (8 Dec) sends the old calendar statuses: store tour statuses and source "crm" (9 Dec, D).
r.post("/", (req, _res, next) => {
  normaliseNewTour(req.body);
  next();
});
r.use(resourceRouter(resourceRegistry.calendar.service));
export default r;
