import mongoose from "mongoose";
const schema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    title: { type: String, required: true },
    type: { type: String, default: "meeting" },
    startAt: { type: Date, required: true, index: true },
    endAt: { type: Date, required: true },
    timezone: String,
    location: String,
    contactId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Contact",
      index: true,
    },
    companyId: { type: mongoose.Schema.Types.ObjectId, ref: "Company" },
    dealId: { type: mongoose.Schema.Types.ObjectId, ref: "Deal" },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    bookingId: { type: mongoose.Schema.Types.ObjectId, ref: "Booking" },
    externalProvider: String,
    externalEventId: String,
    status: {
      type: String,
      // Tours (9 Dec, D) use requested | confirmed | done | no_show | cancelled.
      enum: ["scheduled", "cancelled", "completed", "requested", "confirmed", "done", "no_show"],
      default: "scheduled",
    },
    notes: String,
    // Tours (9 Dec, D1).
    interest: { type: String, enum: ["hot_desk", "dedicated_desk", "private_office", "virtual_office", "meeting_room", "events", "other", null], default: undefined },
    teamSize: { type: Number, min: 1, max: 10000, default: undefined },
    source: { type: String, enum: ["website", "crm", null], default: undefined },
    requestedNote: { type: String, maxlength: 200, default: undefined },
    outcome: { type: String, maxlength: 2000, default: undefined },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true },
);
schema.index({ workspaceId: 1, startAt: 1 });
schema.index({ workspaceId: 1, type: 1, status: 1, startAt: 1 }); // tours (9 Dec, D)
export const CalendarEvent = mongoose.model("CalendarEvent", schema);
