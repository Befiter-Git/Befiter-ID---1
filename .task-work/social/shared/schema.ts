import {
  pgTable,
  foreignKey,
  text,
  serial,
  integer,
  boolean,
  timestamp,
  decimal,
  doublePrecision,
  index,
  uniqueIndex,
  jsonb,
  numeric,
  uuid,
  date,
  check,
  unique,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  // Email remains unique when present. Phone-first accounts may legitimately
  // have no email because BeFiter ID can contain a phone-only identity.
  email: text("email").unique(),
  phone: text("phone"),
  username: text("username"),
  password: text("password").notNull(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  userType: text("user_type").notNull().default("active-user"),
  isActive: boolean("is_active").notNull().default(true),
  hasPassword: boolean("has_password").notNull().default(false),
  befiterId: text("befiter_id"),
  befiterTag: text("befiter_tag"),
  // Last successfully verified sign-in channel, used for destructive re-auth.
  deletionVerificationMethod: text("deletion_verification_method"),
  termsAgreedVersion: text("terms_agreed_version"),
  storeAutoLinkCheckedAt: timestamp("store_auto_link_checked_at"),
  externalCrmUserId: text("external_crm_user_id").unique(),
  source: text("source").notNull().default("social"), // social | crm-staff | system
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (t) => ({
  byBefiterIdentity: uniqueIndex("users_befiter_id_unique")
    .on(t.befiterId).where(sql`${t.befiterId} IS NOT NULL`),
}));

export const insertUserSchema = createInsertSchema(users)
  .pick({
    email: true,
    phone: true,
    username: true,
    password: true,
    firstName: true,
    lastName: true,
    userType: true,
    hasPassword: true,
    befiterId: true,
    befiterTag: true,
    deletionVerificationMethod: true,
  })
  .partial({
    hasPassword: true,
    befiterId: true,
    befiterTag: true,
    deletionVerificationMethod: true,
  });

export const loginOtps = pgTable("login_otps", {
  id: serial("id").primaryKey(),
  email: text("email").notNull(),
  code: text("code").notNull(),
  otpToken: text("otp_token"),
  used: boolean("used").notNull().default(false),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export type LoginOtp = typeof loginOtps.$inferSelect;
export type InsertLoginOtp = typeof loginOtps.$inferInsert;

export type User = typeof users.$inferSelect;
export type InsertUser = z.infer<typeof insertUserSchema>;

export const newsletterSubscribers = pgTable("newsletter_subscribers", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  subscribedAt: timestamp("subscribed_at").defaultNow().notNull(),
  isActive: boolean("is_active").default(true).notNull(),
});

export const insertNewsletterSubscriberSchema = createInsertSchema(
  newsletterSubscribers,
);
export type NewsletterSubscriber = typeof newsletterSubscribers.$inferSelect;
export type InsertNewsletterSubscriber = z.infer<
  typeof insertNewsletterSubscriberSchema
>;

// Top-level Community Hubs table
export const communityHubs = pgTable(
  "community_hubs",
  {
    id: serial("id").primaryKey(),
    externalCommunityId: text("external_community_id").unique(),
    type: text("type").notNull().default("public"), // studio | private | public
    brandId: text("brand_id"),
    branchId: text("branch_id"),
    name: text("name").notNull(),
    description: text("description").notNull(),
    imageUrl: text("image_url"),
    coverPhotoUrl: text("cover_photo_url"),
    visibility: text("visibility").notNull().default("private"), // private | discoverable | public
    joinPolicy: text("join_policy").notNull().default("invite_only"), // automatic | invite_only | open | approval
    status: text("status").notNull().default("active"), // active | archived
    memberCount: integer("member_count").notNull().default(0),
    createdByUserId: integer("created_by_user_id").references(() => users.id),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
    archivedAt: timestamp("archived_at"),
  },
  (table) => ({
    extCommunityIdx: index("community_hubs_ext_community_idx").on(
      table.externalCommunityId,
    ),
    typeIdx: index("community_hubs_type_idx").on(table.type),
    statusIdx: index("community_hubs_status_idx").on(table.status),
    visibilityIdx: index("community_hubs_visibility_idx").on(table.visibility),
    branchIdx: index("community_hubs_branch_idx").on(table.branchId),
  }),
);

export const insertCommunityHubSchema = createInsertSchema(communityHubs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  memberCount: true,
});

export type InsertCommunityHub = z.infer<typeof insertCommunityHubSchema>;
export type CommunityHub = typeof communityHubs.$inferSelect;

// Top-level Community Hub Memberships (access state)
export const communityHubMembers = pgTable(
  "community_hub_members",
  {
    id: serial("id").primaryKey(),
    communityHubId: integer("community_hub_id")
      .notNull()
      .references(() => communityHubs.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"), // owner | admin | moderator | member
    status: text("status").notNull().default("active"), // active | pending | revoked | left | banned
    accessSource: text("access_source").notNull().default("manual"), // store_membership | invitation | public_join | manual
    externalAccessId: text("external_access_id"),
    membershipId: text("membership_id"),
    serviceAccessId: text("service_access_id"),
    accessStartsAt: timestamp("access_starts_at"),
    accessEndsAt: timestamp("access_ends_at"),
    lastReadAnnouncementAt: timestamp("last_read_announcement_at"),
    grantedAt: timestamp("granted_at").defaultNow(),
    revokedAt: timestamp("revoked_at"),
    accessChangedAt: timestamp("access_changed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    hubUserIdx: uniqueIndex("community_hub_members_hub_user_idx").on(
      table.communityHubId,
      table.userId,
    ),
    hubStatusIdx: index("community_hub_members_hub_status_idx").on(
      table.communityHubId,
      table.status,
    ),
    userStatusIdx: index("community_hub_members_user_status_idx").on(
      table.userId,
      table.status,
    ),
    extAccessIdx: index("community_hub_members_ext_access_idx").on(
      table.externalAccessId,
    ),
  }),
);

export const insertCommunityHubMemberSchema = createInsertSchema(
  communityHubMembers,
).omit({
  id: true,
  grantedAt: true,
  updatedAt: true,
});

export type InsertCommunityHubMember = z.infer<
  typeof insertCommunityHubMemberSchema
>;
export type CommunityHubMember = typeof communityHubMembers.$inferSelect;

// Durable authoritative-recovery watermarks, including branches returning no communities.
export const studioAccessSnapshots = pgTable("studio_access_snapshots", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  brandId: text("brand_id").notNull(),
  branchId: text("branch_id").notNull(),
  snapshotStartedAt: timestamp("snapshot_started_at", { withTimezone: true }).notNull(),
  generatedAt: timestamp("generated_at", { withTimezone: true }).notNull(),
}, (table) => ({
  userScopeIdx: uniqueIndex("studio_access_snapshots_user_scope_idx").on(table.userId, table.brandId, table.branchId),
}));

// Communities table (also serves as Groups)
export const communities = pgTable(
  "communities",
  {
    id: serial("id").primaryKey(),
    parentCommunityId: integer("parent_community_id").references(
      () => communityHubs.id,
      { onDelete: "cascade" },
    ),
    externalGroupId: text("external_group_id"),
    name: text("name").notNull(),
    description: text("description").notNull(),
    category: text("category").notNull(), // fitness, sports, wellness, nutrition
    specialization: text("specialization"), // optional now: running groups, cycling clubs, etc.
    location: text("location"), // optional
    memberCount: integer("member_count").notNull().default(0),
    maxMembers: integer("max_members"),
    meetingFrequency: text("meeting_frequency"), // optional: daily, weekly, bi-weekly, monthly
    meetingTime: text("meeting_time"), // e.g., "Tuesdays 7PM"
    groupSize: text("group_size"), // optional: small/medium/large/xlarge
    groupType: text("group_type").notNull().default("general"), // discussion | batch | program | class | general | announcement
    joinPolicy: text("join_policy").notNull().default("open"), // open | approval | invite_only | automatic
    status: text("status").notNull().default("active"), // active | archived
    sortOrder: integer("sort_order").notNull().default(0),
    defaultForCommunity: boolean("default_for_community")
      .notNull()
      .default(false),
    isActive: boolean("is_active").notNull().default(true),
    isPrivate: boolean("is_private").notNull().default(false),
    ownerId: integer("owner_id").references(() => users.id),
    image: text("image"), // avatar (base64 or URL)
    coverPhotoUrl: text("cover_photo_url"), // base64 cover image
    inviteCode: text("invite_code").unique(), // 10-char nanoid
    tags: text("tags").array(),
    requiresApproval: boolean("requires_approval").notNull().default(false),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    inviteCodeIdx: index("communities_invite_code_idx").on(table.inviteCode),
    ownerIdx: index("communities_owner_idx").on(table.ownerId),
    parentCommunityIdx: index("communities_parent_community_idx").on(
      table.parentCommunityId,
    ),
    externalGroupIdx: index("communities_external_group_idx").on(
      table.externalGroupId,
    ),
  }),
);

export const insertCommunitySchema = createInsertSchema(communities).omit({
  id: true,
  createdAt: true,
  inviteCode: true,
  memberCount: true,
});

export type InsertCommunity = z.infer<typeof insertCommunitySchema>;
export type Community = typeof communities.$inferSelect;

// Community Groups (CRM <-> Social group mapping)
export const communityGroups = pgTable("community_groups", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id")
    .notNull()
    .references(() => communities.id, { onDelete: "cascade" }),
  hubId: integer("community_hub_id")
    .notNull()
    .references(() => communityHubs.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  kind: text("kind").notNull().default("standard"), // standard | announcements
  externalId: text("external_id").unique(), // CRM community_groups.id
  postingPolicy: text("posting_policy").notNull().default("members"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertCommunityGroupSchema = createInsertSchema(
  communityGroups,
).omit({
  id: true,
  createdAt: true,
});
export type InsertCommunityGroup = z.infer<typeof insertCommunityGroupSchema>;
export type CommunityGroup = typeof communityGroups.$inferSelect;

// Community members (group memberships)
export const communityMembers = pgTable(
  "community_members",
  {
    id: serial("id").primaryKey(),
    communityId: integer("community_id")
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"), // admin | manager | member
    status: text("status").notNull().default("active"), // active | pending | rejected | banned | left
    accessSource: text("access_source").notNull().default("direct"), // store_membership | invitation | public_join | manual | direct
    externalAccessId: text("external_access_id"),
    accessStartsAt: timestamp("access_starts_at"),
    accessEndsAt: timestamp("access_ends_at"),
    revokedAt: timestamp("revoked_at"),
    accessChangedAt: timestamp("access_changed_at", { withTimezone: true }),
    joinedAt: timestamp("joined_at").defaultNow(),
    lastReadAt: timestamp("last_read_at"),
  },
  (table) => ({
    communityUserIdx: uniqueIndex("community_members_community_user_idx").on(
      table.communityId,
      table.userId,
    ),
    communityStatusIdx: index("community_members_community_status_idx").on(
      table.communityId,
      table.status,
    ),
    userStatusIdx: index("community_members_user_status_idx").on(
      table.userId,
      table.status,
    ),
  }),
);

export const insertCommunityMemberSchema = createInsertSchema(
  communityMembers,
).omit({
  id: true,
  joinedAt: true,
});
export type InsertCommunityMember = z.infer<typeof insertCommunityMemberSchema>;
export type CommunityMember = typeof communityMembers.$inferSelect;

// Community messages (group chat & top-level community announcements)
export const communityMessages = pgTable(
  "community_messages",
  {
    id: serial("id").primaryKey(),
    communityId: integer("community_id").references(() => communities.id, {
      onDelete: "cascade",
    }),
    communityHubId: integer("community_hub_id").references(
      () => communityHubs.id,
      { onDelete: "cascade" },
    ),
    senderId: integer("sender_id")
      .notNull()
      .references(() => users.id),
    content: text("content").notNull().default(""),
    messageType: text("message_type").notNull().default("text"), // text | image | poll | announcement
    mediaUrl: text("media_url"), // base64 for images
    isPinned: boolean("is_pinned").notNull().default(false),
    isAnnouncement: boolean("is_announcement").notNull().default(false),
    createdAt: timestamp("created_at").defaultNow(),
    externalId: text("external_id").unique(), // ✅ CRM message UUID — IDEMPOTENCY KEY
    source: text("source").notNull().default("crm"), // crm | social-app | system
    externalGroupId: text("external_group_id"), // CRM community_groups.id UUID
    externalCommunityId: text("external_community_id"), // CRM communities.id UUID
    externalSenderUserId: text("external_sender_user_id"), // CRM users.id UUID (for staff)
    externalSenderMemberId: text("external_sender_member_id"), // CRM community_members.id (for members)
    // ───────────────────────────────────────────────────────
  },
  (table) => ({
    communityIdx: index("community_messages_community_idx").on(
      table.communityId,
    ),
    communityCreatedIdx: index("community_messages_community_created_idx").on(
      table.communityId,
      table.createdAt,
    ),
    pinnedIdx: index("community_messages_pinned_idx").on(
      table.communityId,
      table.isPinned,
    ),
    hubIdx: index("community_messages_hub_idx").on(table.communityHubId),
    hubCreatedIdx: index("community_messages_hub_created_idx").on(
      table.communityHubId,
      table.createdAt,
    ),
    externalIdIdx: index("community_messages_external_id_idx").on(
      table.externalId,
    ),
  }),
);

export const insertCommunityMessageSchema = createInsertSchema(
  communityMessages,
).omit({
  id: true,
  createdAt: true,
});
export type InsertCommunityMessage = z.infer<
  typeof insertCommunityMessageSchema
>;
export type CommunityMessage = typeof communityMessages.$inferSelect;

// Community polls
export const communityPolls = pgTable(
  "community_polls",
  {
    id: serial("id").primaryKey(),
    messageId: integer("message_id")
      .notNull()
      .references(() => communityMessages.id, { onDelete: "cascade" }),
    question: text("question").notNull(),
    options: text("options").array().notNull(),
    votes: text("votes").notNull().default("{}"), // JSON object: { userId: optionIndex }
    endsAt: timestamp("ends_at"),
  },
  (table) => ({
    messageIdx: index("community_polls_message_idx").on(table.messageId),
  }),
);

export const insertCommunityPollSchema = createInsertSchema(
  communityPolls,
).omit({
  id: true,
});
export type InsertCommunityPoll = z.infer<typeof insertCommunityPollSchema>;
export type CommunityPoll = typeof communityPolls.$inferSelect;

// Community invites
export const communityInvites = pgTable(
  "community_invites",
  {
    id: serial("id").primaryKey(),
    communityHubId: integer("community_hub_id").references(
      () => communityHubs.id,
      { onDelete: "cascade" },
    ),
    communityId: integer("community_id").references(() => communities.id, {
      onDelete: "cascade",
    }),
    groupId: integer("group_id").references(() => communities.id, {
      onDelete: "cascade",
    }),
    invitedByUserId: integer("invited_by_user_id")
      .notNull()
      .references(() => users.id),
    inviteeUserId: integer("invitee_user_id")
      .notNull()
      .references(() => users.id),
    status: text("status").notNull().default("pending"), // pending | accepted | declined | expired
    source: text("source").notNull().default("manual"), // manual | link | store
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    inviteeStatusIdx: index("community_invites_invitee_status_idx").on(
      table.inviteeUserId,
      table.status,
    ),
    communityInviteeIdx: index("community_invites_community_invitee_idx").on(
      table.communityId,
      table.inviteeUserId,
    ),
    hubInviteeStatusIdx: index("community_invites_hub_invitee_status_idx").on(
      table.communityHubId,
      table.inviteeUserId,
      table.status,
    ),
  }),
);

export const insertCommunityInviteSchema = createInsertSchema(
  communityInvites,
).omit({
  id: true,
  createdAt: true,
});
export type InsertCommunityInvite = z.infer<typeof insertCommunityInviteSchema>;
export type CommunityInvite = typeof communityInvites.$inferSelect;

// Events table
export const events = pgTable("events", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull(),
  category: text("category").notNull(), // fitness, sports, wellness, nutrition
  eventType: text("event_type").notNull(), // competition, class, workshop, seminar, tournament, adventure
  difficulty: text("difficulty").notNull(), // beginner, intermediate, advanced, expert
  location: text("location").notNull(),
  address: text("address").notNull(),
  city: text("city").notNull(),
  price: decimal("price", { precision: 10, scale: 2 }).notNull().default("0"),
  priceType: text("price_type").notNull().default("per_session"), // free, per_session, per_hour, per_day, monthly
  startDate: timestamp("start_date").notNull(),
  endDate: timestamp("end_date").notNull(),
  startTime: text("start_time").notNull(), // e.g., "09:00"
  endTime: text("end_time").notNull(), // e.g., "17:00"
  duration: integer("duration").notNull(), // in minutes
  capacity: integer("capacity").notNull(),
  currentBookings: integer("current_bookings").notNull().default(0),
  image: text("image"),
  images: text("images").array(),
  tags: text("tags").array(),
  requirements: text("requirements").array(), // equipment needed, etc.
  instructorId: integer("instructor_id").references(() => users.id),
  instructorName: text("instructor_name"),
  venueId: integer("venue_id"),
  venueName: text("venue_name"),
  isActive: boolean("is_active").notNull().default(true),
  isFeatured: boolean("is_featured").notNull().default(false),
  allowWaitlist: boolean("allow_waitlist").notNull().default(true),
  ageMin: integer("age_min"),
  ageMax: integer("age_max"),
  contactEmail: text("contact_email"),
  contactPhone: text("contact_phone"),
  cancellationPolicy: text("cancellation_policy"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertEventSchema = createInsertSchema(events).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertEvent = z.infer<typeof insertEventSchema>;
export type Event = typeof events.$inferSelect;

// Event Bookings table
export const eventBookings = pgTable("event_bookings", {
  id: serial("id").primaryKey(),
  eventId: integer("event_id")
    .notNull()
    .references(() => events.id),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  status: text("status").notNull().default("confirmed"), // confirmed, cancelled, waitlist, pending
  bookingDate: timestamp("booking_date").defaultNow(),
  attendanceStatus: text("attendance_status"), // attended, no_show, pending
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertEventBookingSchema = createInsertSchema(eventBookings).omit({
  id: true,
  createdAt: true,
});

export type InsertEventBooking = z.infer<typeof insertEventBookingSchema>;
export type EventBooking = typeof eventBookings.$inferSelect;

// User Sessions table for cross-device authentication
export const userSessions = pgTable("user_sessions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  sessionToken: text("session_token").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  deviceInfo: text("device_info"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertUserSessionSchema = createInsertSchema(userSessions).omit({
  id: true,
  createdAt: true,
});

export type InsertUserSession = z.infer<typeof insertUserSessionSchema>;
export type UserSession = typeof userSessions.$inferSelect;

// Account deletion retains the users row as a non-personal tombstone so shared
// messages, bookings, and audit records keep valid foreign keys. The Store
// identity is represented only by a one-way hash to prevent automatic relinking.
export const accountDeletionRequests = pgTable(
  "account_deletion_requests",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .unique()
      .references(() => users.id),
    status: text("status").notNull().default("pending"),
    blockerCodes: jsonb("blocker_codes")
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    verificationMethod: text("verification_method"),
    requestedAt: timestamp("requested_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    statusUpdatedIdx: index("account_deletion_requests_status_updated_idx").on(
      table.status,
      table.updatedAt,
    ),
  }),
);

export const accountDeletionTombstones = pgTable(
  "account_deletion_tombstones",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .unique()
      .references(() => users.id),
    storeIdentityHash: text("store_identity_hash").unique(),
    returnedSocialUserId: integer("returned_social_user_id").references(() => users.id),
    returnedAt: timestamp("returned_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);

export const identityReassociationAttempts = pgTable(
  "identity_reassociation_attempts",
  {
    id: uuid("id").primaryKey(),
    identityId: text("identity_id").notNull(),
    oldUserId: integer("old_user_id").notNull().references(() => users.id),
    newUserId: integer("new_user_id").notNull().unique(),
    contactType: text("contact_type").notNull(),
    contactHash: text("contact_hash").notNull(),
    identitySnapshotHash: text("identity_snapshot_hash").notNull(),
    storeLinksSnapshotHash: text("store_links_snapshot_hash").notNull(),
    verificationReference: uuid("verification_reference").notNull(),
    idempotencyKey: uuid("idempotency_key").notNull().unique(),
    state: text("state").notNull().default("prepared"),
    leaseOwner: uuid("lease_owner"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    lastFailureCode: text("last_failure_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    remoteReassociatedAt: timestamp("remote_reassociated_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => ({
    pendingByIdentity: uniqueIndex("identity_reassociation_attempts_pending_identity_unique")
      .on(table.identityId).where(sql`${table.state} <> 'completed'`),
    pendingByState: index("identity_reassociation_attempts_state_updated_idx")
      .on(table.state, table.updatedAt),
  }),
);

// Profile tables for different user types
export const activeUserProfiles = pgTable(
  "active_user_profiles",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    phone: text("phone"),
    dateOfBirth: text("date_of_birth"),
    gender: text("gender"),
    height: integer("height"), // in cm
    weight: integer("weight"), // in kg
    heightUnit: text("height_unit").default("cm"),
    weightUnit: text("weight_unit").default("kg"),
    activityLevel: text("activity_level"),
    bloodGroup: text("blood_group"),
    fitnessGoals: text("fitness_goals").array(),
    medicalConditions: text("medical_conditions").array(),
    bio: text("bio"),
    profilePhoto: text("profile_photo"),
    interests: text("interests").array(),
    // BMI and fitness calculations
    bmi: decimal("bmi", { precision: 4, scale: 1 }), // e.g., 23.4
    fitnessScore: integer("fitness_score"), // 0-10 scale
    targetWeight: decimal("target_weight", { precision: 5, scale: 1 }), // e.g., 70.5 kg or 155.3 lbs
    currentAge: integer("current_age"), // calculated from dateOfBirth
    trueAge: decimal("true_age", { precision: 4, scale: 1 }), // e.g., 28.5
    // Location fields
    city: text("city"),
    state: text("state"),
    country: text("country"),
    pincode: text("pincode"),
    locality: text("locality"),
    landmark: text("landmark"),
    // Personal details
    occupation: text("occupation"),
    maritalStatus: text("marital_status"),
    anniversary: text("anniversary"),
    languagePreference: text("language_preference"),
    // Health fields
    healthConditions: text("health_conditions"),
    medicalHistory: text("medical_history"),
    injuries: text("injuries"),
    // Emergency contact
    emergencyContactName: text("emergency_contact_name"),
    emergencyContactPhone: text("emergency_contact_phone"),
    emergencyContactRelationship: text("emergency_contact_relationship"),
    // WildWalkers preferences
    preferredWalkCategoryId: integer("preferred_walk_category_id"),
    preferredWalkLocationId: integer("preferred_walk_location_id"),
    befiterIdSyncedAt: timestamp("befiter_id_synced_at"),
    // Buddy Finder fields
    lat: decimal("lat", { precision: 9, scale: 6 }),
    lng: decimal("lng", { precision: 9, scale: 6 }),
    locationSavedAt: timestamp("location_saved_at", { withTimezone: true }),
    lastActiveAt: timestamp("last_active_at"),
    schedulePreference: text("schedule_preference"), // morning|afternoon|evening|flexible
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("active_user_profiles_user_id_idx").on(table.userId),
    lastActiveIdx: index("active_user_profiles_last_active_idx").on(
      table.lastActiveAt,
    ),
    locationSavedAtIdx: index("active_user_profiles_location_saved_at_idx").on(
      table.locationSavedAt,
    ),
  }),
);

export const memberJourneys = pgTable("member_journeys", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  goal: text("goal").notNull().default("build_consistency"),
  preferredLocations: text("preferred_locations").array().notNull(),
  weeklyCommitment: integer("weekly_commitment").notNull(),
  preferredDays: text("preferred_days").array().notNull(),
  preferredTimeSlots: text("preferred_time_slots").array().notNull().default(sql`'{}'::text[]`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  goalCheck: check("member_journeys_goal_check", sql`${table.goal} = 'build_consistency'`),
  locationsCheck: check(
    "member_journeys_preferred_locations_check",
    sql`cardinality(${table.preferredLocations}) BETWEEN 1 AND 3`,
  ),
  commitmentCheck: check(
    "member_journeys_weekly_commitment_check",
    sql`${table.weeklyCommitment} BETWEEN 2 AND 7`,
  ),
  daysCheck: check(
    "member_journeys_check",
    sql`cardinality(${table.preferredDays}) = ${table.weeklyCommitment}`,
  ),
  timeSlotsCheck: check(
    "member_journeys_preferred_time_slots_check",
    sql`cardinality(${table.preferredTimeSlots}) <= 3
      AND ${table.preferredTimeSlots} <@ ARRAY['morning', 'afternoon', 'evening']::text[]`,
  ),
}));

/**
 * Reference-only records used to calculate Journey eligibility. Activity
 * payloads remain owned by their existing modules; this table stores stable
 * source references and the already-resolved local calendar date.
 */
export const consistencyActivityEvents = pgTable("consistency_activity_events", {
  id: uuid("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "no action" }),
  sourceType: text("source_type").notNull(),
  sourceId: text("source_id").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  localDate: date("local_date", { mode: "string" }).notNull(),
  timezone: text("timezone").notNull(),
  eligibility: text("eligibility").notNull(),
  reasonCode: text("reason_code").notNull(),
  ruleVersion: integer("rule_version").notNull().default(1),
  verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  sourceUnique: unique("consistency_activity_events_source_unique")
    .on(table.userId, table.sourceType, table.sourceId),
  memberIdUnique: unique("consistency_activity_events_member_id_unique")
    .on(table.userId, table.id),
  memberDateIdx: index("consistency_activity_events_member_date_idx")
    .on(table.userId, table.localDate)
    .where(sql`${table.eligibility} = 'eligible'`),
  occurredAtIdx: index("consistency_activity_events_occurred_at_idx")
    .on(table.occurredAt),
  sourceTypeCheck: check(
    "consistency_activity_events_source_type_check",
    sql`length(btrim(${table.sourceType})) > 0`,
  ),
  sourceIdCheck: check(
    "consistency_activity_events_source_id_check",
    sql`length(btrim(${table.sourceId})) > 0`,
  ),
  timezoneCheck: check(
    "consistency_activity_events_timezone_check",
    sql`length(btrim(${table.timezone})) > 0`,
  ),
  eligibilityCheck: check(
    "consistency_activity_events_eligibility_check",
    sql`${table.eligibility} = ANY(ARRAY['eligible', 'ineligible', 'revoked']::text[])`,
  ),
  reasonCheck: check(
    "consistency_activity_events_reason_code_check",
    sql`length(btrim(${table.reasonCode})) > 0`,
  ),
  ruleVersionCheck: check(
    "consistency_activity_events_rule_version_check",
    sql`${table.ruleVersion} > 0`,
  ),
}));

/**
 * Immutable-by-policy weekly commitment snapshots. These intentionally
 * reference users rather than member_journeys so exit does not erase history.
 */
export const memberJourneyWeeks = pgTable("member_journey_weeks", {
  id: uuid("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "no action" }),
  weekStart: date("week_start", { mode: "string" }).notNull(),
  weekEnd: date("week_end", { mode: "string" }).notNull(),
  timezone: text("timezone").notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  enrollmentStartedAt: timestamp("enrollment_started_at", { withTimezone: true }).notNull(),
  goal: text("goal").notNull().default("build_consistency"),
  weeklyCommitment: integer("weekly_commitment").notNull(),
  preferredDays: text("preferred_days").array().notNull(),
  preferredTimeSlots: text("preferred_time_slots").array().notNull().default(sql`'{}'::text[]`),
  preferredLocations: text("preferred_locations").array().notNull(),
  availableDays: integer("available_days").notNull(),
  effectiveTarget: integer("effective_target").notNull(),
  ruleVersion: integer("rule_version").notNull().default(1),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  memberWeekUnique: unique("member_journey_weeks_member_week_unique")
    .on(table.userId, table.weekStart),
  endsAtIdx: index("member_journey_weeks_ends_at_idx").on(table.endsAt),
  weekStartMondayCheck: check(
    "member_journey_weeks_week_start_check",
    sql`extract(isodow from ${table.weekStart}) = 1`,
  ),
  weekEndSundayCheck: check(
    "member_journey_weeks_week_end_check",
    sql`${table.weekEnd} = ${table.weekStart} + 6`,
  ),
  timezoneCheck: check(
    "member_journey_weeks_timezone_check",
    sql`length(btrim(${table.timezone})) > 0`,
  ),
  timeRangeCheck: check(
    "member_journey_weeks_time_range_check",
    sql`${table.endsAt} > ${table.startsAt}`,
  ),
  goalCheck: check(
    "member_journey_weeks_goal_check",
    sql`${table.goal} = 'build_consistency'`,
  ),
  commitmentCheck: check(
    "member_journey_weeks_commitment_check",
    sql`${table.weeklyCommitment} BETWEEN 2 AND 7`,
  ),
  preferredDaysCheck: check(
    "member_journey_weeks_preferred_days_check",
    sql`cardinality(${table.preferredDays}) = ${table.weeklyCommitment}`,
  ),
  preferredLocationsCheck: check(
    "member_journey_weeks_preferred_locations_check",
    sql`cardinality(${table.preferredLocations}) BETWEEN 1 AND 3`,
  ),
  preferredTimeSlotsCheck: check(
    "member_journey_weeks_preferred_time_slots_check",
    sql`cardinality(${table.preferredTimeSlots}) <= 3
      AND ${table.preferredTimeSlots} <@ ARRAY['morning', 'afternoon', 'evening']::text[]`,
  ),
  availableDaysCheck: check(
    "member_journey_weeks_available_days_check",
    sql`${table.availableDays} BETWEEN 1 AND 7`,
  ),
  effectiveTargetCheck: check(
    "member_journey_weeks_effective_target_check",
    sql`${table.effectiveTarget} = ceil(${table.weeklyCommitment} * ${table.availableDays} / 7.0)`,
  ),
  ruleVersionCheck: check(
    "member_journey_weeks_rule_version_check",
    sql`${table.ruleVersion} > 0`,
  ),
}));

/**
 * Durable, idempotent push schedules for the current frozen Journey week.
 * These contain schedule metadata only, not copied activity payloads.
 */
export const journeyReminderJobs = pgTable("journey_reminder_jobs", {
  id: uuid("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "no action" }),
  weekStart: date("week_start", { mode: "string" }).notNull(),
  // Legacy jobs predate enrollment scoping. Publish must preserve them without
  // inventing an enrollment timestamp; all new job writers supply this value.
  enrollmentStartedAt: timestamp("enrollment_started_at", { withTimezone: true }),
  activityLocalDate: date("activity_local_date", { mode: "string" }).notNull(),
  timezone: text("timezone").notNull(),
  reminderType: text("reminder_type").notNull(),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
  status: text("status").notNull().default("pending"),
  attemptCount: integer("attempt_count").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
  lastFailureReason: text("last_failure_reason"),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  memberDateTypeEnrollmentUnique: unique("journey_reminder_jobs_enrollment_unique")
    .on(table.userId, table.activityLocalDate, table.reminderType, table.enrollmentStartedAt),
  weekMemberFk: foreignKey({
    name: "journey_reminder_jobs_week_member_fk",
    columns: [table.userId, table.weekStart],
    foreignColumns: [memberJourneyWeeks.userId, memberJourneyWeeks.weekStart],
  }).onDelete("no action"),
  dueIdx: index("journey_reminder_jobs_due_idx")
    .on(table.scheduledAt, table.id)
    .where(sql`${table.status} = 'pending'`),
  retryDueIdx: index("journey_reminder_jobs_retry_due_idx")
    .on(table.nextAttemptAt, table.id)
    .where(sql`${table.status} = 'pending' AND ${table.nextAttemptAt} IS NOT NULL`),
  memberStatusIdx: index("journey_reminder_jobs_member_status_idx")
    .on(table.userId, table.status),
  reminderTypeCheck: check(
    "journey_reminder_jobs_type_check",
    sql`${table.reminderType} = ANY(ARRAY['first', 'follow_up', 'weekly_recovery']::text[])`,
  ),
  statusCheck: check(
    "journey_reminder_jobs_status_check",
    sql`${table.status} = ANY(ARRAY['pending', 'sending', 'sent', 'cancelled', 'skipped', 'failed', 'delivery_unknown']::text[])`,
  ),
  timezoneCheck: check(
    "journey_reminder_jobs_timezone_check",
    sql`length(btrim(${table.timezone})) > 0`,
  ),
  dateInWeekCheck: check(
    "journey_reminder_jobs_date_in_week_check",
    sql`${table.activityLocalDate} >= ${table.weekStart}
      AND ${table.activityLocalDate} <= ${table.weekStart} + 6`,
  ),
}));

/**
 * Lightweight user choice history for Journey Companion personalization.
 * Stores only a catalog option ID/category and date; never an activity payload,
 * booking, attendance record, workout content, prompt or model output.
 */
export const journeyCompanionSelections = pgTable("journey_companion_selections", {
  id: uuid("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  weekStart: date("week_start", { mode: "string" }).notNull(),
  activityLocalDate: date("activity_local_date", { mode: "string" }).notNull(),
  category: text("category").notNull(),
  optionId: text("option_id").notNull(),
  optionLabel: text("option_label").notNull(),
  selectedAt: timestamp("selected_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  categoryCheck: check("journey_companion_selections_category_check", sql`${table.category} = ANY(ARRAY['studio','home','outdoors']::text[])`),
  optionIdLengthCheck: check("journey_companion_selections_option_id_check", sql`length(${table.optionId}) BETWEEN 1 AND 200`),
  optionLabelLengthCheck: check("journey_companion_selections_option_label_check", sql`length(${table.optionLabel}) BETWEEN 1 AND 120`),
  memberWeekFk: foreignKey({
    name: "journey_companion_selections_week_member_fk",
    columns: [table.userId, table.weekStart],
    foreignColumns: [memberJourneyWeeks.userId, memberJourneyWeeks.weekStart],
  }).onDelete("cascade"),
  memberSelectedAtIdx: index("journey_companion_selections_member_selected_at_idx").on(table.userId, table.selectedAt),
  memberCategoryIdx: index("journey_companion_selections_member_category_idx").on(table.userId, table.category, table.selectedAt),
  memberDayOptionUnique: unique("journey_companion_selections_member_day_option_unique").on(table.userId,table.activityLocalDate,table.category,table.optionId),
}));

/**
 * Append-only shared BePoints records. Journey uniqueness is scoped to the
 * member's local date or frozen week; WildWalkers reasons can coexist.
 */
export const bePointsTransactions = pgTable("be_points_transactions", {
  id: uuid("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "no action" }),
  amount: integer("amount").notNull(),
  reasonCode: text("reason_code").notNull(),
  sourceType: text("source_type").notNull(),
  sourceId: text("source_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull(),
  activityEventId: uuid("activity_event_id"),
  localDate: date("local_date", { mode: "string" }),
  weekStart: date("week_start", { mode: "string" }),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  memberKeyUnique: unique("be_points_transactions_member_key_unique")
    .on(table.userId, table.idempotencyKey),
  sourceUnique: unique("be_points_transactions_source_unique")
    .on(table.userId, table.reasonCode, table.sourceType, table.sourceId),
  activityMemberFk: foreignKey({
    name: "be_points_transactions_activity_member_fk",
    columns: [table.userId, table.activityEventId],
    foreignColumns: [consistencyActivityEvents.userId, consistencyActivityEvents.id],
  }).onDelete("no action"),
  weekMemberFk: foreignKey({
    name: "be_points_transactions_week_member_fk",
    columns: [table.userId, table.weekStart],
    foreignColumns: [memberJourneyWeeks.userId, memberJourneyWeeks.weekStart],
  }).onDelete("no action"),
  journeyDailyUnique: uniqueIndex("be_points_transactions_journey_daily_unique")
    .on(table.userId, table.localDate)
    .where(sql`${table.reasonCode} = 'journey_daily'`),
  journeyWeeklyUnique: uniqueIndex("be_points_transactions_journey_weekly_unique")
    .on(table.userId, table.weekStart)
    .where(sql`${table.reasonCode} = 'journey_weekly'`),
  memberCreatedIdx: index("be_points_transactions_member_created_idx")
    .on(table.userId, table.createdAt, table.id),
  amountCheck: check(
    "be_points_transactions_amount_check",
    sql`${table.amount} <> 0`,
  ),
  reasonCheck: check(
    "be_points_transactions_reason_code_check",
    sql`length(btrim(${table.reasonCode})) > 0`,
  ),
  sourceTypeCheck: check(
    "be_points_transactions_source_type_check",
    sql`length(btrim(${table.sourceType})) > 0`,
  ),
  sourceIdCheck: check(
    "be_points_transactions_source_id_check",
    sql`length(btrim(${table.sourceId})) > 0`,
  ),
  idempotencyCheck: check(
    "be_points_transactions_idempotency_key_check",
    sql`length(btrim(${table.idempotencyKey})) > 0`,
  ),
  journeyDailyCheck: check(
    "be_points_transactions_journey_daily_check",
    sql`${table.reasonCode} <> 'journey_daily' OR (
      ${table.amount} = 10 AND ${table.localDate} IS NOT NULL
      AND ${table.weekStart} IS NOT NULL AND ${table.activityEventId} IS NOT NULL
      AND ${table.localDate} >= ${table.weekStart}
      AND ${table.localDate} <= ${table.weekStart} + 6
    )`,
  ),
  journeyWeeklyCheck: check(
    "be_points_transactions_journey_weekly_check",
    sql`${table.reasonCode} <> 'journey_weekly' OR (
      ${table.amount} = 10 AND ${table.weekStart} IS NOT NULL
    )`,
  ),
}));

export const professionalProfiles = pgTable("professional_profiles", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  // Personal Information (from Step 1)
  phone: text("phone"),
  gender: text("gender"),
  dateOfBirth: text("date_of_birth"),
  profilePhoto: text("profile_photo"),

  // Business Identity (from Step 2)
  businessType: text("business_type"), // Proprietorship, Partnership, LLP, Private Limited, Freelancer
  businessName: text("business_name"),
  serviceDomain: text("service_domain").array().notNull(), // Fitness, Sports, Wellness, Nutrition
  yearsOfExperience: integer("years_of_experience"), // 0-80
  bio: text("bio"), // max 800 chars
  languages: text("languages").array(), // languages spoken

  // Business Contact & Location (from Step 2)
  officeAddress: text("office_address"), // full address
  city: text("city"),
  state: text("state"),
  zipCode: text("zip_code"),
  country: text("country"),
  businessContactEmail: text("business_contact_email"),
  businessContactPhone: text("business_contact_phone"),
  website: text("website"),

  // Credentials & Education (from Step 3)
  primaryCertification: text("primary_certification"), // JSON object
  additionalCertifications: text("additional_certifications").array(), // JSON array
  education: text("education").array(), // JSON array
  professionalLicenses: text("professional_licenses").array(),
  awards: text("awards").array(),

  // Health Metrics (for activity tracking & calorie counter)
  activityLevel: text("activity_level"), // sedentary, lightly active, etc.
  height: integer("height"), // in cm or ft
  weight: decimal("weight", { precision: 5, scale: 1 }), // in kg or lbs
  heightUnit: text("height_unit").default("cm"),
  weightUnit: text("weight_unit").default("kg"),
  interests: text("interests").array(), // Fitness, Sports, Wellness, Nutrition

  // Tax Documentation
  gstNumber: text("gst_number"), // GST identification number
  gstCertificateUrl: text("gst_certificate_url"), // GST registration certificate

  // Verification (optional)
  isVerified: boolean("is_verified").default(false),
  verificationRequested: boolean("verification_requested").default(false),
  idProofFileUrl: text("id_proof_file_url"),
  verificationNotes: text("verification_notes"),

  // Legacy fields (keep for backward compatibility)
  certifications: text("certifications").array(), // deprecated, use primaryCertification + additionalCertifications
  specializations: text("specializations").array(),
  experience: text("experience"), // deprecated, use yearsOfExperience
  location: text("location"), // deprecated, use officeAddress
  address: text("address"), // deprecated, use officeAddress
  services: text("services").array(),
  availability: text("availability").array(),
  rates: text("rates"),
  bookingLeadTime: text("booking_lead_time"),
  cancellationPolicy: text("cancellation_policy"),
  professionalPhoto: text("professional_photo"), // deprecated, use profilePhoto

  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const venueOwnerProfiles = pgTable("venue_owner_profiles", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  phone: text("phone"),
  businessName: text("business_name"),
  businessType: text("business_type"),
  venueName: text("venue_name"),
  venueType: text("venue_type"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zipCode: text("zip_code"),
  country: text("country"),
  amenities: text("amenities").array(),
  equipment: text("equipment").array(),
  hours: text("hours").array(), // JSON array of operating hours
  pricing: text("pricing").array(), // JSON array of pricing options
  photos: text("photos").array(),
  website: text("website"),
  description: text("description"),
  capacity: integer("capacity"),
  squareFootage: integer("square_footage"),
  parkingSpaces: integer("parking_spaces"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const sellerProfiles = pgTable("seller_profiles", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  phone: text("phone"),
  businessName: text("business_name"),
  businessType: text("business_type"),
  productCategories: text("product_categories").array(),
  description: text("description"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  zipCode: text("zip_code"),
  country: text("country"),
  website: text("website"),
  certifications: text("certifications").array(),
  businessPhoto: text("business_photo"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Insert schemas for profiles
export const insertActiveUserProfileSchema = createInsertSchema(
  activeUserProfiles,
)
  .omit({
    id: true,
    createdAt: true,
    updatedAt: true,
  })
  .extend({
    bio: z
      .string()
      .max(120, "Bio must be 120 characters or less")
      .optional()
      .nullable(),
  });

export const insertProfessionalProfileSchema = createInsertSchema(
  professionalProfiles,
).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertVenueOwnerProfileSchema = createInsertSchema(
  venueOwnerProfiles,
).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertSellerProfileSchema = createInsertSchema(
  sellerProfiles,
).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

// Types for profiles
export type InsertActiveUserProfile = z.infer<
  typeof insertActiveUserProfileSchema
>;
export type ActiveUserProfile = typeof activeUserProfiles.$inferSelect;

export type InsertProfessionalProfile = z.infer<
  typeof insertProfessionalProfileSchema
>;
export type ProfessionalProfile = typeof professionalProfiles.$inferSelect;

export type InsertVenueOwnerProfile = z.infer<
  typeof insertVenueOwnerProfileSchema
>;
export type VenueOwnerProfile = typeof venueOwnerProfiles.$inferSelect;

export type InsertSellerProfile = z.infer<typeof insertSellerProfileSchema>;
export type SellerProfile = typeof sellerProfiles.$inferSelect;

// Activities table for tracking workouts, sports, wellness, and nutrition
export const activities = pgTable(
  "activities",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    category: text("category").notNull(), // fitness, sports, wellness, nutrition
    activityType: text("activity_type").notNull(), // running, cycling, yoga, etc.
    duration: integer("duration").notNull(), // in minutes
    intensity: text("intensity").notNull(), // low, medium, high
    calories: integer("calories").notNull(), // auto-calculated
    points: integer("points").notNull().default(0),
    notes: text("notes"),
    timestamp: timestamp("timestamp").notNull().defaultNow(),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("activities_user_id_idx").on(table.userId),
    timestampIdx: index("activities_timestamp_idx").on(table.timestamp),
  }),
);

export const insertActivitySchema = createInsertSchema(activities).omit({
  id: true,
  createdAt: true,
});

export type InsertActivity = z.infer<typeof insertActivitySchema>;
export type Activity = typeof activities.$inferSelect;

// Streaks table for tracking user daily activity streaks (180-day cycle)
export const streaks = pgTable("streaks", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .unique()
    .references(() => users.id),
  currentStreak: integer("current_streak").notNull().default(0), // current consecutive days
  longestStreak: integer("longest_streak").notNull().default(0), // personal best
  lastActivityDate: timestamp("last_activity_date"), // last day user logged activity
  totalCycles: integer("total_cycles").notNull().default(0), // how many 180-day cycles completed
  currentMilestone: text("current_milestone"), // e.g., "Spark Warrior", "Lion Challenger"
  milestoneHistory: text("milestone_history").array(), // array of achieved milestones
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertStreakSchema = createInsertSchema(streaks).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertStreak = z.infer<typeof insertStreakSchema>;
export type Streak = typeof streaks.$inferSelect;

// Friendships table for managing friend connections
export const friendships = pgTable(
  "friendships",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id), // user who sent/initiated
    friendId: integer("friend_id")
      .notNull()
      .references(() => users.id), // user who received
    status: text("status").notNull().default("pending"), // pending, accepted, rejected, blocked
    requestedAt: timestamp("requested_at").defaultNow(),
    respondedAt: timestamp("responded_at"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("friendships_user_id_idx").on(table.userId),
    friendIdIdx: index("friendships_friend_id_idx").on(table.friendId),
    statusIdx: index("friendships_status_idx").on(table.status),
  }),
);

export const insertFriendshipSchema = createInsertSchema(friendships).omit({
  id: true,
  createdAt: true,
});

export type InsertFriendship = z.infer<typeof insertFriendshipSchema>;
export type Friendship = typeof friendships.$inferSelect;

// Buddy Finder — personal connect requests (separate from friendships so users can request without auto-friending)
export const buddyConnectRequests = pgTable(
  "buddy_connect_requests",
  {
    id: serial("id").primaryKey(),
    fromUserId: integer("from_user_id")
      .notNull()
      .references(() => users.id),
    toUserId: integer("to_user_id")
      .notNull()
      .references(() => users.id),
    category: text("category"), // fitness | sports | wellness | nutrition | null
    activity: text("activity"),
    message: text("message"),
    status: text("status").notNull().default("pending"), // pending | accepted | declined | withdrawn
    createdAt: timestamp("created_at").defaultNow(),
    respondedAt: timestamp("responded_at"),
  },
  (table) => ({
    fromUserIdx: index("buddy_connect_requests_from_user_idx").on(
      table.fromUserId,
    ),
    toUserIdx: index("buddy_connect_requests_to_user_idx").on(table.toUserId),
    statusIdx: index("buddy_connect_requests_status_idx").on(table.status),
  }),
);

export const insertBuddyConnectRequestSchema = createInsertSchema(
  buddyConnectRequests,
).omit({
  id: true,
  createdAt: true,
  respondedAt: true,
});

export type InsertBuddyConnectRequest = z.infer<
  typeof insertBuddyConnectRequestSchema
>;
export type BuddyConnectRequest = typeof buddyConnectRequests.$inferSelect;

// Buddy Finder — Playo-style workout post board (anyone can join)
export const workoutPosts = pgTable(
  "workout_posts",
  {
    id: serial("id").primaryKey(),
    creatorId: integer("creator_id")
      .notNull()
      .references(() => users.id),
    category: text("category").notNull(), // fitness | sports | wellness | nutrition
    activity: text("activity").notNull(),
    description: text("description"),
    locationName: text("location_name").notNull(),
    lat: decimal("lat", { precision: 9, scale: 6 }),
    lng: decimal("lng", { precision: 9, scale: 6 }),
    startTime: timestamp("start_time").notNull(),
    endTime: timestamp("end_time"),
    maxAttendees: integer("max_attendees").notNull().default(2),
    attendeeIds: integer("attendee_ids")
      .array()
      .notNull()
      .default(sql`ARRAY[]::integer[]`),
    preferredGender: text("preferred_gender"), // male | female | any
    preferredFitnessLevel: text("preferred_fitness_level"), // beginner | intermediate | advanced | any
    ageMin: integer("age_min"),
    ageMax: integer("age_max"),
    status: text("status").notNull().default("open"), // open | full | closed | cancelled
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    creatorIdx: index("workout_posts_creator_idx").on(table.creatorId),
    categoryIdx: index("workout_posts_category_idx").on(table.category),
    startTimeIdx: index("workout_posts_start_time_idx").on(table.startTime),
    statusIdx: index("workout_posts_status_idx").on(table.status),
  }),
);

export const insertWorkoutPostSchema = createInsertSchema(workoutPosts).omit({
  id: true,
  createdAt: true,
  attendeeIds: true,
  status: true,
});

export type InsertWorkoutPost = z.infer<typeof insertWorkoutPostSchema>;
export type WorkoutPost = typeof workoutPosts.$inferSelect;

// Notifications table for friend requests and other notifications
export const notifications = pgTable(
  "notifications",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id), // recipient of notification
    type: text("type").notNull(), // friend_request, friend_accepted, friend_rejected
    title: text("title").notNull(),
    message: text("message").notNull(),
    relatedUserId: integer("related_user_id").references(() => users.id), // user who triggered the notification
    relatedId: integer("related_id"), // ID of related entity (e.g., friendship ID)
    isRead: boolean("is_read").notNull().default(false),
    readAt: timestamp("read_at"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("notifications_user_id_idx").on(table.userId),
    isReadIdx: index("notifications_is_read_idx").on(table.isRead),
    userIdIsReadIdx: index("notifications_user_id_is_read_idx").on(
      table.userId,
      table.isRead,
    ),
  }),
);

export const insertNotificationSchema = createInsertSchema(notifications).omit({
  id: true,
  createdAt: true,
});

export type InsertNotification = z.infer<typeof insertNotificationSchema>;
export type Notification = typeof notifications.$inferSelect;

// Conversations table for tracking message threads between users
export const conversations = pgTable(
  "conversations",
  {
    id: serial("id").primaryKey(),
    participant1Id: integer("participant1_id")
      .notNull()
      .references(() => users.id),
    participant2Id: integer("participant2_id")
      .notNull()
      .references(() => users.id),
    lastMessageContent: text("last_message_content"),
    lastMessageAt: timestamp("last_message_at"),
    lastMessageSenderId: integer("last_message_sender_id").references(
      () => users.id,
    ),
    unreadCountUser1: integer("unread_count_user1").notNull().default(0), // unread messages for participant1
    unreadCountUser2: integer("unread_count_user2").notNull().default(0), // unread messages for participant2
    conversationType: text("conversation_type").notNull().default("direct"),
    brandStudioId: text("brand_studio_id"),
    brandName: text("brand_name"),
    branchId: text("branch_id"),
    branchName: text("branch_name"),
    isCrmActive: boolean("is_crm_active").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    participant1Idx: index("conversations_participant1_idx").on(
      table.participant1Id,
    ),
    participant2Idx: index("conversations_participant2_idx").on(
      table.participant2Id,
    ),
    lastMessageAtIdx: index("conversations_last_message_at_idx").on(
      table.lastMessageAt,
    ),
    typeIdx: index("conversations_type_idx").on(table.conversationType),
    crmBrandBranchIdx: index("conversations_crm_brand_branch_idx")
      .on(table.brandStudioId, table.branchId)
      .where(sql`conversation_type = 'crm'`),
    uqMemberBrandBranch: uniqueIndex("ux_conversations_member_brand_branch")
      .on(
        table.participant2Id,
        table.brandStudioId,
        table.branchId,
        table.conversationType,
      )
      .where(sql`conversation_type = 'crm'`),
  }),
);

export const insertConversationSchema = createInsertSchema(conversations).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertConversation = z.infer<typeof insertConversationSchema>;
export type Conversation = typeof conversations.$inferSelect;

// Messages table for storing individual messages
export const messages = pgTable(
  "messages",
  {
    id: serial("id").primaryKey(),
    conversationId: integer("conversation_id")
      .notNull()
      .references(() => conversations.id),
    senderId: integer("sender_id")
      .notNull()
      .references(() => users.id),
    receiverId: integer("receiver_id")
      .notNull()
      .references(() => users.id),
    content: text("content").notNull(),
    isRead: boolean("is_read").notNull().default(false),
    messageType: text("message_type").notNull().default("text"),
    mediaUrl: text("media_url"),
    attachmentName: text("attachment_name"),
    attachmentType: text("attachment_type"),
    attachmentSize: integer("attachment_size"),
    metadata: jsonb("metadata"),
    deliveryStatus: text("delivery_status").notNull().default("delivered"),
    adminAssignmentId: integer("admin_assignment_id"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    conversationIdIdx: index("messages_conversation_id_idx").on(
      table.conversationId,
    ),
    senderIdIdx: index("messages_sender_id_idx").on(table.senderId),
    receiverIdIdx: index("messages_receiver_id_idx").on(table.receiverId),
    createdAtIdx: index("messages_created_at_idx").on(table.createdAt),
    conversationIdCreatedAtIdx: index(
      "messages_conversation_id_created_at_idx",
    ).on(table.conversationId, table.createdAt),
  }),
);

export const insertMessageSchema = createInsertSchema(messages)
  .omit({
    id: true,
    createdAt: true,
  })
  .extend({
    conversationId: z.number().optional(),
    messageType: z.enum(["text", "image", "file", "offer"]).optional(),
    deliveryStatus: z.enum(["sent", "delivered", "read"]).optional(),
  });

export type InsertMessage = z.infer<typeof insertMessageSchema>;
export type Message = typeof messages.$inferSelect;

// Enriched conversation with user details and category
export type EnrichedConversation = {
  id: number;
  otherUser: {
    id: number;
    firstName: string;
    lastName: string;
    username: string | null;
    profilePhoto: string | null;
  };
  lastMessageContent: string | null;
  lastMessageAt: Date | null;
  lastMessageSenderId: number | null;
  unreadCount: number;
  category:
    | "circle"
    | "request"
    | "goal_guardian"
    | "fit_buddy"
    | "community"
    | "crm_active"
    | "crm_expired";
  relationshipStatus: "follower" | "following" | "mutual" | "none";
  conversationType?: "direct" | "crm";
  brandStudioId?: string | null;
  brandName?: string | null;
  branchId?: string | null;
  branchName?: string | null;
};

// User Settings table for storing user preferences
export const userSettings = pgTable("user_settings", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .unique()
    .references(() => users.id),
  // Notification Settings
  pushNotifications: boolean("push_notifications").notNull().default(true),
  emailNotifications: boolean("email_notifications").notNull().default(true),
  newFollowers: boolean("new_followers").notNull().default(true),
  messages: boolean("messages").notNull().default(true),
  friendRequests: boolean("friend_requests").notNull().default(true),
  eventReminders: boolean("event_reminders").notNull().default(true),
  goalAchievements: boolean("goal_achievements").notNull().default(true),
  weeklyProgress: boolean("weekly_progress").notNull().default(false),
  bookingNotifications: boolean("booking_notifications").notNull().default(true),
  communityNotifications: boolean("community_notifications").notNull().default(true),
  chatNotifications: boolean("chat_notifications").notNull().default(true),
  checkInNotifications: boolean("check_in_notifications").notNull().default(true),
  activityReportNotifications: boolean("activity_report_notifications").notNull().default(true),
  showNotificationDetails: boolean("show_notification_details").notNull().default(false),
  pushSoundEnabled: boolean("push_sound_enabled").notNull().default(true),
  pushVibrationEnabled: boolean("push_vibration_enabled").notNull().default(true),
  silentNotifications: boolean("silent_notifications").notNull().default(false),
  temporaryMuteUntil: text("temporary_mute_until"),
  quietHoursStart: text("quiet_hours_start").notNull().default("22:00"),
  quietHoursEnd: text("quiet_hours_end").notNull().default("07:00"),
  notificationTimezone: text("notification_timezone").notNull().default("Asia/Kolkata"),
  maxDailyNotifications: integer("max_daily_notifications").default(10),
  // Unit Preferences
  weightUnit: text("weight_unit").notNull().default("kg"), // kg or lbs
  heightUnit: text("height_unit").notNull().default("cm"), // cm or ft
  distanceUnit: text("distance_unit").notNull().default("km"), // km or mi
  // Privacy Settings
  profileVisibility: text("profile_visibility").notNull().default("public"), // public, friends, private
  showActivity: boolean("show_activity").notNull().default(true),
  showLocation: boolean("show_location").notNull().default(true),
  allowMessages: text("allow_messages").notNull().default("everyone"), // everyone, friends, none
  // Theme and Display
  theme: text("theme").notNull().default("light"), // light, dark, auto
  language: text("language").notNull().default("en"),
  // Other Preferences
  autoPlayVideos: boolean("auto_play_videos").notNull().default(false),
  showOnlineStatus: boolean("show_online_status").notNull().default(true),
  // AI Coach
  lastWelcomeDate: text("last_welcome_date"), // Date string (YYYY-MM-DD) of last welcome message shown
  // WildWalkers Settings
  walkReminders: boolean("walk_reminders").notNull().default(true),
  walkReminderTime: text("walk_reminder_time").default("08:00"), // HH:MM format
  // Daily Nutrition Targets
  nutritionCaloriesTarget: integer("nutrition_calories_target"),
  nutritionProteinTarget: integer("nutrition_protein_target"),
  nutritionCarbsTarget: integer("nutrition_carbs_target"),
  nutritionFiberTarget: integer("nutrition_fiber_target"),
  nutritionFatTarget: integer("nutrition_fat_target"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertUserSettingsSchema = createInsertSchema(userSettings).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertUserSettings = z.infer<typeof insertUserSettingsSchema>;
export type UserSettings = typeof userSettings.$inferSelect;

// AI Coach Chat Messages table for storing AI chatbot conversations
export const aiCoachMessages = pgTable(
  "ai_coach_messages",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role").notNull(), // 'user' or 'assistant'
    content: text("content").notNull(),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("ai_coach_messages_user_id_idx").on(table.userId),
    createdAtIdx: index("ai_coach_messages_created_at_idx").on(table.createdAt),
  }),
);

export const insertAiCoachMessageSchema = createInsertSchema(
  aiCoachMessages,
).omit({
  id: true,
  createdAt: true,
});

export type InsertAiCoachMessage = z.infer<typeof insertAiCoachMessageSchema>;
export type AiCoachMessage = typeof aiCoachMessages.$inferSelect;

// Profile Peek — full payload for the user-profile popup that opens
// when tapping a user anywhere in the app.
export type ProfilePeek = {
  id: number;
  firstName: string;
  lastName: string;
  username: string | null;
  profilePhoto: string | null;
  bio: string | null;
  city: string | null;

  // Activity-first discovery details
  fitnessScore: number | null; // 0-10
  fitnessLevel: "beginner" | "intermediate" | "advanced" | null;
  primaryGoal: string | null;
  currentStreak: number | null;
  currentMilestone: string | null;
  activityVisible: boolean;
  isActiveToday: boolean | null;
  lastActiveAt: string | null;
  weekHeatmap: Array<{ date: string; activeCount: number }> | null;

  // Social
  followersCount: number;
  followingCount: number;
  mutualCount: number;
  mutualConnections: Array<{
    id: number;
    firstName: string;
    lastName: string;
    username: string | null;
    profilePhoto: string | null;
  }>;
  relationshipStatus:
    | "follower"
    | "following"
    | "mutual"
    | "pending_sent"
    | "pending_received"
    | "none";
  friendshipId: number | null;

  // Compatibility (vs the viewer)
  compatibilityScore: number; // 0-100
  matchReasons: string[];
  sharedInterests: string[];
  otherInterests: string[];

  // True if the target is the viewer themselves
  isSelf: boolean;
};

// Enriched user profile for search and social features
export type EnrichedUserProfile = {
  id: number;
  email: string;
  username: string | null;
  firstName: string;
  lastName: string;
  userType: string;
  profilePhoto: string | null;
  bio: string | null;
  interests: string[] | null;
  bmi: string | null;
  fitnessScore: number | null;
  streakScore: number; // currentStreak from streaks table
  currentMilestone: string | null;
  relationshipStatus:
    | "follower"
    | "following"
    | "mutual"
    | "pending_sent"
    | "pending_received"
    | "none";
};

// Admin Users table
export const adminUsers = pgTable(
  "admin_users",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .unique()
      .references(() => users.id),
    email: text("email").notNull().unique(),
    password: text("password").notNull(),
    role: text("role").notNull().default("admin"), // admin, super_admin
    permissions: text("permissions").array(), // array of permission strings
    allowedStudioIds: text("allowed_studio_ids").array(),
    allowedBranchIds: text("allowed_branch_ids").array(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("admin_users_user_id_idx").on(table.userId),
  }),
);

export const insertAdminUserSchema = createInsertSchema(adminUsers).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertAdminUser = z.infer<typeof insertAdminUserSchema>;
export type AdminUser = typeof adminUsers.$inferSelect;

// Approval Requests table for professionals, venue owners, and sellers
export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    userType: text("user_type").notNull(), // professional, venue-owner, seller
    status: text("status").notNull().default("pending"), // pending, approved, rejected
    submittedAt: timestamp("submitted_at").defaultNow(),
    reviewedAt: timestamp("reviewed_at"),
    reviewedBy: integer("reviewed_by").references(() => adminUsers.id),
    rejectionReason: text("rejection_reason"),
    verificationDocuments: text("verification_documents").array(),
    notes: text("notes"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("approval_requests_user_id_idx").on(table.userId),
    statusIdx: index("approval_requests_status_idx").on(table.status),
    userTypeIdx: index("approval_requests_user_type_idx").on(table.userType),
  }),
);

export const insertApprovalRequestSchema = createInsertSchema(
  approvalRequests,
).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertApprovalRequest = z.infer<typeof insertApprovalRequestSchema>;
export type ApprovalRequest = typeof approvalRequests.$inferSelect;

// Event Submissions table for admin-managed events
export const eventSubmissions = pgTable(
  "event_submissions",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    category: text("category").notNull(),
    eventType: text("event_type").notNull(),
    difficulty: text("difficulty"),
    location: text("location").notNull(),
    address: text("address"),
    city: text("city"),
    price: decimal("price", { precision: 10, scale: 2 }).default("0"),
    startDate: timestamp("start_date").notNull(),
    endDate: timestamp("end_date").notNull(),
    startTime: text("start_time"),
    endTime: text("end_time"),
    capacity: integer("capacity"),
    image: text("image"),
    images: text("images").array(),
    submittedBy: integer("submitted_by")
      .notNull()
      .references(() => adminUsers.id),
    status: text("status").notNull().default("pending"), // pending, published, rejected, draft
    publishedAt: timestamp("published_at"),
    rejectionReason: text("rejection_reason"),
    submittedAt: timestamp("submitted_at").defaultNow(),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    statusIdx: index("event_submissions_status_idx").on(table.status),
    submittedByIdx: index("event_submissions_submitted_by_idx").on(
      table.submittedBy,
    ),
    categoryIdx: index("event_submissions_category_idx").on(table.category),
  }),
);

export const insertEventSubmissionSchema = createInsertSchema(
  eventSubmissions,
).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertEventSubmission = z.infer<typeof insertEventSubmissionSchema>;
export type EventSubmission = typeof eventSubmissions.$inferSelect;

// Admin Activity Logs table for tracking admin actions
export const adminActivityLogs = pgTable(
  "admin_activity_logs",
  {
    id: serial("id").primaryKey(),
    adminId: integer("admin_id")
      .notNull()
      .references(() => adminUsers.id),
    action: text("action").notNull(), // approve_user, reject_user, publish_event, delete_user, etc.
    entityType: text("entity_type").notNull(), // user, event, community, etc.
    entityId: integer("entity_id").notNull(),
    details: text("details"), // JSON string with additional details
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    timestamp: timestamp("timestamp").defaultNow(),
  },
  (table) => ({
    adminIdIdx: index("admin_activity_logs_admin_id_idx").on(table.adminId),
    entityTypeIdx: index("admin_activity_logs_entity_type_idx").on(
      table.entityType,
    ),
    timestampIdx: index("admin_activity_logs_timestamp_idx").on(
      table.timestamp,
    ),
  }),
);

export const insertAdminActivityLogSchema = createInsertSchema(
  adminActivityLogs,
).omit({
  id: true,
  timestamp: true,
});

export type InsertAdminActivityLog = z.infer<
  typeof insertAdminActivityLogSchema
>;
export type AdminActivityLog = typeof adminActivityLogs.$inferSelect;

// Admin permission types
export const ADMIN_PERMISSIONS = {
  APPROVE_USERS: "approve_users",
  MANAGE_EVENTS: "manage_events",
  MANAGE_COMMUNITIES: "manage_communities",
  VIEW_REPORTS: "view_reports",
  MANAGE_ADMINS: "manage_admins",
  DELETE_CONTENT: "delete_content",
  BAN_USERS: "ban_users",
} as const;

// ========================================
// WILDWALKERS TABLES - Walking Community Program
// ========================================

// WildWalkers Categories table (WalkLite, WalkStrong, WalkPro, WalkBeast)
export const wildwalkerCategories = pgTable("wildwalker_categories", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(), // "WalkLite", "WalkStrong", "WalkPro", "WalkBeast"
  targetDistanceKm: decimal("target_distance_km", {
    precision: 4,
    scale: 1,
  }).notNull(), // 3.0, 5.0, 7.0, 10.0
  badgeColor: text("badge_color").notNull(), // "green", "yellow", "blue", "red"
  badgeEmoji: text("badge_emoji").notNull(), // "🟢", "🟡", "🔵", "🔴"
  baseBePointsPerKm: integer("base_be_points_per_km").notNull(), // 10, 12, 15, 20
  description: text("description"), // "Perfect for beginners - 3km daily"
  milestoneThresholds: text("milestone_thresholds"), // { 30: "Bronze Walker", 60: "Silver Walker", 90: "Gold Walker" }
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertWildwalkerCategorySchema = createInsertSchema(
  wildwalkerCategories,
).omit({
  id: true,
  createdAt: true,
});

export type InsertWildwalkerCategory = z.infer<
  typeof insertWildwalkerCategorySchema
>;
export type WildwalkerCategory = typeof wildwalkerCategories.$inferSelect;

// WildWalkers Locations table (Cities, Areas, Pincodes for hyper-local leaderboards)
export const wildwalkerLocations = pgTable(
  "wildwalker_locations",
  {
    id: serial("id").primaryKey(),
    city: text("city").notNull(), // "Bangalore"
    state: text("state"), // "Karnataka"
    country: text("country").notNull(), // "India"
    pincode: text("pincode"), // "560034"
    area: text("area"), // "Koramangala"
    locality: text("locality"), // "Sector 5"
    geoBounds: text("geo_bounds"), // { centerLat, centerLng, radiusKm }
    totalMembers: integer("total_members").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    cityIdx: index("wildwalker_locations_city_idx").on(table.city),
    pincodeIdx: index("wildwalker_locations_pincode_idx").on(table.pincode),
    cityPincodeIdx: index("wildwalker_locations_city_pincode_idx").on(
      table.city,
      table.pincode,
    ),
  }),
);

export const insertWildwalkerLocationSchema = createInsertSchema(
  wildwalkerLocations,
).omit({
  id: true,
  createdAt: true,
});

export type InsertWildwalkerLocation = z.infer<
  typeof insertWildwalkerLocationSchema
>;
export type WildwalkerLocation = typeof wildwalkerLocations.$inferSelect;

// WildWalkers Memberships table (User enrollments with streak tracking)
export const wildwalkerMemberships = pgTable(
  "wildwalker_memberships",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .unique()
      .references(() => users.id),
    categoryId: integer("category_id")
      .notNull()
      .references(() => wildwalkerCategories.id),

    // Location fields - Google Maps sourced (preferred) or database reference (legacy)
    locationSource: text("location_source").notNull().default("google"), // "google" | "database" | "manual"
    pincode: text("pincode").notNull(), // 6-digit Indian pincode
    formattedAddress: text("formatted_address"), // Full address from Google
    sublocality: text("sublocality"), // Neighborhood/area name from Google
    locality: text("locality"), // City name from Google
    administrativeArea: text("administrative_area"), // State from Google
    country: text("country").notNull().default("India"),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    locationConfidence: doublePrecision("location_confidence"), // 0-1 from Google
    locationId: integer("location_id").references(() => wildwalkerLocations.id), // Legacy/deprecated, nullable

    status: text("status").notNull().default("active"), // active, paused, inactive
    preferences: text("preferences"), // { walkTime: "morning", reminderTime: "08:00", sharePublicly: true }
    totalBePointsEarned: integer("total_be_points_earned").notNull().default(0),
    currentStreak: integer("current_streak").notNull().default(0),
    longestStreak: integer("longest_streak").notNull().default(0),
    lastWalkDate: text("last_walk_date"), // Date string YYYY-MM-DD
    totalDistanceKm: decimal("total_distance_km", { precision: 10, scale: 2 })
      .notNull()
      .default("0"),
    totalWalks: integer("total_walks").notNull().default(0),
    totalDurationMinutes: integer("total_duration_minutes")
      .notNull()
      .default(0),
    avgSpeedKmh: decimal("avg_speed_kmh", { precision: 5, scale: 2 }),
    explorationPoints: integer("exploration_points").notNull().default(0),
    completionRate: decimal("completion_rate", { precision: 5, scale: 2 })
      .notNull()
      .default("0"), // % of days target met
    freezesRemaining: integer("freezes_remaining").notNull().default(1), // streak protection (1 per month)
    dailyCumulativeDistanceKm: decimal("daily_cumulative_distance_km", {
      precision: 10,
      scale: 2,
    })
      .notNull()
      .default("0"), // Today's progress towards target
    lastResetDate: text("last_reset_date"), // Last date cumulative was reset (YYYY-MM-DD)
    joinedAt: timestamp("joined_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("wildwalker_memberships_user_id_idx").on(table.userId),
    categoryIdIdx: index("wildwalker_memberships_category_id_idx").on(
      table.categoryId,
    ),
    pincodeIdx: index("wildwalker_memberships_pincode_idx").on(table.pincode),
    currentStreakIdx: index("wildwalker_memberships_current_streak_idx").on(
      table.currentStreak,
    ),
  }),
);

export const insertWildwalkerMembershipSchema = createInsertSchema(
  wildwalkerMemberships,
).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type InsertWildwalkerMembership = z.infer<
  typeof insertWildwalkerMembershipSchema
>;
export type WildwalkerMembership = typeof wildwalkerMemberships.$inferSelect;

// WildWalkers Sessions table (Individual walking sessions)
export const wildwalkerSessions = pgTable(
  "wildwalker_sessions",
  {
    id: serial("id").primaryKey(),
    membershipId: integer("membership_id")
      .notNull()
      .references(() => wildwalkerMemberships.id),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    sessionDate: text("session_date").notNull(), // YYYY-MM-DD
    plannedDistanceKm: decimal("planned_distance_km", {
      precision: 5,
      scale: 2,
    }),
    completedDistanceKm: decimal("completed_distance_km", {
      precision: 5,
      scale: 2,
    }),
    durationMinutes: integer("duration_minutes"),
    avgSpeedKmh: decimal("avg_speed_kmh", { precision: 5, scale: 2 }),
    maxSpeedKmh: decimal("max_speed_kmh", { precision: 5, scale: 2 }),
    caloriesBurned: integer("calories_burned"),
    bePointsEarned: integer("be_points_earned"),
    explorationPoints: integer("exploration_points").notNull().default(0),
    reliabilityScore: decimal("reliability_score", { precision: 3, scale: 2 }), // completedKm / plannedKm
    weather: text("weather"), // { temp, condition, humidity }
    startLocationId: integer("start_location_id").references(
      () => wildwalkerLocations.id,
    ),
    routeType: text("route_type").default("outdoor"), // outdoor, treadmill
    status: text("status").notNull().default("in_progress"), // in_progress, completed, abandoned
    startedAt: timestamp("started_at").defaultNow(),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("wildwalker_sessions_user_id_idx").on(table.userId),
    membershipIdIdx: index("wildwalker_sessions_membership_id_idx").on(
      table.membershipId,
    ),
    sessionDateIdx: index("wildwalker_sessions_session_date_idx").on(
      table.sessionDate,
    ),
    completedAtIdx: index("wildwalker_sessions_completed_at_idx").on(
      table.completedAt,
    ),
  }),
);

export const insertWildwalkerSessionSchema = createInsertSchema(
  wildwalkerSessions,
).omit({
  id: true,
  createdAt: true,
});

export type InsertWildwalkerSession = z.infer<
  typeof insertWildwalkerSessionSchema
>;
export type WildwalkerSession = typeof wildwalkerSessions.$inferSelect;

// WildWalkers GPS Trackpoints table (GPS coordinates for route visualization)
export const wildwalkerTrackpoints = pgTable(
  "wildwalker_trackpoints",
  {
    id: serial("id").primaryKey(),
    sessionId: integer("session_id")
      .notNull()
      .references(() => wildwalkerSessions.id),
    sequence: integer("sequence").notNull(), // order of points
    latitude: decimal("latitude", { precision: 10, scale: 7 }).notNull(),
    longitude: decimal("longitude", { precision: 10, scale: 7 }).notNull(),
    altitude: decimal("altitude", { precision: 7, scale: 2 }), // elevation in meters
    timestamp: text("timestamp").notNull(), // ISO timestamp
    accuracy: decimal("accuracy", { precision: 5, scale: 2 }), // GPS accuracy in meters
    speed: decimal("speed", { precision: 5, scale: 2 }), // instant speed in km/h
    heading: decimal("heading", { precision: 5, scale: 2 }), // direction in degrees (0-360)
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    sessionIdIdx: index("wildwalker_trackpoints_session_id_idx").on(
      table.sessionId,
    ),
    sessionSequenceIdx: index("wildwalker_trackpoints_session_sequence_idx").on(
      table.sessionId,
      table.sequence,
    ),
  }),
);

export const insertWildwalkerTrackpointSchema = createInsertSchema(
  wildwalkerTrackpoints,
).omit({
  id: true,
  createdAt: true,
});

export type InsertWildwalkerTrackpoint = z.infer<
  typeof insertWildwalkerTrackpointSchema
>;
export type WildwalkerTrackpoint = typeof wildwalkerTrackpoints.$inferSelect;

// WildWalkers Calories Burn table (MET-based calorie calculation formulas)
export const wildwalkerCaloriesBurn = pgTable("wildwalker_calories_burn", {
  id: serial("id").primaryKey(),
  activityType: text("activity_type").notNull().unique(), // "walking", "brisk_walking", "jogging"
  speedKmh: decimal("speed_kmh", { precision: 4, scale: 1 }).notNull(), // 3.0, 4.5, 6.0
  metValue: decimal("met_value", { precision: 3, scale: 1 }).notNull(), // Metabolic Equivalent of Task
  caloriesPerKgPerHour: decimal("calories_per_kg_per_hour", {
    precision: 4,
    scale: 2,
  }).notNull(),
  description: text("description"), // "Slow walk (3 km/h)"
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertWildwalkerCaloriesBurnSchema = createInsertSchema(
  wildwalkerCaloriesBurn,
).omit({
  id: true,
  createdAt: true,
});

export type InsertWildwalkerCaloriesBurn = z.infer<
  typeof insertWildwalkerCaloriesBurnSchema
>;
export type WildwalkerCaloriesBurn = typeof wildwalkerCaloriesBurn.$inferSelect;

// WildWalkers Partners table (Local businesses offering rewards)
export const wildwalkerPartners = pgTable(
  "wildwalker_partners",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    category: text("category"), // "food", "fitness", "wellness"
    locationId: integer("location_id").references(() => wildwalkerLocations.id),
    address: text("address"),
    pincode: text("pincode"),
    contactPerson: text("contact_person"),
    contactEmail: text("contact_email"),
    contactPhone: text("contact_phone"),
    offerDetails: text("offer_details"), // { title, description, value, termsAndConditions }
    redemptionRules: text("redemption_rules"), // "Show QR code at counter"
    logo: text("logo"), // URL to logo
    validFrom: timestamp("valid_from"),
    validUntil: timestamp("valid_until"),
    maxRedemptions: integer("max_redemptions"),
    currentRedemptions: integer("current_redemptions").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    locationIdIdx: index("wildwalker_partners_location_id_idx").on(
      table.locationId,
    ),
    pincodeIdx: index("wildwalker_partners_pincode_idx").on(table.pincode),
    isActiveIdx: index("wildwalker_partners_is_active_idx").on(table.isActive),
  }),
);

export const insertWildwalkerPartnerSchema = createInsertSchema(
  wildwalkerPartners,
).omit({
  id: true,
  createdAt: true,
});

export type InsertWildwalkerPartner = z.infer<
  typeof insertWildwalkerPartnerSchema
>;
export type WildwalkerPartner = typeof wildwalkerPartners.$inferSelect;

// WildWalkers Rewards table (Earned rewards by users)
export const wildwalkerRewards = pgTable(
  "wildwalker_rewards",
  {
    id: serial("id").primaryKey(),
    membershipId: integer("membership_id")
      .notNull()
      .references(() => wildwalkerMemberships.id),
    partnerId: integer("partner_id").references(() => wildwalkerPartners.id),
    rewardType: text("reward_type").notNull(), // "partner_voucher", "befiter_merchandise", "bepoints_bonus", "milestone_badge"
    milestone: text("milestone"), // "30_day_streak", "100km_club"
    title: text("title").notNull(), // "Free Smoothie at CCD"
    description: text("description"),
    value: text("value"), // "₹100 voucher"
    qrCode: text("qr_code"), // QR code data
    redemptionCode: text("redemption_code"), // "WALK30-ABC123"
    earnedAt: timestamp("earned_at").defaultNow(),
    redeemedAt: timestamp("redeemed_at"),
    expiresAt: timestamp("expires_at"),
    status: text("status").notNull().default("earned"), // "earned", "redeemed", "expired"
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    membershipIdIdx: index("wildwalker_rewards_membership_id_idx").on(
      table.membershipId,
    ),
    statusIdx: index("wildwalker_rewards_status_idx").on(table.status),
    expiresAtIdx: index("wildwalker_rewards_expires_at_idx").on(
      table.expiresAt,
    ),
  }),
);

export const insertWildwalkerRewardSchema = createInsertSchema(
  wildwalkerRewards,
).omit({
  id: true,
  createdAt: true,
});

export type InsertWildwalkerReward = z.infer<
  typeof insertWildwalkerRewardSchema
>;
export type WildwalkerReward = typeof wildwalkerRewards.$inferSelect;

// WildWalkers Leaderboards table (Pre-computed rankings cache)
export const wildwalkerLeaderboards = pgTable(
  "wildwalker_leaderboards",
  {
    id: serial("id").primaryKey(),
    scope: text("scope").notNull(), // "global", "city", "pincode", "category", "consistency", "speed"
    scopeValue: text("scope_value"), // e.g., "Bangalore" for city, "560034" for pincode
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    membershipId: integer("membership_id")
      .notNull()
      .references(() => wildwalkerMemberships.id),
    rank: integer("rank").notNull(),
    score: decimal("score", { precision: 10, scale: 2 }).notNull(), // varies by scope
    displayName: text("display_name"),
    profilePhoto: text("profile_photo"),
    categoryName: text("category_name"),
    categoryBadge: text("category_badge"),
    city: text("city"),
    area: text("area"),
    streakDays: integer("streak_days"),
    totalDistanceKm: decimal("total_distance_km", { precision: 10, scale: 2 }),
    totalWalks: integer("total_walks"),
    avgSpeedKmh: decimal("avg_speed_kmh", { precision: 5, scale: 2 }),
    completionRate: decimal("completion_rate", { precision: 5, scale: 2 }),
    updatedAt: timestamp("updated_at").defaultNow(),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    scopeIdx: index("wildwalker_leaderboards_scope_idx").on(table.scope),
    scopeValueIdx: index("wildwalker_leaderboards_scope_value_idx").on(
      table.scopeValue,
    ),
    scopeRankIdx: index("wildwalker_leaderboards_scope_rank_idx").on(
      table.scope,
      table.rank,
    ),
    userIdIdx: index("wildwalker_leaderboards_user_id_idx").on(table.userId),
  }),
);

export const insertWildwalkerLeaderboardSchema = createInsertSchema(
  wildwalkerLeaderboards,
).omit({
  id: true,
  createdAt: true,
});

export type InsertWildwalkerLeaderboard = z.infer<
  typeof insertWildwalkerLeaderboardSchema
>;
export type WildwalkerLeaderboard = typeof wildwalkerLeaderboards.$inferSelect;

// WildWalkers Milestones table (Achievement badges definitions)
export const wildwalkerMilestones = pgTable(
  "wildwalker_milestones",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull().unique(), // "First Walk", "Week Warrior", "Month Master"
    category: text("category").notNull(), // "streak", "distance", "speed", "community"
    description: text("description").notNull(), // "Complete your first walk"
    criteria: text("criteria").notNull(), // { type: "streak", value: 7, comparator: ">=" }
    badgeIcon: text("badge_icon").notNull(), // emoji or image URL
    badgeColor: text("badge_color"),
    bePointsReward: integer("be_points_reward").notNull().default(0),
    rarity: text("rarity").notNull(), // "common", "rare", "epic", "legendary"
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    categoryIdx: index("wildwalker_milestones_category_idx").on(table.category),
    rarityIdx: index("wildwalker_milestones_rarity_idx").on(table.rarity),
  }),
);

export const insertWildwalkerMilestoneSchema = createInsertSchema(
  wildwalkerMilestones,
).omit({
  id: true,
  createdAt: true,
});

export type InsertWildwalkerMilestone = z.infer<
  typeof insertWildwalkerMilestoneSchema
>;
export type WildwalkerMilestone = typeof wildwalkerMilestones.$inferSelect;

// WildWalkers Milestone Progress table (User progress toward milestones)
export const wildwalkerMilestoneProgress = pgTable(
  "wildwalker_milestone_progress",
  {
    id: serial("id").primaryKey(),
    membershipId: integer("membership_id")
      .notNull()
      .references(() => wildwalkerMemberships.id),
    milestoneId: integer("milestone_id")
      .notNull()
      .references(() => wildwalkerMilestones.id),
    progress: decimal("progress", { precision: 10, scale: 2 })
      .notNull()
      .default("0"), // current progress
    targetValue: decimal("target_value", { precision: 10, scale: 2 }).notNull(), // goal value
    isCompleted: boolean("is_completed").notNull().default(false),
    unlockedAt: timestamp("unlocked_at"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    membershipIdIdx: index(
      "wildwalker_milestone_progress_membership_id_idx",
    ).on(table.membershipId),
    membershipMilestoneIdx: index(
      "wildwalker_milestone_progress_unique_idx",
    ).on(table.membershipId, table.milestoneId),
    isCompletedIdx: index("wildwalker_milestone_progress_is_completed_idx").on(
      table.isCompleted,
    ),
  }),
);

export const insertWildwalkerMilestoneProgressSchema = createInsertSchema(
  wildwalkerMilestoneProgress,
).omit({
  id: true,
  createdAt: true,
});

export type InsertWildwalkerMilestoneProgress = z.infer<
  typeof insertWildwalkerMilestoneProgressSchema
>;
export type WildwalkerMilestoneProgress =
  typeof wildwalkerMilestoneProgress.$inferSelect;

// WildWalkers Challenges table (Community challenges)
export const wildwalkerChallenges = pgTable(
  "wildwalker_challenges",
  {
    id: serial("id").primaryKey(),
    title: text("title").notNull(), // "Bangalore Walks 10,000 KM This Week"
    description: text("description"),
    challengeType: text("challenge_type").notNull(), // "city", "category", "global"
    scope: text("scope").notNull(), // "city", "pincode", "category"
    scopeValue: text("scope_value"), // e.g., "Bangalore"
    targetMetric: text("target_metric").notNull(), // "total_distance", "total_participants", "avg_streak"
    targetValue: decimal("target_value", { precision: 10, scale: 2 }).notNull(),
    currentValue: decimal("current_value", { precision: 10, scale: 2 })
      .notNull()
      .default("0"),
    rewardType: text("reward_type"), // "bepoints", "badge", "partner_reward"
    rewardDetails: text("reward_details"),
    startDate: timestamp("start_date").notNull(),
    endDate: timestamp("end_date").notNull(),
    status: text("status").notNull().default("upcoming"), // "upcoming", "active", "completed", "failed"
    participantCount: integer("participant_count").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    statusIdx: index("wildwalker_challenges_status_idx").on(table.status),
    scopeIdx: index("wildwalker_challenges_scope_idx").on(
      table.scope,
      table.scopeValue,
    ),
    endDateIdx: index("wildwalker_challenges_end_date_idx").on(table.endDate),
  }),
);

export const insertWildwalkerChallengeSchema = createInsertSchema(
  wildwalkerChallenges,
).omit({
  id: true,
  createdAt: true,
});

export type InsertWildwalkerChallenge = z.infer<
  typeof insertWildwalkerChallengeSchema
>;
export type WildwalkerChallenge = typeof wildwalkerChallenges.$inferSelect;

// WildWalkers Challenge Participants table (Track individual contributions)
export const wildwalkerChallengeParticipants = pgTable(
  "wildwalker_challenge_participants",
  {
    id: serial("id").primaryKey(),
    challengeId: integer("challenge_id")
      .notNull()
      .references(() => wildwalkerChallenges.id),
    membershipId: integer("membership_id")
      .notNull()
      .references(() => wildwalkerMemberships.id),
    contribution: decimal("contribution", { precision: 10, scale: 2 })
      .notNull()
      .default("0"), // km walked toward challenge
    joinedAt: timestamp("joined_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    challengeIdIdx: index(
      "wildwalker_challenge_participants_challenge_id_idx",
    ).on(table.challengeId),
    uniqueParticipantIdx: index(
      "wildwalker_challenge_participants_unique_idx",
    ).on(table.challengeId, table.membershipId),
  }),
);

export const insertWildwalkerChallengeParticipantSchema = createInsertSchema(
  wildwalkerChallengeParticipants,
).omit({
  id: true,
  joinedAt: true,
  updatedAt: true,
});

export type InsertWildwalkerChallengeParticipant = z.infer<
  typeof insertWildwalkerChallengeParticipantSchema
>;
export type WildwalkerChallengeParticipant =
  typeof wildwalkerChallengeParticipants.$inferSelect;

// ─── Studio Member Integration (befiter.store) ───────────────────────────────

export const memberProfiles = pgTable("member_profiles", {
  clientId: text("client_id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  source: text("source").notNull().default("befiter.store"),
  name: text("name").notNull(),
  email: text("email"),
  phone: text("phone"),
  profilePhoto: text("profile_photo"),
  gender: text("gender"),
  dateOfBirth: text("date_of_birth"),
  age: integer("age"),
  bloodGroup: text("blood_group"),
  height: text("height"),
  weight: text("weight"),
  bmi: text("bmi"),
  occupation: text("occupation"),
  maritalStatus: text("marital_status"),
  city: text("city"),
  state: text("state"),
  country: text("country"),
  healthConditions: text("health_conditions"),
  injuries: text("injuries"),
  befiterStoreToken: text("befiter_store_token"),
  seededAt: timestamp("seeded_at").defaultNow(),
  membershipsCache: text("memberships_cache"),
  membershipsSyncedAt: timestamp("memberships_synced_at"),
  lastCheckinAt: timestamp("last_checkin_at", { withTimezone: true }),
  lastIdentityEventAt: timestamp("last_identity_event_at", {
    withTimezone: true,
  }),
});

export type MemberProfile = typeof memberProfiles.$inferSelect;
export type InsertMemberProfile = typeof memberProfiles.$inferInsert;

export const memberSessions = pgTable("member_sessions", {
  id: serial("id").primaryKey(),
  sessionToken: text("session_token").notNull().unique(),
  clientId: text("client_id")
    .notNull()
    .references(() => memberProfiles.clientId),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export type MemberSession = typeof memberSessions.$inferSelect;
export type InsertMemberSession = typeof memberSessions.$inferInsert;

// Durable Store pause intents let Social safely retry after a timeout or restart.
export const freezeActionIntents = pgTable(
  "freeze_action_intents",
  {
    idempotencyKey: text("idempotency_key").primaryKey(),
    userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    befiterId: text("befiter_id").notNull(),
    serviceAccessId: text("service_access_id").notNull(),
    action: text("action").notNull(), // freeze | unfreeze
    requestBody: text("request_body").notNull(),
    requestPayload: jsonb("request_payload").notNull().$type<Record<string, unknown>>(),
    status: text("status").notNull().default("pending"), // pending | confirmed | rejected
    lastStatusCode: integer("last_status_code"),
    lastResponse: jsonb("last_response"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byUserService: index("freeze_action_intents_user_service_idx").on(t.userId, t.serviceAccessId),
    onePendingPerService: uniqueIndex("freeze_action_intents_one_pending_idx")
      .on(t.userId, t.serviceAccessId)
      .where(sql`${t.status} = 'pending'`),
  }),
);

export type FreezeActionIntent = typeof freezeActionIntents.$inferSelect;

// ─── Webhook Events (Befiter Ecosystem Master Contract v1.0) ────────────────
// Idempotency + audit log for every inbound webhook on every channel.
// See attached_assets/Pasted-Befiter-Ecosystem-Master-Webhook-Integration-Contract... §6.

export const webhookEvents = pgTable(
  "webhook_events",
  {
    eventId: text("event_id").primaryKey(),
    eventType: text("event_type").notNull(),
    source: text("source").notNull(), // befiter-store | befiter-id | befiter-com
    befiterId: text("befiter_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    rawPayload: jsonb("raw_payload").notNull(),
    status: text("status").notNull().default("received"), // received | processed | failed | dead
    retryCount: integer("retry_count").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => ({
    byStatusReceivedAt: index("webhook_events_status_received_at_idx").on(
      t.status,
      t.receivedAt,
    ),
    bySource: index("webhook_events_source_idx").on(t.source),
  }),
);

export type WebhookEvent = typeof webhookEvents.$inferSelect;
export type InsertWebhookEvent = typeof webhookEvents.$inferInsert;

export const verifiedIdentitySyncJobs = pgTable(
  "verified_identity_sync_jobs",
  {
    userId: integer("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("pending"),
    retryCount: integer("retry_count").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    userUpdatedAtSnapshot: timestamp("user_updated_at_snapshot", { withTimezone: true }),
    profileUpdatedAtSnapshot: timestamp("profile_updated_at_snapshot", { withTimezone: true }),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    leaseOwner: uuid("lease_owner"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byStatusNextAttempt: index("verified_identity_sync_jobs_status_next_idx").on(
      t.status,
      t.nextAttemptAt,
    ),
  }),
);
export type VerifiedIdentitySyncJob = typeof verifiedIdentitySyncJobs.$inferSelect;

// ─── Webhook Domain Mirror Tables (Contract §13) ────────────────────────────
// Local mirror of state owned by befiter.store. Updated by webhook dispatcher
// in an out-of-order tolerant, idempotent way (see server/webhooks/handlers).

export const memberMemberships = pgTable(
  "member_memberships",
  {
    membershipId: text("membership_id").primaryKey(),
    befiterId: text("befiter_id").notNull(),
    studioId: text("studio_id"),
    studioName: text("studio_name"),
    branchId: text("branch_id"),
    brandName: text("brand_name"),
    planId: text("plan_id"),
    planName: text("plan_name"),
    startDate: text("start_date"),
    endDate: text("end_date"),
    price: integer("price"),
    currency: text("currency"),
    paymentStatus: text("payment_status"),
    status: text("status").notNull().default("active"), // active | cancelled | expired
    isFrozen: boolean("is_frozen").notNull().default(false),
    cancellationReason: text("cancellation_reason"),
    effectiveDate: text("effective_date"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    byBefiterId: index("member_memberships_befiter_id_idx").on(t.befiterId),
  }),
);

export type MemberMembership = typeof memberMemberships.$inferSelect;
export type InsertMemberMembership = typeof memberMemberships.$inferInsert;

export const memberFreezes = pgTable(
  "member_freezes",
  {
    freezeId: text("freeze_id").primaryKey(),
    membershipId: text("membership_id").notNull(),
    befiterId: text("befiter_id").notNull(),
    freezeStartDate: text("freeze_start_date"),
    freezeEndDate: text("freeze_end_date"),
    daysFrozen: integer("days_frozen"),
    reason: text("reason"),
    actualEndDate: text("actual_end_date"),
    daysUsed: integer("days_used"),
    status: text("status").notNull().default("active"), // active | removed
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    byMembership: index("member_freezes_membership_id_idx").on(t.membershipId),
    byBefiterId: index("member_freezes_befiter_id_idx").on(t.befiterId),
  }),
);

export type MemberFreeze = typeof memberFreezes.$inferSelect;
export type InsertMemberFreeze = typeof memberFreezes.$inferInsert;

export const memberBookings = pgTable(
  "member_bookings",
  {
    bookingId: text("booking_id").primaryKey(),
    befiterId: text("befiter_id").notNull(),
    membershipId: text("membership_id"),
    studioId: text("studio_id"),
    classId: text("class_id"),
    className: text("class_name"),
    instructor: text("instructor"),
    slotStart: timestamp("slot_start", { withTimezone: true }),
    slotEnd: timestamp("slot_end", { withTimezone: true }),
    bookedBy: text("booked_by"), // store | com
    sessionType: text("session_type"), // general | group_class | pt | event
    status: text("status").notNull().default("booked"), // booked | cancelled | rescheduled | attended | no_show
    cancelReason: text("cancel_reason"),
    cancelledBy: text("cancelled_by"), // member | staff | null
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    attendedAt: timestamp("attended_at", { withTimezone: true }),
    lateMinutes: integer("late_minutes"),
    waitlistPosition: integer("waitlist_position"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    byBefiterId: index("member_bookings_befiter_id_idx").on(t.befiterId),
    bySlotStart: index("member_bookings_slot_start_idx").on(t.slotStart),
  }),
);

export type MemberBooking = typeof memberBookings.$inferSelect;
export type InsertMemberBooking = typeof memberBookings.$inferInsert;

// Append-only event log for attendance + check-ins (contract §13).
// One row per webhook eventId — guarantees idempotency by unique constraint.
export const memberEvents = pgTable(
  "member_events",
  {
    id: serial("id").primaryKey(),
    eventId: text("event_id").notNull().unique(),
    befiterId: text("befiter_id"),
    eventType: text("event_type").notNull(),
    studioId: text("studio_id"),
    bookingId: text("booking_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    byBefiterOccurred: index("member_events_befiter_occurred_idx").on(
      t.befiterId,
      t.occurredAt,
    ),
    byType: index("member_events_type_idx").on(t.eventType),
  }),
);

export type MemberEvent = typeof memberEvents.$inferSelect;
export type InsertMemberEvent = typeof memberEvents.$inferInsert;

// Outbound webhook queue (com → store / com → id) per contract §5/§15.
// One row per event we attempt to publish. Stays as 'pending' until either
// successfully delivered (→ 'delivered'), terminally rejected (→ 'dead'),
// or exhausted retry attempts (→ 'dead'). 'failed' is reserved for transient
// errors awaiting next attempt.
export const webhookOutbox = pgTable(
  "webhook_outbox",
  {
    eventId: text("event_id").primaryKey(),
    targetUrl: text("target_url").notNull(),
    eventType: text("event_type").notNull(),
    source: text("source").notNull().default("befiter-com"),
    befiterId: text("befiter_id"),
    // Stable dedup key: e.g. "booking.created:bkg_com_01HX..." — prevents
    // double-enqueue from retried API calls. Nullable for non-keyed events.
    dedupKey: text("dedup_key"),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("pending"), // pending | in_flight | delivered | failed | dead
    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastStatusCode: integer("last_status_code"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (t) => ({
    byStatusNext: index("webhook_outbox_status_next_idx").on(
      t.status,
      t.nextAttemptAt,
    ),
    byDedupKey: uniqueIndex("webhook_outbox_dedup_key_uq").on(t.dedupKey),
  }),
);

export type WebhookOutbox = typeof webhookOutbox.$inferSelect;
export type InsertWebhookOutbox = typeof webhookOutbox.$inferInsert;

export const termsAgreements = pgTable(
  "terms_agreements",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    termsVersion: text("terms_version").notNull(),
    agreedAt: timestamp("agreed_at").defaultNow().notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    pdfData: text("pdf_data"),
    signatureName: text("signature_name"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("terms_agreements_user_id_idx").on(table.userId),
  }),
);

export type TermsAgreement = typeof termsAgreements.$inferSelect;
export type InsertTermsAgreement = typeof termsAgreements.$inferInsert;

// ─── Health & Body Composition ───────────────────────────────────────────────

export const bodyCompositionEntries = pgTable(
  "body_composition_entries",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    recordedAt: timestamp("recorded_at").notNull(),
    weight: decimal("weight", { precision: 5, scale: 1 }), // body weight kg
    bfm: decimal("bfm", { precision: 5, scale: 2 }), // body fat mass kg
    pbf: decimal("pbf", { precision: 5, scale: 2 }), // % body fat
    smm: decimal("smm", { precision: 5, scale: 2 }), // skeletal muscle mass kg
    tbw: decimal("tbw", { precision: 5, scale: 2 }), // total body water L
    dryLeanMass: decimal("dry_lean_mass", { precision: 5, scale: 2 }),
    visceralFatLevel: decimal("visceral_fat_level", { precision: 4, scale: 1 }), // 1.0–20.0
    bmr: integer("bmr"), // kcal/day
    ffm: decimal("ffm", { precision: 5, scale: 2 }), // fat-free mass kg
    ffmi: decimal("ffmi", { precision: 5, scale: 2 }), // fat-free mass index
    notes: text("notes"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("body_comp_user_id_idx").on(table.userId),
  }),
);

export type BodyCompositionEntry = typeof bodyCompositionEntries.$inferSelect;
export type InsertBodyCompositionEntry =
  typeof bodyCompositionEntries.$inferInsert;

export const userHealthGoals = pgTable(
  "user_health_goals",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    status: text("status").notNull().default("active"), // generating/active/diet_failed/completed/paused
    goalType: text("goal_type").notNull(), // weight_loss/muscle_gain/recomposition/maintain/athletic/strength/flexibility/general
    motivation: text("motivation"),
    fitnessLevel: text("fitness_level"), // beginner/intermediate/advanced
    currentActivityLevel: text("current_activity_level"),
    priorTraining: text("prior_training"),
    workoutLocation: text("workout_location"), // gym/home_equipment/home_bodyweight/outdoor/mixed
    equipment: text("equipment").array(),
    workoutDaysPerWeek: integer("workout_days_per_week"),
    sessionDurationMins: integer("session_duration_mins"),
    preferredWorkoutTime: text("preferred_workout_time"),
    injuries: text("injuries").array(),
    medicalConditions: text("medical_conditions").array(),
    recentSurgery: boolean("recent_surgery").default(false),
    dietType: text("diet_type"),
    foodAllergies: text("food_allergies").array(),
    mealsPerDay: integer("meals_per_day"),
    eatingWindow: text("eating_window"),
    supplements: text("supplements").array(),
    targetWeight: decimal("target_weight", { precision: 5, scale: 1 }),
    timelineWeeks: integer("timeline_weeks"),
    targetDate: timestamp("target_date"),
    upcomingEvent: text("upcoming_event"),
    startWeight: decimal("start_weight", { precision: 5, scale: 1 }),
    startBfPercent: decimal("start_bf_percent", { precision: 5, scale: 2 }),
    startSmm: decimal("start_smm", { precision: 5, scale: 2 }),
    startDate: timestamp("start_date").defaultNow(),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("health_goals_user_id_idx").on(table.userId),
  }),
);

export type UserHealthGoal = typeof userHealthGoals.$inferSelect;
export type InsertUserHealthGoal = typeof userHealthGoals.$inferInsert;

// No provider credentials or signed video URLs are stored in this ledger.
export const workoutProviderUsage = pgTable("workout_provider_usage", {
  id: text("id").primaryKey(),
  userId: integer("user_id").references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  status: text("status").notNull(),
  seconds: integer("seconds").notNull().default(0),
  details: jsonb("details"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp("completed_at", { withTimezone: true }),
}, (table) => ({
  memberUsageIdx: index("workout_provider_usage_member_idx").on(table.userId, table.kind, table.createdAt),
  providerUsageIdx: index("workout_provider_usage_kind_idx").on(table.kind, table.createdAt),
}));

export const userGeneratedPlans = pgTable(
  "user_generated_plans",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    goalId: integer("goal_id")
      .notNull()
      .references(() => userHealthGoals.id),
    generatedAt: timestamp("generated_at").defaultNow(),
    caloriesPerDay: integer("calories_per_day"),
    proteinG: integer("protein_g"),
    carbsG: integer("carbs_g"),
    fatsG: integer("fats_g"),
    fiberG: integer("fiber_g"),
    waterLitres: decimal("water_litres", { precision: 4, scale: 1 }),
    workoutFrequency: integer("workout_frequency"),
    sessionDurationMins: integer("session_duration_mins"),
    weeklyWorkoutPlan: text("weekly_workout_plan"), // JSON
    dailyDietPlan: text("daily_diet_plan"), // JSON (deprecated, kept for compat)
    weeklyDietPlan: text("weekly_diet_plan"), // JSON — 7-day meal plan array
    keyInsights: text("key_insights"), // JSON array of strings
    version: integer("version").default(1),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("gen_plans_user_id_idx").on(table.userId),
    goalIdIdx: index("gen_plans_goal_id_idx").on(table.goalId),
  }),
);

export type UserGeneratedPlan = typeof userGeneratedPlans.$inferSelect;
export type InsertUserGeneratedPlan = typeof userGeneratedPlans.$inferInsert;

export const zoneNutritionPlans = pgTable(
  "zone_nutrition_plans",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .unique()
      .references(() => users.id),
    goal: text("goal").notNull(),
    dietType: text("diet_type").notNull(),
    calories: integer("calories").notNull(),
    restrictions: text("restrictions"),
    mealsPerDay: integer("meals_per_day").notNull(),
    planJson: text("plan_json").notNull(),
    generatedAt: timestamp("generated_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    activePlanIdx: index("zone_nutrition_plans_expires_at_idx").on(
      table.expiresAt,
    ),
  }),
);

export type ZoneNutritionPlan = typeof zoneNutritionPlans.$inferSelect;

// ─────────────────────────────────────────────────────────────────────────────
// Daily Challenges — rotating motivational challenges (one per user per day)
// ─────────────────────────────────────────────────────────────────────────────

export const challengeTemplates = pgTable("challenge_templates", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(), // for idempotent seeding
  title: text("title").notNull(),
  description: text("description").notNull(),
  category: text("category").notNull(), // steps, workout, mindfulness, nutrition, hydration
  targetValue: integer("target_value").notNull(),
  unit: text("unit").notNull(), // steps, reps, minutes, glasses, meals, sessions
  bePointsReward: integer("be_points_reward").notNull().default(25),
  difficulty: text("difficulty").notNull().default("easy"), // easy, medium, hard
  icon: text("icon").notNull().default("Target"), // lucide icon name
  caloriesBurned: integer("calories_burned").notNull().default(0), // approx kcal awarded on completion
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertChallengeTemplateSchema = createInsertSchema(
  challengeTemplates,
).omit({
  id: true,
  createdAt: true,
});
export type InsertChallengeTemplate = z.infer<
  typeof insertChallengeTemplateSchema
>;
export type ChallengeTemplate = typeof challengeTemplates.$inferSelect;

export const userDailyChallenges = pgTable(
  "user_daily_challenges",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    challengeDate: text("challenge_date").notNull(), // YYYY-MM-DD client local
    templateId: integer("template_id")
      .notNull()
      .references(() => challengeTemplates.id),
    status: text("status").notNull().default("pending"), // pending, accepted, declined, completed, expired
    currentValue: integer("current_value").notNull().default(0),
    bePointsAwarded: integer("be_points_awarded").notNull().default(0),
    acceptedAt: timestamp("accepted_at"),
    completedAt: timestamp("completed_at"),
    dismissedAt: timestamp("dismissed_at"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    // One challenge per user per day — also serves as the index for lookups.
    userDateUnique: uniqueIndex("user_daily_challenges_user_date_unique").on(
      table.userId,
      table.challengeDate,
    ),
  }),
);

export const insertUserDailyChallengeSchema = createInsertSchema(
  userDailyChallenges,
).omit({
  id: true,
  createdAt: true,
});
export type InsertUserDailyChallenge = z.infer<
  typeof insertUserDailyChallengeSchema
>;
export type UserDailyChallenge = typeof userDailyChallenges.$inferSelect;

// ---- Push notifications ----
// One row per browser/device. `endpoint` is unique across the table.
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userIdIdx: index("push_subscriptions_user_id_idx").on(table.userId),
  }),
);

export const insertPushSubscriptionSchema = createInsertSchema(
  pushSubscriptions,
).omit({
  id: true,
  createdAt: true,
});
export type InsertPushSubscription = z.infer<
  typeof insertPushSubscriptionSchema
>;
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;

// Native push endpoints use FCM tokens on Android and APNs tokens on iOS.
// Kept separate from browser Web Push subscriptions because their credentials
// and delivery protocols are different.
export const nativePushTokens = pgTable(
  "native_push_tokens",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    token: text("token").notNull().unique(),
    platform: text("platform").notNull(), // android | ios
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    userIdIdx: index("native_push_tokens_user_id_idx").on(table.userId),
  }),
);

export type NativePushToken = typeof nativePushTokens.$inferSelect;

// Audit/dedup log — one row per (user, kind, day). Unique index gives us free
// "send at most once per day" semantics via onConflictDoNothing.
export const pushSendLog = pgTable(
  "push_send_log",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").notNull(), // streak_risk | comeback | milestone | friend_challenge | test
    sentDate: text("sent_date").notNull(), // YYYY-MM-DD in the member's notification timezone
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    uniq: uniqueIndex("push_send_log_user_kind_date").on(
      table.userId,
      table.kind,
      table.sentDate,
    ),
  }),
);

// Delivery ledger for cross-platform deduplication and daily notification caps.
// This is separate from the in-app notification center: suppressing a push never
// removes or changes the user's in-app notification.
export const pushDeliveryLog = pgTable(
  "push_delivery_log",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id").notNull().references(() => users.id),
    kind: text("kind").notNull(),
    category: text("category").notNull(),
    eventKey: text("event_key"),
    status: text("status").notNull().default("sending"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    sentAt: timestamp("sent_at"),
  },
  (table) => ({
    userSentAtIdx: index("push_delivery_log_user_sent_at_idx").on(table.userId, table.sentAt),
    eventUniq: uniqueIndex("push_delivery_log_user_event_key_uq").on(table.userId, table.eventKey),
  }),
);

// ─── BeFiter Coins (rewards system) ──────────────────────────────────────────

// Catalog of "earn" rules — admin-editable. Each row defines how many coins
// a given action is worth. Look up by `actionKey`.
export const coinRules = pgTable("coin_rules", {
  id: serial("id").primaryKey(),
  actionKey: text("action_key").notNull().unique(), // e.g. "daily_checkin", "streak_7", "challenge_complete"
  label: text("label").notNull(), // Human label shown on Earn page
  description: text("description"), // Short helper text
  coins: integer("coins").notNull().default(0),
  category: text("category").notNull().default("activity"), // activity | streak | booking | challenge | wildwalker | referral | profile
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertCoinRuleSchema = createInsertSchema(coinRules).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertCoinRule = z.infer<typeof insertCoinRuleSchema>;
export type CoinRule = typeof coinRules.$inferSelect;

// Append-only ledger of every coin movement. Balance = SUM(amount) per user.
// `referenceId` + `actionKey` together gives us idempotency: re-awarding the
// same (user, action, reference) is a no-op via the unique index.
export const coinTransactions = pgTable(
  "coin_transactions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    amount: integer("amount").notNull(), // positive = earn, negative = spend
    actionKey: text("action_key").notNull(),
    referenceId: text("reference_id"), // null for actions with no reference (e.g. daily checkin keyed by date in actionKey)
    description: text("description"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => ({
    userIdx: index("coin_tx_user_idx").on(table.userId),
    uniqEarn: uniqueIndex("coin_tx_user_action_ref_idx").on(
      table.userId,
      table.actionKey,
      table.referenceId,
    ),
  }),
);

export const insertCoinTransactionSchema = createInsertSchema(
  coinTransactions,
).omit({
  id: true,
  createdAt: true,
});
export type InsertCoinTransaction = z.infer<typeof insertCoinTransactionSchema>;
export type CoinTransaction = typeof coinTransactions.$inferSelect;

// Reward catalog — admin-editable.
export const rewards = pgTable(
  "rewards",
  {
    id: serial("id").primaryKey(),
    title: text("title").notNull(),
    description: text("description"),
    imageUrl: text("image_url"),
    cost: integer("cost").notNull(), // coins required
    rewardType: text("reward_type").notNull().default("coupon"), // coupon | session | merch | membership | partner_perk
    partnerName: text("partner_name"),
    termsText: text("terms_text"),
    stock: integer("stock"), // null = unlimited
    active: boolean("active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => ({
    activeIdx: index("rewards_active_idx").on(table.active),
  }),
);

export const insertRewardSchema = createInsertSchema(rewards).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertReward = z.infer<typeof insertRewardSchema>;
export type Reward = typeof rewards.$inferSelect;

// User redemptions — each row is one coupon issued to a user.
export const rewardRedemptions = pgTable(
  "reward_redemptions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id),
    rewardId: integer("reward_id")
      .notNull()
      .references(() => rewards.id),
    couponCode: text("coupon_code").notNull().unique(),
    coinsSpent: integer("coins_spent").notNull(),
    status: text("status").notNull().default("active"), // active | used | expired | cancelled
    redeemedAt: timestamp("redeemed_at").defaultNow().notNull(),
    usedAt: timestamp("used_at"),
    expiresAt: timestamp("expires_at"),
  },
  (table) => ({
    userIdx: index("reward_redemptions_user_idx").on(table.userId),
    statusIdx: index("reward_redemptions_status_idx").on(table.status),
  }),
);

export const insertRewardRedemptionSchema = createInsertSchema(
  rewardRedemptions,
).omit({
  id: true,
  redeemedAt: true,
});
export type InsertRewardRedemption = z.infer<
  typeof insertRewardRedemptionSchema
>;
export type RewardRedemption = typeof rewardRedemptions.$inferSelect;

// ── Nutrition Log ─────────────────────────────────────────────────────────────
export const nutritionLog = pgTable("nutrition_log", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  foodName: text("food_name").notNull(),
  quantity: numeric("quantity").notNull(),
  unit: text("unit").notNull().default("g"),
  calories: integer("calories").notNull(),
  protein: numeric("protein").notNull().default("0"),
  carbs: numeric("carbs").notNull().default("0"),
  fats: numeric("fats").notNull().default("0"),
  fiber: numeric("fiber"),
  mealType: text("meal_type").notNull(),
  loggedAt: timestamp("logged_at").defaultNow().notNull(),
  loggedDate: text("logged_date").notNull(),
});

export const insertNutritionLogSchema = createInsertSchema(nutritionLog).omit({
  id: true,
  loggedAt: true,
});
export type InsertNutritionLog = z.infer<typeof insertNutritionLogSchema>;
export type NutritionLog = typeof nutritionLog.$inferSelect;

// Runtime key-value config table
export const appConfig = pgTable("app_config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertAppConfigSchema = createInsertSchema(appConfig);
export type AppConfig = typeof appConfig.$inferSelect;
export type InsertAppConfig = z.infer<typeof insertAppConfigSchema>;

// Studio/brand info cache — resolved brand name for each studioId (no hardcode)
export const studioInfoCache = pgTable("studio_info_cache", {
  studioId: text("studio_id").primaryKey(),
  brandName: text("brand_name").notNull(),
  brandLogoUrl: text("brand_logo_url"),
  brandPrimaryColor: text("brand_primary_color"),
  fetchedFrom: text("fetched_from").notNull().default("admin_seeded"), // admin_seeded | s2s | heuristic
  updatedAt: timestamp("updated_at").defaultNow(),
});
export const insertStudioInfoCacheSchema = createInsertSchema(studioInfoCache);
export type StudioInfoCache = typeof studioInfoCache.$inferSelect;
export type InsertStudioInfoCache = z.infer<typeof insertStudioInfoCacheSchema>;

// CRM conversation admin assignments (shared inbox: which admins have visibility/ownership)
export const conversationAdminAssignments = pgTable(
  "conversation_admin_assignments",
  {
    id: serial("id").primaryKey(),
    conversationId: integer("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    adminUserId: integer("admin_user_id")
      .notNull()
      .references(() => users.id),
    adminUserRowId: integer("admin_user_row_id").references(
      () => adminUsers.id,
    ),
    role: text("role").notNull().default("assignee"), // owner | assignee | observer
    brandStudioId: text("brand_studio_id"),
    branchId: text("branch_id"),
    assignedByAdminId: integer("assigned_by_admin_id").references(
      () => users.id,
    ),
    assignedAt: timestamp("assigned_at").defaultNow(),
    isActive: boolean("is_active").notNull().default(true),
    lastReadAt: timestamp("last_read_at"),
  },
  (t) => ({
    byConvoAdminActive: uniqueIndex("ux_assignments_convo_admin_active")
      .on(t.conversationId, t.adminUserId, t.isActive)
      .where(sql`is_active = true`),
    byAdminActive: index("ix_assignments_admin_active").on(
      t.adminUserId,
      t.isActive,
    ),
    byAdminScope: index("ix_assignments_admin_scope").on(
      t.adminUserId,
      t.brandStudioId,
      t.branchId,
    ),
    byConversation: index("ix_assignments_conversation").on(t.conversationId),
  }),
);
export const insertConversationAdminAssignmentSchema = createInsertSchema(
  conversationAdminAssignments,
).omit({
  id: true,
  assignedAt: true,
});
export type ConversationAdminAssignment =
  typeof conversationAdminAssignments.$inferSelect;
export type InsertConversationAdminAssignment = z.infer<
  typeof insertConversationAdminAssignmentSchema
>;

// ─── BeFiter.store Business Chat types ────────────────────────────────────
// Fetched live via S2S proxy — NOT stored in the local database

export type BusinessConversation = {
  id: string;
  brandId: string;
  branchId: string;
  branchCode?: string | null;
  brandName: string;
  branchName: string;
  brandLogoUrl?: string | null;
  status: "active" | "request"; // request = expired membership; conversation remains replyable
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  unreadCountMember: number;
};

export type BusinessMessage = {
  id: string;
  conversationId: string;
  senderType: "crm" | "member";
  content: string;
  messageType: "text";
  status: "sent" | "read";
  readAt: string | null;
  createdAt: string;
};

export type BusinessUnreadCount = {
  count: number;
};
