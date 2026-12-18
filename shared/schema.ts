import { sql } from "drizzle-orm";
import { pgTable, text, varchar, boolean, timestamp, date, numeric, integer, jsonb, uniqueIndex, check } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export function isValidDateOfBirth(value: unknown, now = new Date()): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return false;
  return value <= now.toISOString().slice(0, 10);
}

const dateOfBirthSchema = z.string().refine(
  (value) => isValidDateOfBirth(value),
  "Must be a valid YYYY-MM-DD date that is not in the future",
);

export const adminAuditLog = pgTable("admin_audit_log", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  action: text("action").notNull(),
  befiterId: text("befiter_id").notNull(),
  adminUsername: text("admin_username").notNull(),
  fieldChanged: text("field_changed"),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  occurredAt: timestamp("occurred_at").defaultNow(),
});

export const befiterIds = pgTable("befiter_ids", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  fullName: text("full_name").notNull(),
  currentPhone: text("current_phone"),
  previousPhones: text("previous_phones").array().default(sql`'{}'`),
  email: text("email").unique(),
  dateOfBirth: date("date_of_birth"),
  gender: text("gender"),
  profilePhoto: text("profile_photo"),
  country: text("country"),
  state: text("state"),
  city: text("city"),
  pincode: text("pincode"),
  locality: text("locality"),
  occupation: text("occupation"),
  maritalStatus: text("marital_status"),
  emergencyContactName: text("emergency_contact_name"),
  emergencyContactPhone: text("emergency_contact_phone"),
  languagePreference: text("language_preference").default("en"),
  height: numeric("height"),
  weight: numeric("weight"),
  bloodGroup: text("blood_group"),
  fitnessGoals: text("fitness_goals").array(),
  medicalHistory: text("medical_history"),
  injuries: text("injuries"),
  healthConditions: text("health_conditions"),
  anniversary: date("anniversary"),
  emergencyContactRelationship: text("emergency_contact_relationship"),
  landmark: text("landmark"),
  identityTag: text("identity_tag").default("member"),
  rejectedEmailAtIntake: text("rejected_email_at_intake"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const publicBefiterIds = pgTable("public_befiter_ids", {
  publicBefiterId: varchar("public_befiter_id", { length: 12 }).primaryKey(),
  befiterId: varchar("befiter_id", { length: 50 }).notNull()
    .references(() => befiterIds.id),
  assignedAt: timestamp("assigned_at").notNull().defaultNow(),
}, (table) => ({
  identityUnique: uniqueIndex("public_befiter_ids_identity_uq").on(table.befiterId),
  formatCheck: check(
    "public_befiter_ids_format_ck",
    sql`${table.publicBefiterId} ~ '^BF-M-[A-Z0-9]{7}$'`,
  ),
}));

export const identityCreationAuthorizations = pgTable("identity_creation_authorizations", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  befiterId: varchar("befiter_id", { length: 50 }).notNull().references(() => befiterIds.id),
  appName: text("app_name").notNull(),
  appUserId: text("app_user_id").notNull(),
  flow: text("flow").notNull(),
  authorizationReference: text("authorization_reference").notNull(),
  requestFingerprint: text("request_fingerprint").notNull(),
  verificationReference: text("verification_reference"),
  contactType: text("contact_type"),
  contactValue: text("contact_value"),
  verificationMethod: text("verification_method"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  authorizationUnique: uniqueIndex("identity_creation_auth_app_reference_uq")
    .on(table.appName, table.authorizationReference),
  verificationUnique: uniqueIndex("identity_creation_auth_verification_ref_uq")
    .on(table.appName, table.verificationReference),
}));

export const identityLinkHandoffs = pgTable("identity_link_handoffs", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  befiterId: varchar("befiter_id", { length: 50 }).notNull().references(() => befiterIds.id),
  sourceApp: text("source_app").notNull(),
  sourceAppUserId: text("source_app_user_id").notNull(),
  targetApp: text("target_app").notNull(),
  targetAppUserId: text("target_app_user_id").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  consumedAt: timestamp("consumed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const appLinks = pgTable("app_links", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  befiterId: varchar("befiter_id", { length: 50 }).notNull().references(() => befiterIds.id),
  appName: text("app_name").notNull(),
  appUserId: text("app_user_id").notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().default(sql`'{}'::jsonb`),
  linkedAt: timestamp("linked_at").defaultNow(),
}, (table) => ({
  identityAppUnique: uniqueIndex("app_links_identity_app_uq").on(table.befiterId, table.appName),
  appUserUnique: uniqueIndex("app_links_app_user_uq").on(table.appName, table.appUserId),
}));

export const apiKeys = pgTable("api_keys", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  appName: text("app_name").notNull(),
  keyHash: text("key_hash").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => ({
  keyPrefixUnique: uniqueIndex("api_keys_key_prefix_uq").on(table.keyPrefix),
}));

export const identityUpdates = pgTable("identity_updates", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  befiterId: varchar("befiter_id", { length: 50 }).notNull().references(() => befiterIds.id),
  appName: text("app_name").notNull(),
  fieldChanged: text("field_changed").notNull(),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  changedAt: timestamp("changed_at").defaultNow(),
});

export const stats = pgTable("stats", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  key: text("key").notNull().unique(),
  value: integer("value").default(0).notNull(),
});

export const insertBefiterIdSchema = createInsertSchema(befiterIds).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  identityTag: true,
  previousPhones: true,
}).extend({
  fullName: z.string().min(1, "Full name is required").max(200),
  currentPhone: z.string().min(1, "Phone is required").max(30).nullable().optional(),
  email: z.string().min(1, "Email is required").max(254).nullable().optional(),
  profilePhoto: z.string().max(2048).optional(),
  country: z.string().max(100).optional(),
  state: z.string().max(100).optional(),
  city: z.string().max(100).optional(),
  pincode: z.string().max(20).optional(),
  locality: z.string().max(200).optional(),
  occupation: z.string().max(100).optional(),
  maritalStatus: z.string().max(50).optional(),
  emergencyContactName: z.string().max(200).optional(),
  emergencyContactPhone: z.string().max(30).optional(),
  emergencyContactRelationship: z.string().max(100).optional(),
  landmark: z.string().max(200).optional(),
  bloodGroup: z.string().max(10).optional(),
  medicalHistory: z.string().max(5000).optional(),
  injuries: z.string().max(5000).optional(),
  healthConditions: z.string().max(5000).optional(),
  gender: z.string().max(50).optional(),
  dateOfBirth: dateOfBirthSchema.optional(),
});

export const VALID_FITNESS_GOALS = [
  "Weight Loss",
  "Muscle Gain",
  "Flexibility",
  "Endurance",
  "General Fitness",
  "Rehabilitation",
  "Sports Performance",
  "Stress Relief",
] as const;

export const updateBefiterIdSchema = createInsertSchema(befiterIds).omit({
  id: true,
  currentPhone: true,
  previousPhones: true,
  email: true,
  createdAt: true,
  updatedAt: true,
  identityTag: true,
}).partial().extend({
  fullName: z.string().min(1).max(200).optional(),
  profilePhoto: z.string().max(2048).optional(),
  country: z.string().max(100).optional(),
  state: z.string().max(100).optional(),
  city: z.string().max(100).optional(),
  pincode: z.string().max(20).optional(),
  locality: z.string().max(200).optional(),
  occupation: z.string().max(100).optional(),
  maritalStatus: z.string().max(50).optional(),
  emergencyContactName: z.string().max(200).optional(),
  emergencyContactPhone: z.string().max(30).optional(),
  emergencyContactRelationship: z.string().max(100).optional(),
  landmark: z.string().max(200).optional(),
  languagePreference: z.string().min(2).max(10).optional(),
  bloodGroup: z.string().max(10).optional(),
  medicalHistory: z.string().max(5000).optional(),
  injuries: z.string().max(5000).optional(),
  healthConditions: z.string().max(5000).optional(),
  gender: z.string().max(50).optional(),
  dateOfBirth: dateOfBirthSchema.optional(),
  anniversary: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD format").optional(),
  fitnessGoals: z.array(z.string().max(100)).optional(),
  metadata: z.record(z.unknown()).optional(),
});

export const patchBefiterIdSchema = z.object({
  fullName: z.string().min(1).max(200).optional(),
  phone: z.string().min(1).max(30).optional(),
  email: z.string().min(1).max(254).optional(),
  dateOfBirth: dateOfBirthSchema.optional(),
  gender: z.string().max(50).optional(),
  profilePhoto: z.string().max(2048).optional(),
  country: z.string().max(100).optional(),
  state: z.string().max(100).optional(),
  city: z.string().max(100).optional(),
  pincode: z.string().max(20).optional(),
  locality: z.string().max(200).optional(),
  occupation: z.string().max(100).optional(),
  maritalStatus: z.string().max(50).optional(),
  emergencyContactName: z.string().max(200).optional(),
  emergencyContactPhone: z.string().max(30).optional(),
  emergencyContactRelationship: z.string().max(100).optional(),
  landmark: z.string().max(200).optional(),
  languagePreference: z.string().min(2).max(10).optional(),
  height: z.union([z.string().max(10), z.number()]).transform(v => String(v)).optional(),
  weight: z.union([z.string().max(10), z.number()]).transform(v => String(v)).optional(),
  bloodGroup: z.string().max(10).optional(),
  fitnessGoals: z.array(z.string().max(100)).optional(),
  medicalHistory: z.string().max(5000).optional(),
  injuries: z.string().max(5000).optional(),
  healthConditions: z.string().max(5000).optional(),
  anniversary: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD format").optional(),
  metadata: z.record(z.unknown()).optional(),
});

export const upsertBefiterIdSchema = patchBefiterIdSchema.extend({
  appUserId: z.string().min(1),
  email: z.string().min(1).max(254).optional(),
});
export type UpsertBefiterId = z.infer<typeof upsertBefiterIdSchema>;

export const insertAppLinkSchema = createInsertSchema(appLinks).omit({
  id: true,
  linkedAt: true,
});

export const insertApiKeySchema = createInsertSchema(apiKeys).omit({
  id: true,
  createdAt: true,
});

export const insertIdentityUpdateSchema = createInsertSchema(identityUpdates).omit({
  id: true,
  changedAt: true,
});

export type BefiterId = typeof befiterIds.$inferSelect;
export type InsertBefiterId = z.infer<typeof insertBefiterIdSchema>;
export type UpdateBefiterId = z.infer<typeof updateBefiterIdSchema>;
export type PatchBefiterId = z.infer<typeof patchBefiterIdSchema>;
export type AppLink = typeof appLinks.$inferSelect;
export type InsertAppLink = z.infer<typeof insertAppLinkSchema>;
export type ApiKey = typeof apiKeys.$inferSelect;
export type InsertApiKey = z.infer<typeof insertApiKeySchema>;
export type IdentityUpdate = typeof identityUpdates.$inferSelect;
export type InsertIdentityUpdate = z.infer<typeof insertIdentityUpdateSchema>;
export type Stat = typeof stats.$inferSelect;

export type BefiterIdWithLinks = BefiterId & { appLinks: AppLink[] };

export const leads = pgTable("leads", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  storeLeadId: text("store_lead_id").notNull().unique(),
  fullName: text("full_name").notNull(),
  phone: text("phone").notNull(),
  email: text("email"),
  brandName: text("brand_name").notNull(),
  branchName: text("branch_name").notNull(),
  leadSource: text("lead_source"),
  leadStatus: text("lead_status").notNull(),
  interestedService: text("interested_service"),
  interestedPackage: text("interested_package"),
  packagePrice: numeric("package_price"),
  offeredPrice: numeric("offered_price"),
  visitDate: text("visit_date"),
  followUpDate: text("follow_up_date"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

const numericField = z.union([z.string().max(20), z.number()]).transform(v => String(v)).optional();

export const insertLeadSchema = createInsertSchema(leads).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  fullName: z.string().min(1, "Full name is required").max(200),
  phone: z.string().min(1, "Phone is required").max(30),
  email: z.string().email().max(254).optional(),
  brandName: z.string().min(1, "Brand name is required").max(200),
  branchName: z.string().min(1, "Branch name is required").max(200),
  leadStatus: z.string().min(1, "Lead status is required").max(100),
  storeLeadId: z.string().min(1, "Store lead ID is required").max(100),
  leadSource: z.string().max(100).optional(),
  interestedService: z.string().max(200).optional(),
  interestedPackage: z.string().max(200).optional(),
  visitDate: z.string().max(20).optional(),
  followUpDate: z.string().max(20).optional(),
  packagePrice: numericField,
  offeredPrice: numericField,
});

export const patchLeadSchema = createInsertSchema(leads).omit({
  id: true,
  storeLeadId: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  fullName: z.string().min(1).max(200).optional(),
  phone: z.string().min(1).max(30).optional(),
  email: z.string().email().max(254).optional(),
  brandName: z.string().min(1).max(200).optional(),
  branchName: z.string().min(1).max(200).optional(),
  leadStatus: z.string().min(1).max(100).optional(),
  leadSource: z.string().max(100).optional(),
  interestedService: z.string().max(200).optional(),
  interestedPackage: z.string().max(200).optional(),
  visitDate: z.string().max(20).optional(),
  followUpDate: z.string().max(20).optional(),
  packagePrice: numericField,
  offeredPrice: numericField,
}).partial();

export type Lead = typeof leads.$inferSelect;
export type InsertLead = z.infer<typeof insertLeadSchema>;
export type PatchLead = z.infer<typeof patchLeadSchema>;

export const webhookEvents = pgTable("webhook_events", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  eventId: varchar("event_id", { length: 50 }).notNull().unique(),
  eventType: text("event_type").notNull(),
  destination: text("destination").notNull(),
  payload: text("payload").notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  nextAttemptAt: timestamp("next_attempt_at").notNull().defaultNow(),
  deliveredAt: timestamp("delivered_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const contactVerifications = pgTable("contact_verifications", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  befiterId: varchar("befiter_id", { length: 50 }).notNull()
    .references(() => befiterIds.id, { onDelete: "cascade" }),
  contactType: text("contact_type").notNull(),
  contactValue: text("contact_value").notNull(),
  verifiedByApp: text("verified_by_app").notNull(),
  verificationContext: jsonb("verification_context")
    .$type<{
      method: "email_otp" | "phone_otp" | "whatsapp_otp";
      reference?: string;
      purpose?: "app_user_reassociation" | "identity_creation" | "identity_contact_change";
      subjectAppUserId?: string;
    }>()
    .notNull()
    .default(sql`'{}'::jsonb`),
  verifiedAt: timestamp("verified_at").notNull().defaultNow(),
  invalidatedAt: timestamp("invalidated_at"),
}, (table) => ({
  identityTypeAppValueUnique: uniqueIndex("contact_verifications_identity_type_app_value_uq")
    .on(table.befiterId, table.contactType, table.verifiedByApp, table.contactValue),
}));

export type AdminAuditLog = typeof adminAuditLog.$inferSelect;

export type WebhookEvent = typeof webhookEvents.$inferSelect;
export type ContactVerification = typeof contactVerifications.$inferSelect;
export type ContactVerificationType = "email" | "phone";

export const contactVerificationChallenges = pgTable("contact_verification_challenges", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  befiterId: varchar("befiter_id", { length: 50 }).notNull()
    .references(() => befiterIds.id, { onDelete: "cascade" }),
  contactType: text("contact_type").notNull(),
  contactValue: text("contact_value").notNull(),
  verifiedByApp: text("verified_by_app").notNull(),
  purpose: text("purpose").notNull(),
  subjectAppUserId: text("subject_app_user_id").notNull(),
  reference: text("reference").notNull(),
  verifiedAt: timestamp("verified_at").notNull().defaultNow(),
  consumedAt: timestamp("consumed_at"),
  invalidatedAt: timestamp("invalidated_at"),
}, (table) => ({
  referenceUnique: uniqueIndex("contact_verification_challenges_reference_uq").on(table.reference),
}));

export type ContactVerificationChallenge = typeof contactVerificationChallenges.$inferSelect;
export type ContactVerificationPurpose = "app_user_reassociation";

export const appLinkReassociations = pgTable("app_link_reassociations", {
  id: varchar("id", { length: 50 }).primaryKey().default(sql`gen_random_uuid()`),
  befiterId: varchar("befiter_id", { length: 50 }).notNull(),
  appName: text("app_name").notNull(),
  previousAppUserId: text("previous_app_user_id").notNull(),
  newAppUserId: text("new_app_user_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  attestationReference: text("attestation_reference").notNull(),
  verifiedAt: timestamp("verified_at").notNull(),
  changedAt: timestamp("changed_at").notNull().defaultNow(),
}, (table) => ({
  appIdempotencyUnique: uniqueIndex("app_link_reassociations_app_idempotency_uq")
    .on(table.appName, table.idempotencyKey),
  attestationReferenceUnique: uniqueIndex("app_link_reassociations_attestation_ref_uq")
    .on(table.attestationReference),
}));

export type AppLinkReassociation = typeof appLinkReassociations.$inferSelect;
export type WebhookStatus = "pending" | "success" | "failed" | "dead";
export type WebhookDestination = "com" | "store";
export type WebhookEventType =
  | "identity.created"
  | "identity.updated"
  | "identity.app_linked";

export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  username: text("username").notNull().unique(),
  password: text("password").notNull(),
});

export const insertUserSchema = createInsertSchema(users).pick({
  username: true,
  password: true,
});

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;
