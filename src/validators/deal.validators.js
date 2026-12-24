import { z } from "zod";

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid ID");

const dealStatus = z.enum(["open", "won", "lost"]);

// Keep in sync with services/related.service.js PURCHASE_PRODUCT_TYPES and publicEnquiry SERVICE_ROUTING.
export const PRODUCT_TYPES = [
  "membership",
  "private_office",
  "venue_hire",
  "meeting_room",
  "day_pass",
  "day_pass_package",
  "half_day_pass",
  "hour_pass",
  "virtual_office",
  "studio",
  "event_space",
  "photoshoot",
  "podcast",
  "other",
];
// "transactional" is a pipeline, not a product (25 Dec, item 3): old deals were moved to day_pass.
export const TRANSACTIONAL_PRODUCT_MESSAGE = "Choose the product, e.g. Day pass; the pipeline is Transactional.";
const productTypes = z.string().superRefine((value, ctx) => {
  if (value === "transactional")
    ctx.addIssue({ code: "custom", message: TRANSACTIONAL_PRODUCT_MESSAGE, params: { code: "INVALID_PRODUCT_TYPE" } });
  else if (!PRODUCT_TYPES.includes(value))
    ctx.addIssue({ code: "custom", message: `Unknown product. Use one of: ${PRODUCT_TYPES.join(", ")}.`, params: { code: "INVALID_PRODUCT_TYPE" } });
});

export const createDealSchema = z.object({
  title: z.string().trim().min(2, "Deal title is required").max(200),

  contactId: objectId,

  companyId: objectId.nullable().optional(),

  pipelineId: objectId,

  stageId: objectId,

  value: z.number().min(0).default(0),

  currency: z.string().trim().length(3).toUpperCase().default("HKD"),

  productType: productTypes.default("other"),

  source: z.string().trim().max(100).nullable().optional(),

  expectedCloseDate: z.coerce.date().nullable().optional(),

  status: dealStatus.optional(),

  lostReason: z.string().trim().max(500).nullable().optional(),

  description: z.string().trim().max(5000).nullable().optional(),

  nextActionAt: z.coerce.date().nullable().optional(),

  metadata: z.record(z.string(), z.any()).optional(),
});

export const updateDealSchema = createDealSchema.partial();

export const moveDealSchema = z.object({
  stageId: objectId,
});

export const dealIdParamSchema = z.object({
  dealId: objectId,
});

export const dealListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),

  limit: z.coerce.number().int().min(1).max(100).default(20),

  search: z.string().trim().max(200).optional(),

  pipelineId: objectId.optional(),

  stageId: objectId.optional(),

  status: dealStatus.optional(),

  contactId: objectId.optional(),

  companyId: objectId.optional(),
});
