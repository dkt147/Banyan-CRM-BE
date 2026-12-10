/*
 * Xero sales account types (9 Dec, A). The codes themselves are saved per workspace
 * (Workspace.settings.xero.accountCodes), never hard-coded.
 */
export const REVENUE_TYPES = {
  meeting_room: "Meeting rooms",
  venue_hire: "Venue hire",
  individual_membership: "Individual memberships",
  private_office: "Private offices",
  day_pass: "Day passes",
  additional_services: "Additional services",
  events: "Events",
  other: "Other sales",
};
export const REVENUE_TYPE_KEYS = Object.keys(REVENUE_TYPES);
