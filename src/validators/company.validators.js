import { z } from "zod";

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid ID");

const addressSchema = z
  .object({
    street: z.string().trim().max(200).nullable().optional(),
    city: z.string().trim().max(100).nullable().optional(),
    country: z.string().trim().max(100).nullable().optional(),
    postalCode: z.string().trim().max(30).nullable().optional(),
  })
  .optional();

export const createCompanySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Company name must be at least 2 characters")
    .max(200),

  legalName: z.string().trim().max(200).nullable().optional(),

  industry: z.string().trim().max(120).nullable().optional(),

  website: z.string().trim().url("Invalid website URL").nullable().optional(),

  email: z.string().trim().email("Invalid email address").nullable().optional(),

  phone: z.string().trim().max(50).nullable().optional(),

  address: addressSchema,

  tags: z.array(z.string().trim().min(1).max(50)).max(50).optional(),

  notes: z.string().trim().max(5000).nullable().optional(),

  isArchived: z.boolean().optional(),
});

export const updateCompanySchema = createCompanySchema
  .extend({
    // Monthly meeting room credits in hours (1 credit = 1 hour); 0 = none. Half-hour steps, since
    // membership meeting-room hours (round 30 Nov) can be halves and several memberships add up.
    meetingRoomCreditHours: z
      .number()
      .min(0)
      .max(5000)
      .refine((h) => Number.isInteger(h * 2), "Credits are in half-hour steps."),
  })
  .partial();

export const companyIdParamSchema = z.object({
  companyId: objectId,
});

export const companyListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),

  limit: z.coerce.number().int().min(1).max(100).default(20),

  search: z.string().trim().max(200).optional(),

  sort: z.enum(["createdAt", "name"]).optional(),

  order: z.enum(["asc", "desc"]).optional(),

  isArchived: z
    // "all" returns active and archived records.
    .enum(["true", "false", "all"])
    .transform((value) => (value === "all" ? null : value === "true"))
    .default("false"),
});
