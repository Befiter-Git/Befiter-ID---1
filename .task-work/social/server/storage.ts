import {
  users,
  events,
  eventBookings,
  userSessions,
  activeUserProfiles,
  professionalProfiles,
  venueOwnerProfiles,
  sellerProfiles,
  activities,
  streaks,
  friendships,
  notifications,
  conversations,
  messages,
  userSettings,
  aiCoachMessages,
  newsletterSubscribers,
  loginOtps,
  nutritionLog,
  wildwalkerCategories,
  wildwalkerLocations,
  wildwalkerMemberships,
  wildwalkerSessions,
  wildwalkerTrackpoints,
  wildwalkerCaloriesBurn,
  wildwalkerPartners,
  wildwalkerRewards,
  wildwalkerLeaderboards,
  wildwalkerMilestones,
  wildwalkerMilestoneProgress,
  wildwalkerChallenges,
  wildwalkerChallengeParticipants,
  communities,
  communityMembers,
  communityMessages,
  communityPolls,
  communityInvites,
  communityHubs,
  communityHubMembers,
  buddyConnectRequests,
  workoutPosts,
  memberProfiles,
  challengeTemplates,
  userDailyChallenges,
  type ChallengeTemplate,
  type UserDailyChallenge,
  type InsertUserDailyChallenge,
  type CommunityHub,
  type InsertCommunityHub,
  type CommunityHubMember,
  type InsertCommunityHubMember,
  type Community,
  type InsertCommunity,
  type CommunityMember,
  type InsertCommunityMember,
  type CommunityMessage,
  type InsertCommunityMessage,
  type CommunityPoll,
  type InsertCommunityPoll,
  type CommunityInvite,
  type InsertCommunityInvite,
  type User,
  type InsertUser,
  type Event,
  type InsertEvent,
  type EventBooking,
  type InsertEventBooking,
  type UserSession,
  type InsertUserSession,
  type ActiveUserProfile,
  type InsertActiveUserProfile,
  type ProfessionalProfile,
  type InsertProfessionalProfile,
  type VenueOwnerProfile,
  type InsertVenueOwnerProfile,
  type SellerProfile,
  type InsertSellerProfile,
  type Activity,
  type InsertActivity,
  type Streak,
  type InsertStreak,
  type Friendship,
  type InsertFriendship,
  type Notification,
  type InsertNotification,
  type Message,
  type InsertMessage,
  type Conversation,
  type InsertConversation,
  type EnrichedUserProfile,
  type EnrichedConversation,
  type UserSettings,
  type InsertUserSettings,
  type AiCoachMessage,
  type InsertAiCoachMessage,
  type NewsletterSubscriber,
  type InsertNewsletterSubscriber,
  type LoginOtp,
  type WildwalkerCategory,
  type InsertWildwalkerCategory,
  type WildwalkerLocation,
  type InsertWildwalkerLocation,
  type WildwalkerMembership,
  type InsertWildwalkerMembership,
  type WildwalkerSession,
  type InsertWildwalkerSession,
  type WildwalkerTrackpoint,
  type InsertWildwalkerTrackpoint,
  type WildwalkerCaloriesBurn,
  type InsertWildwalkerCaloriesBurn,
  type WildwalkerPartner,
  type InsertWildwalkerPartner,
  type WildwalkerReward,
  type InsertWildwalkerReward,
  type WildwalkerLeaderboard,
  type InsertWildwalkerLeaderboard,
  type WildwalkerMilestone,
  type InsertWildwalkerMilestone,
  type WildwalkerMilestoneProgress,
  type InsertWildwalkerMilestoneProgress,
  type WildwalkerChallenge,
  type InsertWildwalkerChallenge,
  type WildwalkerChallengeParticipant,
  type InsertWildwalkerChallengeParticipant,
  type BuddyConnectRequest,
  type InsertBuddyConnectRequest,
  type WorkoutPost,
  type InsertWorkoutPost,
  adminUsers, // Imported adminUsers schema
  type NutritionLog,
  type InsertNutritionLog,
  memberMemberships,
  type MemberMembership,
  appConfig,
  type AppConfig,
  studioInfoCache,
  type StudioInfoCache,
  conversationAdminAssignments,
  type ConversationAdminAssignment,
  type InsertConversationAdminAssignment,
} from "@shared/schema";
import {
  clearedNearbyLocationFields,
  hasFreshNearbyCoordinates,
  nearbyLocationCutoff,
  roundNearbyCoordinates,
} from "../shared/nearby-location-policy";

export type RelationshipStatus =
  | "none"
  | "friend"
  | "mutual"
  | "following"
  | "follower"
  | "pending_sent"
  | "pending_received";
import { db } from "./db";
import { hashSensitiveValue } from "./security/sessionCrypto";
import { createOtpState, evaluateOtp } from "./security/otpState";
import { or as either, desc as newestFirst } from "drizzle-orm";
import { normalizePhoneE164 } from "./befiter-id-service";
import {
  eq,
  and,
  gt,
  lt,
  gte,
  lte,
  or,
  like,
  ilike,
  asc,
  desc,
  sql,
  inArray,
  ne,
} from "drizzle-orm";
import { groupNotificationReadFilter } from "./lib/groupNotificationRead";
import { notificationInboxFilter } from "./lib/notificationInboxFilter";

// modify the interface with any CRUD methods
// you might need

export interface IStorage {
  // User methods
  getUser(id: number): Promise<User | undefined>;
  getUserByUsername(username: string): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  getUsersByPhone(phone: string): Promise<User[]>;
  createUser(user: InsertUser): Promise<User>;

  // User update methods
  updateUser(
    id: number,
    updates: Partial<InsertUser>,
  ): Promise<User | undefined>;
  setUserHasPassword(userId: number): Promise<void>;
  getUsersWithoutBefiterId(): Promise<User[]>;

  // Login OTP methods
  createLoginOtp(
    email: string,
    code: string,
    expiresAt: Date,
  ): Promise<LoginOtp>;
  getLoginOtp(email: string, code: string): Promise<LoginOtp | undefined>;
  markOtpUsed(id: number, otpToken: string): Promise<boolean>;
  getOtpByToken(otpToken: string): Promise<LoginOtp | undefined>;
  consumeOtpToken(otpToken: string): Promise<boolean>;

  // Newsletter methods
  getNewsletterSubscribers(): Promise<NewsletterSubscriber[]>;
  addNewsletterSubscriber(email: string): Promise<NewsletterSubscriber>;
  checkNewsletterSubscriber(
    email: string,
  ): Promise<NewsletterSubscriber | undefined>;

  // Session methods
  createSession(session: InsertUserSession): Promise<UserSession>;
  getSession(sessionToken: string): Promise<UserSession | undefined>;
  deleteSession(sessionToken: string): Promise<boolean>;
  deleteSessionsForUser(userId: number): Promise<number>;
  cleanExpiredSessions(): Promise<number>;

  // Profile methods
  // Active User profiles
  createActiveUserProfile(
    profile: InsertActiveUserProfile,
  ): Promise<ActiveUserProfile>;
  getActiveUserProfile(userId: number): Promise<ActiveUserProfile | undefined>;
  updateActiveUserProfile(
    userId: number,
    updates: Partial<InsertActiveUserProfile>,
  ): Promise<ActiveUserProfile | undefined>;

  // Professional profiles
  createProfessionalProfile(
    profile: InsertProfessionalProfile,
  ): Promise<ProfessionalProfile>;
  getProfessionalProfile(
    userId: number,
  ): Promise<ProfessionalProfile | undefined>;
  updateProfessionalProfile(
    userId: number,
    updates: Partial<InsertProfessionalProfile>,
  ): Promise<ProfessionalProfile | undefined>;

  // Venue Owner profiles
  createVenueOwnerProfile(
    profile: InsertVenueOwnerProfile,
  ): Promise<VenueOwnerProfile>;
  getVenueOwnerProfile(userId: number): Promise<VenueOwnerProfile | undefined>;
  updateVenueOwnerProfile(
    userId: number,
    updates: Partial<InsertVenueOwnerProfile>,
  ): Promise<VenueOwnerProfile | undefined>;

  // Seller profiles
  createSellerProfile(profile: InsertSellerProfile): Promise<SellerProfile>;
  getSellerProfile(userId: number): Promise<SellerProfile | undefined>;
  updateSellerProfile(
    userId: number,
    updates: Partial<InsertSellerProfile>,
  ): Promise<SellerProfile | undefined>;

  // Event methods
  getEvents(filters?: any): Promise<Event[]>;
  getEventById(id: number): Promise<Event | undefined>;
  createEvent(event: InsertEvent): Promise<Event>;
  updateEvent(
    id: number,
    updates: Partial<InsertEvent>,
  ): Promise<Event | undefined>;
  deleteEvent(id: number): Promise<boolean>;

  // Event booking methods
  getEventBookings(eventId: number): Promise<EventBooking[]>;
  getEventBookingById(id: number): Promise<EventBooking | undefined>;
  getUserBookings(userId: number): Promise<EventBooking[]>;
  createEventBooking(booking: InsertEventBooking): Promise<EventBooking>;
  updateEventBooking(
    id: number,
    updates: Partial<InsertEventBooking>,
  ): Promise<EventBooking | undefined>;

  // Activity methods
  createActivity(activity: InsertActivity): Promise<Activity>;
  getActivitiesByUserId(userId: number): Promise<Activity[]>;
  getActivityById(id: number): Promise<Activity | undefined>;
  getTodayActivities(userId: number): Promise<Activity[]>;
  getActivitiesInRange(
    userId: number,
    from: Date,
    to: Date,
  ): Promise<Activity[]>;

  // Streak methods
  getStreak(userId: number): Promise<Streak | undefined>;
  createStreak(streak: InsertStreak): Promise<Streak>;
  updateStreak(
    userId: number,
    updates: Partial<InsertStreak>,
  ): Promise<Streak | undefined>;

  // Friendship methods
  createFriendship(friendship: InsertFriendship): Promise<Friendship>;
  getFriendship(
    userId: number,
    friendId: number,
  ): Promise<Friendship | undefined>;
  getFriendshipById(id: number): Promise<Friendship | undefined>;
  getFriendRequests(userId: number): Promise<Friendship[]>;
  getSentRequests(userId: number): Promise<Friendship[]>;
  getFriends(userId: number): Promise<Friendship[]>;
  getFollowers(userId: number): Promise<EnrichedUserProfile[]>;
  getFollowing(userId: number): Promise<EnrichedUserProfile[]>;
  updateFriendship(
    id: number,
    updates: Partial<InsertFriendship>,
  ): Promise<Friendship | undefined>;
  deleteFriendship(id: number): Promise<boolean>;
  searchUsers(
    query: string,
    currentUserId: number,
  ): Promise<EnrichedUserProfile[]>;
  getEnrichedUserProfile(
    userId: number,
    currentUserId: number,
  ): Promise<EnrichedUserProfile | null>;

  // Notification methods
  createNotification(notification: InsertNotification): Promise<Notification>;
  getNotificationsForInbox(userId: number): Promise<Notification[]>;
  getUnreadCount(userId: number): Promise<number>;
  markAsRead(notificationId: number, userId: number): Promise<Notification | undefined>;
  markAllAsRead(userId: number): Promise<void>;

  // Message methods
  createMessage(message: InsertMessage): Promise<Message>;
  getConversationMessages(conversationId: number): Promise<Message[]>;
  markMessagesAsRead(conversationId: number, userId: number): Promise<void>;
  deleteMessage(messageId: number, userId: number): Promise<boolean>;

  // Conversation methods
  createConversation(conversation: InsertConversation): Promise<Conversation>;
  getConversation(
    participant1Id: number,
    participant2Id: number,
  ): Promise<Conversation | undefined>;
  getConversationById(id: number): Promise<Conversation | undefined>;
  getUserConversations(userId: number): Promise<EnrichedConversation[]>;
  updateConversation(
    id: number,
    updates: Partial<InsertConversation>,
  ): Promise<Conversation | undefined>;

  // User Settings methods
  getUserSettings(userId: number): Promise<UserSettings | undefined>;
  createUserSettings(settings: InsertUserSettings): Promise<UserSettings>;
  updateUserSettings(
    userId: number,
    updates: Partial<InsertUserSettings>,
  ): Promise<UserSettings | undefined>;

  // AI Coach Chat methods
  createAiCoachMessage(message: InsertAiCoachMessage): Promise<AiCoachMessage>;
  getAiCoachMessages(userId: number): Promise<AiCoachMessage[]>;
  clearAiCoachHistory(userId: number): Promise<void>;

  // WildWalkers - Categories methods
  getWildWalkerCategories(): Promise<WildwalkerCategory[]>;
  getWildWalkerCategory(id: number): Promise<WildwalkerCategory | undefined>;
  createWildWalkerCategory(
    category: InsertWildwalkerCategory,
  ): Promise<WildwalkerCategory>;

  // WildWalkers - Locations methods
  getWildWalkerLocations(): Promise<WildwalkerLocation[]>;
  getWildWalkerLocationsByCity(city: string): Promise<WildwalkerLocation[]>;
  getWildWalkerLocationsByPincode(
    pincode: string,
  ): Promise<WildwalkerLocation[]>;
  getWildWalkerLocation(id: number): Promise<WildwalkerLocation | undefined>;
  createWildWalkerLocation(
    location: InsertWildwalkerLocation,
  ): Promise<WildwalkerLocation>;

  // WildWalkers - Memberships methods
  createWildWalkerMembership(
    membership: InsertWildwalkerMembership,
  ): Promise<WildwalkerMembership>;
  getWildWalkerMembership(
    userId: number,
  ): Promise<WildwalkerMembership | undefined>;
  updateWildWalkerMembership(
    userId: number,
    updates: Partial<InsertWildwalkerMembership>,
  ): Promise<WildwalkerMembership | undefined>;
  getWildWalkerMemberCountByPincode(pincode: string): Promise<number>;

  // WildWalkers - Sessions methods
  createWildWalkerSession(
    session: InsertWildwalkerSession,
  ): Promise<WildwalkerSession>;
  createWildWalkerSessionIfNoneActive(
    session: InsertWildwalkerSession,
  ): Promise<{ created: boolean; session: WildwalkerSession }>;
  getActiveWildWalkerSession(
    userId: number,
  ): Promise<WildwalkerSession | undefined>;
  getWildWalkerSession(id: number): Promise<WildwalkerSession | undefined>;
  updateWildWalkerSession(
    id: number,
    updates: Partial<InsertWildwalkerSession>,
  ): Promise<WildwalkerSession | undefined>;
  getUserWildWalkerSessions(
    userId: number,
    limit?: number,
  ): Promise<WildwalkerSession[]>;
  getTodayWildWalkerSession(
    userId: number,
  ): Promise<WildwalkerSession | undefined>;

  // WildWalkers - Trackpoints methods
  createWildWalkerTrackpoint(
    trackpoint: InsertWildwalkerTrackpoint,
  ): Promise<WildwalkerTrackpoint>;
  createWildWalkerTrackpoints(
    trackpoints: InsertWildwalkerTrackpoint[],
  ): Promise<WildwalkerTrackpoint[]>;
  getSessionTrackpoints(sessionId: number): Promise<WildwalkerTrackpoint[]>;

  // WildWalkers - Calories Burn methods
  getWildWalkerCaloriesBurnData(): Promise<WildwalkerCaloriesBurn[]>;
  getWildWalkerCaloriesBurnBySpeed(
    speedKmh: number,
  ): Promise<WildwalkerCaloriesBurn | undefined>;

  // WildWalkers - Partners methods
  getWildWalkerPartners(locationId?: number): Promise<WildwalkerPartner[]>;
  getWildWalkerPartner(id: number): Promise<WildwalkerPartner | undefined>;
  createWildWalkerPartner(
    partner: InsertWildwalkerPartner,
  ): Promise<WildwalkerPartner>;

  // WildWalkers - Rewards methods
  createWildWalkerReward(
    reward: InsertWildwalkerReward,
  ): Promise<WildwalkerReward>;
  getUserWildWalkerRewards(membershipId: number): Promise<WildwalkerReward[]>;
  redeemWildWalkerReward(id: number): Promise<WildwalkerReward | undefined>;

  // WildWalkers - Leaderboards methods
  getWildWalkerLeaderboard(
    scope: string,
    scopeValue?: string,
    limit?: number,
  ): Promise<WildwalkerLeaderboard[]>;
  getUserLeaderboardRank(
    userId: number,
    scope: string,
    scopeValue?: string,
  ): Promise<number | null>;
  updateWildWalkerLeaderboard(
    leaderboard: InsertWildwalkerLeaderboard,
  ): Promise<WildwalkerLeaderboard>;
  refreshLeaderboards(): Promise<void>;

  // WildWalkers - Milestones methods
  getWildWalkerMilestones(): Promise<WildwalkerMilestone[]>;
  getUserMilestoneProgress(
    membershipId: number,
  ): Promise<WildwalkerMilestoneProgress[]>;
  updateMilestoneProgress(
    membershipId: number,
    milestoneId: number,
    progress: number,
  ): Promise<WildwalkerMilestoneProgress | undefined>;

  // WildWalkers - Challenges methods
  getActiveWildWalkerChallenges(
    scope?: string,
    scopeValue?: string,
  ): Promise<WildwalkerChallenge[]>;
  getWildWalkerChallenge(id: number): Promise<WildwalkerChallenge | undefined>;
  createWildWalkerChallenge(
    challenge: InsertWildwalkerChallenge,
  ): Promise<WildwalkerChallenge>;
  joinWildWalkerChallenge(
    challengeId: number,
    membershipId: number,
  ): Promise<WildwalkerChallengeParticipant>;
  leaveWildWalkerChallenge(
    challengeId: number,
    membershipId: number,
  ): Promise<void>;
  getUserJoinedChallenges(membershipId: number): Promise<number[]>;
  updateChallengeContribution(
    challengeId: number,
    membershipId: number,
    contribution: number,
  ): Promise<WildwalkerChallengeParticipant | undefined>;

  // WildWalkers - Membership deactivation
  deactivateWildWalkerMembership(
    userId: number,
  ): Promise<WildwalkerMembership | undefined>;

  // ── Top-level Community Hubs methods ──────────────────────────────────────
  createCommunityHub(
    data: InsertCommunityHub,
    creatorId?: number,
  ): Promise<CommunityHub>;
  getCommunityHubById(id: number): Promise<CommunityHub | undefined>;
  getCommunityHubByExternalId(
    externalId: string,
  ): Promise<CommunityHub | undefined>;
  updateCommunityHub(
    id: number,
    updates: Partial<InsertCommunityHub>,
  ): Promise<CommunityHub | undefined>;
  archiveCommunityHub(id: number): Promise<boolean>;
  deleteCommunityHub(id: number): Promise<boolean>;
  listCommunityHubsForUser(
    userId: number,
    scope?: "mine" | "all",
  ): Promise<
    Array<
      CommunityHub & {
        membership?: CommunityHubMember | null;
        unreadAnnouncementsCount?: number;
        groupCount?: number;
      }
    >
  >;
  discoverCommunityHubs(opts: {
    query?: string;
    cursor?: number;
    limit?: number;
  }): Promise<{
    communities: CommunityHub[];
    nextCursor?: number;
    total: number;
  }>;

  addCommunityHubMember(
    data: InsertCommunityHubMember,
  ): Promise<CommunityHubMember>;
  getCommunityHubMember(
    hubId: number,
    userId: number,
  ): Promise<CommunityHubMember | undefined>;
  updateCommunityHubMember(
    hubId: number,
    userId: number,
    updates: Partial<InsertCommunityHubMember>,
  ): Promise<CommunityHubMember | undefined>;
  removeCommunityHubMember(hubId: number, userId: number): Promise<boolean>;
  listCommunityHubMembers(
    hubId: number,
    opts?: { limit?: number; cursor?: number; status?: "active" | "pending" },
  ): Promise<
    Array<
      CommunityHubMember & {
        user: Pick<User, "id" | "firstName" | "lastName" | "username">;
      }
    >
  >;
  upsertCommunityAccess(data: {
    externalCommunityId?: string;
    communityHubId?: number;
    befiterId: string;
    userId: number;
    status: string;
    role?: string;
    accessSource: string;
    startsAt?: Date | null;
    endsAt?: Date | null;
    occurredAt: Date;
  }): Promise<CommunityHubMember>;
  revokeCommunityAccess(
    hubId: number,
    userId: number,
    occurredAt: Date,
  ): Promise<void>;

  // Community Hub child groups
  listGroupsForCommunity(
    hubId: number,
    userId?: number,
  ): Promise<
    Array<
      Community & {
        membership?: CommunityMember | null;
        lastMessage?: CommunityMessage | null;
        unreadCount?: number;
      }
    >
  >;
  getGroupWithCommunity(
    groupId: number,
  ): Promise<
    { group: Community; communityHub: CommunityHub | null } | undefined
  >;
  upsertGroupAccess(data: {
    externalGroupId?: string;
    groupId?: number;
    parentCommunityId?: number;
    befiterId: string;
    userId: number;
    status: string;
    role?: string;
    accessSource: string;
    startsAt?: Date | null;
    endsAt?: Date | null;
    occurredAt: Date;
  }): Promise<CommunityMember>;
  revokeGroupAccess(
    groupId: number,
    userId: number,
    occurredAt: Date,
  ): Promise<void>;

  // Announcements methods
  createCommunityAnnouncement(
    hubId: number,
    senderId: number,
    content: string,
    mediaUrl?: string,
    messageType?: "text" | "image" | "poll",
    pollData?: { question: string; options: string[]; endsAt?: Date | null },
  ): Promise<CommunityMessage & { poll?: CommunityPoll }>;
  listCommunityAnnouncements(
    hubId: number,
    opts?: { limit?: number; cursor?: Date | null },
  ): Promise<{
    announcements: Array<
      CommunityMessage & {
        sender: Pick<User, "id" | "firstName" | "lastName" | "username" | "userType">;
        poll?: CommunityPoll | null;
      }
    >;
    nextCursor?: string;
  }>;
  markCommunityAnnouncementsRead(hubId: number, userId: number): Promise<void>;

  // Community invitations methods
  createCommunityInvitation(data: {
    communityHubId: number;
    groupId?: number;
    invitedByUserId: number;
    inviteeUserId: number;
    source?: string;
    expiresAt?: Date | null;
  }): Promise<CommunityInvite>;
  listUserCommunityInvitations(userId: number): Promise<
    Array<
      CommunityInvite & {
        community: CommunityHub;
        group?: Community | null;
        invitedBy: Pick<User, "id" | "firstName" | "lastName" | "username">;
      }
    >
  >;
  getCommunityInvitationById(
    inviteId: number,
  ): Promise<CommunityInvite | undefined>;
  respondToCommunityInvitation(
    inviteId: number,
    userId: number,
    response: "accept" | "decline",
  ): Promise<{
    success: boolean;
    membership?: CommunityHubMember;
    groupMembership?: CommunityMember;
  }>;
  redeemCommunityInviteCode(
    code: string,
    userId: number,
  ): Promise<{ community: CommunityHub; membership: CommunityHubMember }>;

  // Access state version
  getUserCommunityAccessState(userId: number): Promise<{
    accessVersion: string;
    syncedAt: Date;
    communityCount: number;
    groupCount: number;
  }>;

  // Communities (Groups) methods
  createCommunity(
    community: InsertCommunity,
    creatorId: number,
  ): Promise<Community>;
  getCommunityById(id: number): Promise<Community | undefined>;
  listCommunitiesForUser(
    userId: number,
    filter: "mine" | "discover",
  ): Promise<
    Array<
      Community & {
        membership?: CommunityMember | null;
        lastMessage?: CommunityMessage | null;
      }
    >
  >;
  updateCommunity(
    id: number,
    updates: Partial<InsertCommunity>,
  ): Promise<Community | undefined>;
  deleteCommunity(id: number): Promise<boolean>;
  findCommunityByInviteCode(code: string): Promise<Community | undefined>;

  addCommunityMember(member: InsertCommunityMember): Promise<CommunityMember>;
  getCommunityMember(
    communityId: number,
    userId: number,
  ): Promise<CommunityMember | undefined>;
  listCommunityMembers(
    communityId: number,
    opts?: {
      status?: string;
      statuses?: string[];
      accessSource?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<
    Array<
      CommunityMember & {
        user: Pick<User, "id" | "firstName" | "lastName" | "username">;
      }
    >
  >;
  updateMemberRole(
    communityId: number,
    userId: number,
    role: string,
  ): Promise<CommunityMember | undefined>;
  updateCommunityMember(
    communityId: number,
    userId: number,
    updates: Partial<InsertCommunityMember>,
  ): Promise<CommunityMember | undefined>;
  removeCommunityMember(communityId: number, userId: number): Promise<boolean>;
  transferOwnership(
    communityId: number,
    newOwnerUserId: number,
  ): Promise<Community | undefined>;
  listPendingJoinRequests(communityId: number): Promise<
    Array<
      CommunityMember & {
        user: Pick<User, "id" | "firstName" | "lastName" | "username">;
      }
    >
  >;
  approveJoinRequest(
    communityId: number,
    userId: number,
  ): Promise<CommunityMember | undefined>;
  denyJoinRequest(communityId: number, userId: number): Promise<boolean>;

  createCommunityMessage(
    message: InsertCommunityMessage,
    pollData?: { question: string; options: string[]; endsAt?: Date | null },
  ): Promise<CommunityMessage & { poll?: CommunityPoll }>;
  listCommunityMessages(
    communityId: number,
    opts: {
      cursor?: Date | null;
      limit?: number;
      channel?: "chat" | "announcements";
    },
  ): Promise<
    Array<
      CommunityMessage & {
        sender: Pick<User, "id" | "firstName" | "lastName" | "username" | "userType">;
        poll?: CommunityPoll | null;
      }
    >
  >;
  pinCommunityMessage(
    communityId: number,
    messageId: number,
  ): Promise<CommunityMessage | undefined>;
  voteOnPoll(
    pollId: number,
    userId: number,
    optionIndex: number,
  ): Promise<CommunityPoll | undefined>;
  getCommunityPollById(pollId: number): Promise<CommunityPoll | undefined>;
  getCommunityMessageById(
    messageId: number,
  ): Promise<CommunityMessage | undefined>;
  getRecentImageMessages(
    communityId: number,
    limit?: number,
  ): Promise<CommunityMessage[]>;
  markCommunityRead(
    communityId: number,
    userId: number,
    channel?: "chat" | "announcements",
  ): Promise<void>;
  getUnreadCommunityMessageCount(userId: number): Promise<number>;
  getUnreadCommunityCountsByCommunity(
    userId: number,
  ): Promise<Map<number, number>>;
  getLatestCommunityMessage(
    communityId: number,
  ): Promise<CommunityMessage | undefined>;

  createCommunityInvite(
    invite: InsertCommunityInvite,
  ): Promise<CommunityInvite>;
  findPendingInvite(
    communityId: number,
    inviteeUserId: number,
  ): Promise<CommunityInvite | undefined>;
  getCommunityInviteById(
    inviteId: number,
  ): Promise<CommunityInvite | undefined>;
  updateCommunityInviteStatus(
    inviteId: number,
    status: "accepted" | "declined",
  ): Promise<CommunityInvite | undefined>;
  deleteNotificationByRelatedInvite(
    userId: number,
    inviteId: number,
  ): Promise<void>;

  // ── Buddy Finder ─────────────────────────────────────────────────────────
  searchBuddies(
    currentUserId: number,
    opts: { category: string; befiterOnly: boolean },
  ): Promise<
    Array<{
      user: User;
      profile: ActiveUserProfile | null;
      isBefiterMember: boolean;
    }>
  >;
  getNearbyUsers(
    currentUserId: number,
    lat: number,
    lng: number,
    radiusKm: number,
  ): Promise<
    Array<{
      user: User;
      profile: ActiveUserProfile | null;
      isBefiterMember: boolean;
    }>
  >;
  setUserCoordinates(userId: number, lat: number, lng: number): Promise<void>;
  clearUserCoordinates(userId: number): Promise<void>;
  touchLastActive(userId: number): Promise<void>;
  userHasBefiterMembership(userId: number): Promise<boolean>;
  createBuddyConnectRequest(
    req: InsertBuddyConnectRequest,
  ): Promise<BuddyConnectRequest>;
  listBuddyConnectRequests(
    userId: number,
    type: "incoming" | "outgoing",
  ): Promise<Array<BuddyConnectRequest & { fromUserDto: any; toUserDto: any }>>;
  getBuddyConnectRequestById(
    id: number,
  ): Promise<BuddyConnectRequest | undefined>;
  updateBuddyConnectRequest(
    id: number,
    status: "accepted" | "declined" | "withdrawn",
  ): Promise<BuddyConnectRequest | undefined>;
  countPendingOutgoingBuddyRequests(userId: number): Promise<number>;
  listWorkoutPosts(filters: {
    category?: string;
  }): Promise<
    Array<
      WorkoutPost & { creator: User; creatorProfile: ActiveUserProfile | null }
    >
  >;
  createWorkoutPost(post: InsertWorkoutPost): Promise<WorkoutPost>;
  joinWorkoutPost(
    postId: number,
    userId: number,
  ): Promise<WorkoutPost | undefined>;

  // Nutrition Log methods
  createNutritionLog(
    entry: InsertNutritionLog,
    loggedAt?: Date,
  ): Promise<NutritionLog>;
  getTodayNutritionLogs(userId: number, date: string): Promise<NutritionLog[]>;
  getNutritionLogsInRange(
    userId: number,
    from: string,
    to: string,
  ): Promise<NutritionLog[]>;
}

// Database storage implementation
export interface DatabaseStorage extends IStorage {}
export class DatabaseStorage implements IStorage {
  // User methods
  async getUser(id: number): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    return user || undefined;
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.username, username));
    return user || undefined;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await db.select().from(users).where(eq(users.email, email));
    return user || undefined;
  }

  async getUsersByPhone(phone: string): Promise<User[]> {
    const normalized = normalizePhoneE164(phone);
    if (!normalized) return [];

    // Existing profile data may contain the same Indian number with or without
    // +91. Read all safe representations while new writes use E.164.
    const candidates = [normalized];
    if (normalized.startsWith("+91")) {
      const national = normalized.slice(3);
      candidates.push(national, `91${national}`);
    }

    const rows = await db
      .select({ user: users })
      .from(activeUserProfiles)
      .innerJoin(users, eq(activeUserProfiles.userId, users.id))
      .where(inArray(activeUserProfiles.phone, candidates));

    const seen = new Set<number>();
    return rows
      .map((row) => row.user)
      .filter((user) => {
        if (seen.has(user.id)) return false;
        seen.add(user.id);
        return true;
      });
  }

  async createUser(insertUser: InsertUser): Promise<User> {
    if (!insertUser.befiterId) return this.insertSocialUser(insertUser);
    const { withIdentityLifecycleLock, checkStoreIdentityDeletion } = await import("./services/accountDeletionIdentity");
    return withIdentityLifecycleLock(insertUser.befiterId, async () => {
      if ((await checkStoreIdentityDeletion(insertUser.befiterId)) !== "clear") {
        throw new Error("Verified identity return is required before Social provisioning");
      }
      return this.insertSocialUser(insertUser);
    });
  }

  private async insertSocialUser(insertUser: InsertUser): Promise<User> {
    const [user] = await db.insert(users).values(insertUser).returning();
    return user;
  }

  async updateUser(
    id: number,
    updates: Partial<InsertUser>,
  ): Promise<User | undefined> {
    const [user] = await db
      .update(users)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(users.id, id))
      .returning();
    return user || undefined;
  }

  async setUserHasPassword(userId: number): Promise<void> {
    await db
      .update(users)
      .set({ hasPassword: true, updatedAt: new Date() })
      .where(eq(users.id, userId));
  }

  async getUsersWithoutBefiterId(): Promise<User[]> {
    const { isNull, and, eq } = await import("drizzle-orm");
    return db
      .select()
      .from(users)
      .where(and(isNull(users.befiterId), eq(users.userType, "active-user")));
  }

  async createLoginOtp(
    email: string,
    code: string,
    expiresAt: Date,
  ): Promise<LoginOtp> {
    return db.transaction(async (tx) => {
      await tx
        .update(loginOtps)
        .set({ used: true, otpToken: null })
        .where(eq(loginOtps.email, email));
      const [otp] = await tx
        .insert(loginOtps)
        .values({
          email,
          code: createOtpState(email, code),
          expiresAt,
        })
        .returning();
      return otp;
    });
  }

  async getLoginOtp(
    email: string,
    code: string,
  ): Promise<LoginOtp | undefined> {
    return db.transaction(async (tx) => {
      const [otp] = await tx
        .select()
        .from(loginOtps)
        .where(eq(loginOtps.email, email))
        .orderBy(newestFirst(loginOtps.id))
        .limit(1)
        .for("update");
      if (!otp || otp.used || otp.expiresAt <= new Date()) return undefined;

      const state = evaluateOtp(otp.code, email, code);
      if (!state.matched) {
        await tx
          .update(loginOtps)
          .set({
            code: state.nextState,
            used: state.exhausted,
          })
          .where(eq(loginOtps.id, otp.id));
        return undefined;
      }
      return otp;
    });
  }

  async markOtpUsed(id: number, otpToken: string): Promise<boolean> {
    const rows = await db
      .update(loginOtps)
      .set({
        used: true,
        otpToken: hashSensitiveValue("otp-verification-proof", otpToken),
      })
      .where(
        and(
          eq(loginOtps.id, id),
          eq(loginOtps.used, false),
          gt(loginOtps.expiresAt, new Date()),
        ),
      )
      .returning({ id: loginOtps.id });
    return rows.length === 1;
  }

  async getOtpByToken(otpToken: string): Promise<LoginOtp | undefined> {
    const tokenHash = hashSensitiveValue("otp-verification-proof", otpToken);
    const [otp] = await db
      .select()
      .from(loginOtps)
      .where(
        either(
          eq(loginOtps.otpToken, tokenHash),
          eq(loginOtps.otpToken, otpToken),
        ),
      )
      .limit(1);
    if (!otp) return undefined;
    // Token is valid for at most 35 minutes from OTP creation (5 min OTP window + 30 min reset window)
    const tokenMaxAgeMs = 35 * 60 * 1000;
    const createdAt = otp.createdAt ? new Date(otp.createdAt).getTime() : 0;
    if (Date.now() - createdAt > tokenMaxAgeMs) return undefined;
    return otp;
  }

  async consumeOtpToken(otpToken: string): Promise<boolean> {
    const tokenHash = hashSensitiveValue("otp-verification-proof", otpToken);
    const rows = await db
      .update(loginOtps)
      .set({ otpToken: null })
      .where(
        and(
          either(
            eq(loginOtps.otpToken, tokenHash),
            eq(loginOtps.otpToken, otpToken),
          ),
          gt(loginOtps.createdAt, new Date(Date.now() - 35 * 60 * 1000)),
        ),
      )
      .returning({ id: loginOtps.id });
    return rows.length === 1;
  }

  // Newsletter methods
  async getNewsletterSubscribers(): Promise<NewsletterSubscriber[]> {
    return await db.select().from(newsletterSubscribers);
  }

  async checkNewsletterSubscriber(
    email: string,
  ): Promise<NewsletterSubscriber | undefined> {
    const [subscriber] = await db
      .select()
      .from(newsletterSubscribers)
      .where(eq(newsletterSubscribers.email, email))
      .limit(1);
    return subscriber;
  }

  async addNewsletterSubscriber(email: string): Promise<NewsletterSubscriber> {
    const [subscriber] = await db
      .insert(newsletterSubscribers)
      .values({ email })
      .returning();

    return subscriber;
  }

  // Session methods
  async createSession(insertSession: InsertUserSession): Promise<UserSession> {
    return db.transaction(async (tx) => {
      // Account deletion locks this same row. A login that completes after
      // deletion must not insert a new usable session.
      const [user] = await tx.select({ isActive: users.isActive }).from(users)
        .where(eq(users.id, insertSession.userId)).limit(1).for("update");
      if (!user?.isActive) throw new Error("Cannot create a session for an inactive account");
      const [session] = await tx.insert(userSessions).values(insertSession).returning();
      return session;
    });
  }

  async getSession(sessionToken: string): Promise<UserSession | undefined> {
    const [row] = await db
      .select({ session: userSessions })
      .from(userSessions)
      .innerJoin(users, eq(users.id, userSessions.userId))
      .where(
        and(
          eq(userSessions.sessionToken, sessionToken),
          gt(userSessions.expiresAt, new Date()),
          eq(users.isActive, true),
        ),
      );
    return row?.session;
  }

  async deleteSession(sessionToken: string): Promise<boolean> {
    const result = await db
      .delete(userSessions)
      .where(eq(userSessions.sessionToken, sessionToken));
    return (result.rowCount ?? 0) > 0;
  }

  async deleteSessionsForUser(userId: number): Promise<number> {
    const result = await db
      .delete(userSessions)
      .where(eq(userSessions.userId, userId));
    return result.rowCount ?? 0;
  }

  async cleanExpiredSessions(): Promise<number> {
    const result = await db
      .delete(userSessions)
      .where(gt(userSessions.expiresAt, new Date()));
    return result.rowCount ?? 0;
  }

  // Event methods (keeping MemStorage implementation for now)
  async getEvents(filters?: any): Promise<Event[]> {
    let query = db.select().from(events);

    // Add filters when needed - for now return all
    const eventList = await query;
    return eventList;
  }

  async getEventById(id: number): Promise<Event | undefined> {
    const [event] = await db.select().from(events).where(eq(events.id, id));
    return event || undefined;
  }

  async createEvent(insertEvent: InsertEvent): Promise<Event> {
    const [event] = await db.insert(events).values(insertEvent).returning();
    return event;
  }

  async updateEvent(
    id: number,
    updates: Partial<InsertEvent>,
  ): Promise<Event | undefined> {
    const [event] = await db
      .update(events)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(events.id, id))
      .returning();
    return event || undefined;
  }

  async deleteEvent(id: number): Promise<boolean> {
    const result = await db.delete(events).where(eq(events.id, id));
    return (result.rowCount ?? 0) > 0;
  }

  // Event booking methods
  async getEventBookings(eventId: number): Promise<EventBooking[]> {
    return await db
      .select()
      .from(eventBookings)
      .where(eq(eventBookings.eventId, eventId));
  }

  async getEventBookingById(id: number): Promise<EventBooking | undefined> {
    const [booking] = await db
      .select()
      .from(eventBookings)
      .where(eq(eventBookings.id, id));
    return booking || undefined;
  }

  async getUserBookings(userId: number): Promise<EventBooking[]> {
    return await db
      .select()
      .from(eventBookings)
      .where(eq(eventBookings.userId, userId));
  }

  async createEventBooking(
    insertBooking: InsertEventBooking,
  ): Promise<EventBooking> {
    const [booking] = await db
      .insert(eventBookings)
      .values(insertBooking)
      .returning();
    return booking;
  }

  async updateEventBooking(
    id: number,
    updates: Partial<InsertEventBooking>,
  ): Promise<EventBooking | undefined> {
    const [booking] = await db
      .update(eventBookings)
      .set(updates)
      .where(eq(eventBookings.id, id))
      .returning();
    return booking || undefined;
  }

  // Profile methods implementation
  // Active User profiles
  async createActiveUserProfile(
    insertProfile: InsertActiveUserProfile,
  ): Promise<ActiveUserProfile> {
    return db.transaction(async (tx) => {
      const [user] = await tx.select({ isActive: users.isActive }).from(users)
        .where(eq(users.id, insertProfile.userId)).limit(1).for("update");
      if (!user?.isActive) throw new Error("Cannot create a profile for an inactive account");
      const [profile] = await tx.insert(activeUserProfiles).values(insertProfile).returning();
      return profile;
    });
  }

  async getActiveUserProfile(
    userId: number,
  ): Promise<ActiveUserProfile | undefined> {
    const [profile] = await db
      .select()
      .from(activeUserProfiles)
      .where(eq(activeUserProfiles.userId, userId));
    return profile || undefined;
  }

  async updateActiveUserProfile(
    userId: number,
    updates: Partial<InsertActiveUserProfile>,
  ): Promise<ActiveUserProfile | undefined> {
    return db.transaction(async (tx) => {
      const [user] = await tx.select({ isActive: users.isActive }).from(users)
        .where(eq(users.id, userId)).limit(1).for("update");
      if (!user?.isActive) return undefined;
      const [profile] = await tx.update(activeUserProfiles)
        .set({ ...updates, updatedAt: new Date() })
        .where(eq(activeUserProfiles.userId, userId)).returning();
      return profile || undefined;
    });
  }

  // Professional profiles
  async createProfessionalProfile(
    insertProfile: InsertProfessionalProfile,
  ): Promise<ProfessionalProfile> {
    const [profile] = await db
      .insert(professionalProfiles)
      .values(insertProfile)
      .returning();
    return profile;
  }

  async getProfessionalProfile(
    userId: number,
  ): Promise<ProfessionalProfile | undefined> {
    const [profile] = await db
      .select()
      .from(professionalProfiles)
      .where(eq(professionalProfiles.userId, userId));
    return profile || undefined;
  }

  async updateProfessionalProfile(
    userId: number,
    updates: Partial<InsertProfessionalProfile>,
  ): Promise<ProfessionalProfile | undefined> {
    const [profile] = await db
      .update(professionalProfiles)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(professionalProfiles.userId, userId))
      .returning();
    return profile || undefined;
  }

  // Venue Owner profiles
  async createVenueOwnerProfile(
    insertProfile: InsertVenueOwnerProfile,
  ): Promise<VenueOwnerProfile> {
    const [profile] = await db
      .insert(venueOwnerProfiles)
      .values(insertProfile)
      .returning();
    return profile;
  }

  async getVenueOwnerProfile(
    userId: number,
  ): Promise<VenueOwnerProfile | undefined> {
    const [profile] = await db
      .select()
      .from(venueOwnerProfiles)
      .where(eq(venueOwnerProfiles.userId, userId));
    return profile || undefined;
  }

  async updateVenueOwnerProfile(
    userId: number,
    updates: Partial<InsertVenueOwnerProfile>,
  ): Promise<VenueOwnerProfile | undefined> {
    const [profile] = await db
      .update(venueOwnerProfiles)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(venueOwnerProfiles.userId, userId))
      .returning();
    return profile || undefined;
  }

  // Seller profiles
  async createSellerProfile(
    insertProfile: InsertSellerProfile,
  ): Promise<SellerProfile> {
    const [profile] = await db
      .insert(sellerProfiles)
      .values(insertProfile)
      .returning();
    return profile;
  }

  async getSellerProfile(userId: number): Promise<SellerProfile | undefined> {
    const [profile] = await db
      .select()
      .from(sellerProfiles)
      .where(eq(sellerProfiles.userId, userId));
    return profile || undefined;
  }

  async updateSellerProfile(
    userId: number,
    updates: Partial<InsertSellerProfile>,
  ): Promise<SellerProfile | undefined> {
    const [profile] = await db
      .update(sellerProfiles)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(sellerProfiles.userId, userId))
      .returning();
    return profile || undefined;
  }

  // Activity methods
  async createActivity(insertActivity: InsertActivity): Promise<Activity> {
    const [activity] = await db
      .insert(activities)
      .values(insertActivity)
      .returning();
    return activity;
  }

  async getActivitiesByUserId(userId: number): Promise<Activity[]> {
    return await db
      .select()
      .from(activities)
      .where(eq(activities.userId, userId))
      .orderBy(activities.timestamp);
  }

  async getActivityById(id: number): Promise<Activity | undefined> {
    const [activity] = await db
      .select()
      .from(activities)
      .where(eq(activities.id, id));
    return activity || undefined;
  }

  async getTodayActivities(userId: number): Promise<Activity[]> {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return await db
      .select()
      .from(activities)
      .where(
        and(eq(activities.userId, userId), gt(activities.timestamp, today)),
      );
  }

  async getActivitiesInRange(
    userId: number,
    from: Date,
    to: Date,
  ): Promise<Activity[]> {
    return await db
      .select()
      .from(activities)
      .where(
        and(
          eq(activities.userId, userId),
          gte(activities.timestamp, from),
          lte(activities.timestamp, to),
        ),
      )
      .orderBy(desc(activities.timestamp));
  }

  // Streak methods
  async getStreak(userId: number): Promise<Streak | undefined> {
    const [streak] = await db
      .select()
      .from(streaks)
      .where(eq(streaks.userId, userId));
    return streak || undefined;
  }

  async createStreak(insertStreak: InsertStreak): Promise<Streak> {
    const [streak] = await db.insert(streaks).values(insertStreak).returning();
    return streak;
  }

  async updateStreak(
    userId: number,
    updates: Partial<InsertStreak>,
  ): Promise<Streak | undefined> {
    const [streak] = await db
      .update(streaks)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(streaks.userId, userId))
      .returning();
    return streak || undefined;
  }

  // Friendship methods
  async createFriendship(
    insertFriendship: InsertFriendship,
  ): Promise<Friendship> {
    const [friendship] = await db
      .insert(friendships)
      .values(insertFriendship)
      .returning();
    return friendship;
  }

  async getFriendship(
    userId: number,
    friendId: number,
  ): Promise<Friendship | undefined> {
    // Directional check: only find friendship FROM userId TO friendId
    // This allows bidirectional following (user can follow someone who already follows them)
    const [friendship] = await db
      .select()
      .from(friendships)
      .where(
        and(eq(friendships.userId, userId), eq(friendships.friendId, friendId)),
      );
    return friendship || undefined;
  }

  async getFriendshipById(id: number): Promise<Friendship | undefined> {
    const [friendship] = await db
      .select()
      .from(friendships)
      .where(eq(friendships.id, id));
    return friendship || undefined;
  }

  async getFriendRequests(userId: number): Promise<Friendship[]> {
    return await db
      .select()
      .from(friendships)
      .where(
        and(
          eq(friendships.friendId, userId),
          eq(friendships.status, "pending"),
        ),
      );
  }

  async getSentRequests(userId: number): Promise<Friendship[]> {
    return await db
      .select()
      .from(friendships)
      .where(
        and(eq(friendships.userId, userId), eq(friendships.status, "pending")),
      );
  }

  async getFriends(userId: number): Promise<Friendship[]> {
    return await db
      .select()
      .from(friendships)
      .where(
        and(
          or(eq(friendships.userId, userId), eq(friendships.friendId, userId)),
          eq(friendships.status, "accepted"),
        ),
      );
  }

  async updateFriendship(
    id: number,
    updates: Partial<InsertFriendship>,
  ): Promise<Friendship | undefined> {
    const [friendship] = await db
      .update(friendships)
      .set(updates)
      .where(eq(friendships.id, id))
      .returning();
    return friendship || undefined;
  }

  async deleteFriendship(id: number): Promise<boolean> {
    const result = await db.delete(friendships).where(eq(friendships.id, id));
    return true;
  }

  private async enrichUsersWithRelationship(
    userResults: any[],
    currentUserId: number,
  ): Promise<EnrichedUserProfile[]> {
    // Get all friendships for the current user to determine relationship status
    const userFriendships = await db
      .select()
      .from(friendships)
      .where(
        or(
          eq(friendships.userId, currentUserId),
          eq(friendships.friendId, currentUserId),
        ),
      );

    // Map results to enriched profiles with relationship status
    return userResults.map((user) => {
      let relationshipStatus: RelationshipStatus = "none";

      // Check if this user is in any friendship with current user
      const sentRequest = userFriendships.find(
        (f) => f.userId === currentUserId && f.friendId === user.id,
      );
      const receivedRequest = userFriendships.find(
        (f) => f.userId === user.id && f.friendId === currentUserId,
      );

      if (sentRequest && receivedRequest) {
        // Both directions exist - prioritize pending status
        if (sentRequest.status === "pending") {
          relationshipStatus = "pending_sent";
        } else if (receivedRequest.status === "pending") {
          relationshipStatus = "pending_received";
        } else if (
          sentRequest.status === "accepted" &&
          receivedRequest.status === "accepted"
        ) {
          relationshipStatus = "mutual";
        } else if (sentRequest.status === "accepted") {
          relationshipStatus = "following";
        } else if (receivedRequest.status === "accepted") {
          relationshipStatus = "follower";
        }
      } else if (sentRequest) {
        // Current user sent request
        if (sentRequest.status === "accepted") {
          relationshipStatus = "following";
        } else if (sentRequest.status === "pending") {
          relationshipStatus = "pending_sent";
        }
      } else if (receivedRequest) {
        // Current user received request
        if (receivedRequest.status === "accepted") {
          relationshipStatus = "follower";
        } else if (receivedRequest.status === "pending") {
          relationshipStatus = "pending_received";
        }
      }

      return {
        id: user.id,
        email: user.email,
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
        userType: user.userType,
        profilePhoto: user.profilePhoto,
        bio: user.bio,
        interests: user.interests,
        bmi: user.bmi,
        fitnessScore: user.fitnessScore,
        streakScore: user.streakScore ?? 0,
        currentMilestone: user.currentMilestone,
        relationshipStatus,
      };
    });
  }

  async searchUsers(
    query: string,
    currentUserId: number,
  ): Promise<EnrichedUserProfile[]> {
    const searchTerm = `%${query}%`;

    // Get matching users with their profiles and streaks
    const results = await db
      .select({
        id: users.id,
        email: users.email,
        username: users.username,
        firstName: users.firstName,
        lastName: users.lastName,
        userType: users.userType,
        profilePhoto: activeUserProfiles.profilePhoto,
        bio: activeUserProfiles.bio,
        interests: activeUserProfiles.interests,
        bmi: activeUserProfiles.bmi,
        fitnessScore: activeUserProfiles.fitnessScore,
        streakScore: streaks.currentStreak,
        currentMilestone: streaks.currentMilestone,
      })
      .from(users)
      .leftJoin(activeUserProfiles, eq(users.id, activeUserProfiles.userId))
      .leftJoin(streaks, eq(users.id, streaks.userId))
      .leftJoin(userSettings, eq(users.id, userSettings.userId))
      .where(
        and(
          or(
            ilike(users.email, searchTerm),
            ilike(users.username, searchTerm),
            ilike(users.firstName, searchTerm),
            ilike(users.lastName, searchTerm),
          ),
          eq(users.isActive, true),
          or(
            sql`${userSettings.profileVisibility} IS NULL`,
            eq(userSettings.profileVisibility, "public"),
          ),
        ),
      )
      .limit(20);

    return this.enrichUsersWithRelationship(results, currentUserId);
  }

  async getFollowers(userId: number): Promise<EnrichedUserProfile[]> {
    // Get users who follow this user (sent accepted friend requests TO this user)
    const followerIds = await db
      .select({ id: friendships.userId })
      .from(friendships)
      .where(
        and(
          eq(friendships.friendId, userId),
          eq(friendships.status, "accepted"),
        ),
      );

    if (followerIds.length === 0) return [];

    const ids = followerIds.map((f) => f.id);

    const results = await db
      .select({
        id: users.id,
        email: users.email,
        username: users.username,
        firstName: users.firstName,
        lastName: users.lastName,
        userType: users.userType,
        profilePhoto: activeUserProfiles.profilePhoto,
        bio: activeUserProfiles.bio,
        interests: activeUserProfiles.interests,
        bmi: activeUserProfiles.bmi,
        fitnessScore: activeUserProfiles.fitnessScore,
        streakScore: streaks.currentStreak,
        currentMilestone: streaks.currentMilestone,
      })
      .from(users)
      .leftJoin(activeUserProfiles, eq(users.id, activeUserProfiles.userId))
      .leftJoin(streaks, eq(users.id, streaks.userId))
      .where(inArray(users.id, ids));

    return this.enrichUsersWithRelationship(results, userId);
  }

  async getFollowing(userId: number): Promise<EnrichedUserProfile[]> {
    // Get users this user follows (sent accepted friend requests FROM this user)
    const followingIds = await db
      .select({ id: friendships.friendId })
      .from(friendships)
      .where(
        and(eq(friendships.userId, userId), eq(friendships.status, "accepted")),
      );

    if (followingIds.length === 0) return [];

    const ids = followingIds.map((f) => f.id);

    const results = await db
      .select({
        id: users.id,
        email: users.email,
        username: users.username,
        firstName: users.firstName,
        lastName: users.lastName,
        userType: users.userType,
        profilePhoto: activeUserProfiles.profilePhoto,
        bio: activeUserProfiles.bio,
        interests: activeUserProfiles.interests,
        bmi: activeUserProfiles.bmi,
        fitnessScore: activeUserProfiles.fitnessScore,
        streakScore: streaks.currentStreak,
        currentMilestone: streaks.currentMilestone,
      })
      .from(users)
      .leftJoin(activeUserProfiles, eq(users.id, activeUserProfiles.userId))
      .leftJoin(streaks, eq(users.id, streaks.userId))
      .where(inArray(users.id, ids));

    return this.enrichUsersWithRelationship(results, userId);
  }

  async getEnrichedUserProfile(
    userId: number,
    currentUserId: number,
  ): Promise<EnrichedUserProfile | null> {
    // Get a single user's enriched profile by ID
    const results = await db
      .select({
        id: users.id,
        email: users.email,
        username: users.username,
        firstName: users.firstName,
        lastName: users.lastName,
        userType: users.userType,
        profilePhoto: activeUserProfiles.profilePhoto,
        bio: activeUserProfiles.bio,
        interests: activeUserProfiles.interests,
        bmi: activeUserProfiles.bmi,
        fitnessScore: activeUserProfiles.fitnessScore,
        streakScore: streaks.currentStreak,
        currentMilestone: streaks.currentMilestone,
      })
      .from(users)
      .leftJoin(activeUserProfiles, eq(users.id, activeUserProfiles.userId))
      .leftJoin(streaks, eq(users.id, streaks.userId))
      .where(and(eq(users.id, userId), eq(users.isActive, true)))
      .limit(1);

    if (results.length === 0) return null;

    const enrichedProfiles = await this.enrichUsersWithRelationship(
      results,
      currentUserId,
    );
    return enrichedProfiles[0] || null;
  }

  // Notification methods
  async createNotification(
    notification: InsertNotification,
  ): Promise<Notification> {
    const [created] = await db
      .insert(notifications)
      .values(notification)
      .returning();
    return created;
  }

  async getNotificationsForInbox(userId: number): Promise<Notification[]> {
    const readCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    return await db
      .select()
      .from(notifications)
      .where(notificationInboxFilter(userId, readCutoff))
      .orderBy(desc(notifications.createdAt));
  }

  async getUnreadCount(userId: number): Promise<number> {
    const result = await db
      .select({ count: sql<number>`count(*)` })
      .from(notifications)
      .where(
        and(eq(notifications.userId, userId), eq(notifications.isRead, false)),
      );
    return result[0]?.count || 0;
  }

  async markAsRead(notificationId: number, userId: number): Promise<Notification | undefined> {
    const [updated] = await db
      .update(notifications)
      .set({
        isRead: true,
        readAt: sql`COALESCE(${notifications.readAt}, NOW())`,
      })
      .where(and(eq(notifications.id, notificationId), eq(notifications.userId, userId)))
      .returning();
    return updated;
  }

  async markAllAsRead(userId: number): Promise<void> {
    await db
      .update(notifications)
      .set({ isRead: true, readAt: new Date() })
      .where(
        and(eq(notifications.userId, userId), eq(notifications.isRead, false)),
      );
  }

  // Message methods
  async createMessage(message: InsertMessage): Promise<Message> {
    const [created] = await db
      .insert(messages)
      .values(message as any)
      .returning();
    return created;
  }

  async getConversationMessages(conversationId: number): Promise<Message[]> {
    return await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(messages.createdAt);
  }

  async markMessagesAsRead(
    conversationId: number,
    userId: number,
  ): Promise<void> {
    await db
      .update(messages)
      .set({ isRead: true, deliveryStatus: "read" })
      .where(
        and(
          eq(messages.conversationId, conversationId),
          eq(messages.receiverId, userId),
          eq(messages.isRead, false),
        ),
      );
  }

  async deleteMessage(messageId: number, userId: number): Promise<boolean> {
    // Only allow deletion if the user is the sender
    const [message] = await db
      .select()
      .from(messages)
      .where(eq(messages.id, messageId));

    if (!message || message.senderId !== userId) {
      return false;
    }

    await db.delete(messages).where(eq(messages.id, messageId));

    return true;
  }

  // Conversation methods
  async createConversation(
    conversation: InsertConversation,
  ): Promise<Conversation> {
    const [created] = await db
      .insert(conversations)
      .values(conversation)
      .returning();
    return created;
  }

  async getConversation(
    participant1Id: number,
    participant2Id: number,
  ): Promise<Conversation | undefined> {
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(
        or(
          and(
            eq(conversations.participant1Id, participant1Id),
            eq(conversations.participant2Id, participant2Id),
          ),
          and(
            eq(conversations.participant1Id, participant2Id),
            eq(conversations.participant2Id, participant1Id),
          ),
        ),
      );
    return conversation || undefined;
  }

  async getConversationById(id: number): Promise<Conversation | undefined> {
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, id));
    return conversation || undefined;
  }

  async getUserConversations(userId: number): Promise<EnrichedConversation[]> {
    const userConversations = await db
      .select()
      .from(conversations)
      .where(
        or(
          eq(conversations.participant1Id, userId),
          eq(conversations.participant2Id, userId),
        ),
      )
      .orderBy(desc(conversations.lastMessageAt));

    const enriched = await Promise.all(
      userConversations.map(async (conv) => {
        const otherUserId =
          conv.participant1Id === userId
            ? conv.participant2Id
            : conv.participant1Id;
        const otherUser = await this.getUser(otherUserId);
        const activeProfile = await this.getActiveUserProfile(otherUserId);

        const unreadCount =
          conv.participant1Id === userId
            ? conv.unreadCountUser1
            : conv.unreadCountUser2;

        // ── CRM conversations: category based on membership ──────────
        if (conv.conversationType === "crm") {
          // Determine the member user of this CRM conversation.
          // Convention: participant2Id = member; participant1Id = CRM bot.
          // But since viewer can be either admin or member, we pick the
          // participant who is NOT the bot user to look up memberships.
          const crmBotUserId = await this.getCrmBotUserId();
          const isViewerMember =
            userId !== crmBotUserId && conv.participant2Id === userId;
          const memberUserId = conv.participant2Id;

          let hasActive = false;
          try {
            const memberUser = await this.getUser(memberUserId);
            if (memberUser?.befiterId) {
              const today = new Date().toISOString().slice(0, 10);
              const activeMemberships = await db
                .select({ id: memberMemberships.membershipId })
                .from(memberMemberships)
                .where(
                  and(
                    eq(memberMemberships.befiterId, memberUser.befiterId),
                    eq(memberMemberships.status, "active"),
                    eq(memberMemberships.isFrozen, false),
                    gte(memberMemberships.endDate, today),
                  ),
                );
              hasActive = activeMemberships.length > 0;
            }
          } catch {
            hasActive = false;
          }

          const category: EnrichedConversation["category"] = hasActive
            ? "crm_active"
            : "crm_expired";

          // Display name override: brand + branch for CRM chats
          const displayFirstName =
            conv.brandName ??
            (conv.conversationType === "crm"
              ? "BeFiter"
              : (otherUser?.firstName ?? "BeFiter"));
          const displayLastName = conv.branchName
            ? ` · ${conv.branchName}`
            : conv.conversationType === "crm"
              ? "Support"
              : (otherUser?.lastName ?? "Support");

          return {
            id: conv.id,
            otherUser: {
              id: otherUser!.id,
              firstName: displayFirstName,
              lastName: displayLastName.replace(/^ · /, ""), // fallback stored as lastName suffix; UI can also render subtitle
              username: otherUser!.username,
              profilePhoto: activeProfile?.profilePhoto || null,
            },
            lastMessageContent: conv.lastMessageContent,
            lastMessageAt: conv.lastMessageAt,
            lastMessageSenderId: conv.lastMessageSenderId,
            unreadCount,
            category,
            relationshipStatus: "none",
            conversationType: "crm",
            brandStudioId: conv.brandStudioId ?? null,
            brandName: conv.brandName ?? null,
            branchId: conv.branchId ?? null,
            branchName: conv.branchName ?? null,
          } as EnrichedConversation;
        }

        // ── Regular direct-message conversations (unchanged) ─────────
        const friendship = await this.getFriendship(userId, otherUserId);
        const reverseFriendship = await this.getFriendship(otherUserId, userId);

        let category: EnrichedConversation["category"] = "request";
        let relationshipStatus: "follower" | "following" | "mutual" | "none" =
          "none";

        if (
          friendship?.status === "accepted" ||
          reverseFriendship?.status === "accepted"
        ) {
          category = "circle";

          if (
            friendship?.status === "accepted" &&
            reverseFriendship?.status === "accepted"
          ) {
            relationshipStatus = "mutual";
          } else if (friendship?.status === "accepted") {
            relationshipStatus = "following";
          } else if (reverseFriendship?.status === "accepted") {
            relationshipStatus = "follower";
          }
        }

        return {
          id: conv.id,
          otherUser: {
            id: otherUser!.id,
            firstName: otherUser!.firstName,
            lastName: otherUser!.lastName,
            username: otherUser!.username,
            profilePhoto: activeProfile?.profilePhoto || null,
          },
          lastMessageContent: conv.lastMessageContent,
          lastMessageAt: conv.lastMessageAt,
          lastMessageSenderId: conv.lastMessageSenderId,
          unreadCount,
          category,
          relationshipStatus,
          conversationType: "direct",
        } as EnrichedConversation;
      }),
    );

    return enriched;
  }

  // ─── CRM helpers ────────────────────────────────────────────────────

  private cachedCrmBotUserId: number | null = null;

  async getCrmBotUserId(): Promise<number> {
    if (this.cachedCrmBotUserId) return this.cachedCrmBotUserId;
    const [row] = await db
      .select({ value: appConfig.value })
      .from(appConfig)
      .where(eq(appConfig.key, "crm_bot_user_id"));
    const id = row ? parseInt(row.value, 10) : 0;
    this.cachedCrmBotUserId = id || null;
    return id;
  }

  async getOrCreateCrmConversation(params: {
    adminUserId: number;
    memberUserId: number;
    brandStudioId: string;
    branchId: string;
    branchName?: string;
    brandName?: string;
  }): Promise<{ conversation: Conversation; isNew: boolean }> {
    const {
      adminUserId,
      memberUserId,
      brandStudioId,
      branchId,
      branchName,
      brandName,
    } = params;

    const existing = await db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.conversationType, "crm"),
          eq(conversations.participant2Id, memberUserId),
          eq(conversations.brandStudioId, brandStudioId),
          eq(conversations.branchId, branchId),
        ),
      )
      .limit(1);

    if (existing[0]) {
      // Ensure admin has active assignment
      await this.ensureAdminAssignment(existing[0].id, adminUserId, "owner");
      return { conversation: existing[0], isNew: false };
    }

    const crmBotUserId = await this.getCrmBotUserId();
    const [created] = await db
      .insert(conversations)
      .values({
        participant1Id: crmBotUserId,
        participant2Id: memberUserId,
        conversationType: "crm",
        brandStudioId,
        branchId,
        branchName: branchName ?? null,
        brandName: brandName ?? null,
        isCrmActive: true,
      })
      .returning();

    await this.ensureAdminAssignment(created.id, adminUserId, "owner");

    return { conversation: created, isNew: true };
  }

  async ensureAdminAssignment(
    conversationId: number,
    adminUserId: number,
    role: "owner" | "assignee" | "observer" = "assignee",
  ): Promise<ConversationAdminAssignment> {
    // Deactivate any existing active row for (conversation, admin) pair
    await db
      .update(conversationAdminAssignments)
      .set({ isActive: false })
      .where(
        and(
          eq(conversationAdminAssignments.conversationId, conversationId),
          eq(conversationAdminAssignments.adminUserId, adminUserId),
          eq(conversationAdminAssignments.isActive, true),
        ),
      );

    // Look up admin row id for adminUsers link
    const adminUserRow = await db
      .select({ id: adminUsers.id })
      .from(adminUsers)
      .where(
        and(eq(adminUsers.userId, adminUserId), eq(adminUsers.isActive, true)),
      )
      .limit(1);

    const convo = await this.getConversationById(conversationId);

    const [row] = await db
      .insert(conversationAdminAssignments)
      .values({
        conversationId,
        adminUserId,
        adminUserRowId: adminUserRow[0]?.id ?? undefined,
        role,
        brandStudioId: convo?.brandStudioId ?? undefined,
        branchId: convo?.branchId ?? undefined,
        isActive: true,
      })
      .returning();
    return row;
  }

  async getAdminAccessibleConversations(
    adminUserId: number,
    adminRole: string,
    opts: {
      allowedStudioIds?: string[] | null;
      allowedBranchIds?: string[] | null;
    } = {},
  ): Promise<EnrichedConversation[]> {
    const superAdmin = adminRole === "super_admin";
    // Get all conversations where admin has active assignment (or ALL for super_admin if no scope)
    let convoIds: number[] = [];

    if (
      superAdmin &&
      (!opts.allowedStudioIds || opts.allowedStudioIds.length === 0)
    ) {
      const all = await db
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.conversationType, "crm"));
      convoIds = all.map((r) => r.id);
    } else {
      let scope: any[] = [];
      const q = db
        .select({ conversationId: conversationAdminAssignments.conversationId })
        .from(conversationAdminAssignments)
        .where(
          and(
            eq(conversationAdminAssignments.adminUserId, adminUserId),
            eq(conversationAdminAssignments.isActive, true),
          ),
        );
      // Also, for scoped admins, include conversations matching their allowed
      // studio/branch even if not explicitly assigned yet (for search-initiated opens)
      const rows = await q;
      const directIds = new Set(rows.map((r) => r.conversationId));

      if (opts.allowedStudioIds && opts.allowedStudioIds.length > 0) {
        const scoped = await db
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              eq(conversations.conversationType, "crm"),
              inArray(conversations.brandStudioId, opts.allowedStudioIds),
            ),
          );
        scoped.forEach((r) => directIds.add(r.id));
      }
      if (opts.allowedBranchIds && opts.allowedBranchIds.length > 0) {
        const scoped = await db
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              eq(conversations.conversationType, "crm"),
              inArray(conversations.branchId, opts.allowedBranchIds),
            ),
          );
        scoped.forEach((r) => directIds.add(r.id));
      }
      convoIds = [...directIds];
    }

    // Now re-use the existing enricher by fetching convos and calling
    // getUserConversations-style enrich. For simplicity we'll return raw
    // conversations enriched via getUserConversations using admin's userId
    // only for convo IDs that pass the scope check.
    const allAdminConvos = await this.getUserConversations(adminUserId);
    const adminAsParticipant = new Set(allAdminConvos.map((c) => c.id));
    // Convos admin hasn't sent to yet: admin is not participant. Bot user is participant1.
    // Use admin to enrich list anyway by building synthetic list:
    const byId = new Map<number, EnrichedConversation>();
    allAdminConvos.forEach((c) => byId.set(c.id, c));
    for (const cid of convoIds) {
      if (byId.has(cid)) continue;
      // Build enriched for admin
      const conv = await this.getConversationById(cid);
      if (!conv) continue;
      const memberUserId = conv.participant2Id;
      const memberUser = await this.getUser(memberUserId);
      const memberProfile = memberUserId
        ? await this.getActiveUserProfile(memberUserId)
        : null;
      const hasActive =
        conv.conversationType === "crm"
          ? await (async () => {
              if (!memberUser?.befiterId) return false;
              const today = new Date().toISOString().slice(0, 10);
              const rows = await db
                .select()
                .from(memberMemberships)
                .where(
                  and(
                    eq(memberMemberships.befiterId, memberUser.befiterId),
                    eq(memberMemberships.status, "active"),
                    eq(memberMemberships.isFrozen, false),
                    gte(memberMemberships.endDate, today),
                  ),
                )
                .limit(1);
              return rows.length > 0;
            })()
          : false;
      byId.set(cid, {
        id: conv.id,
        otherUser: {
          id: memberUser?.id ?? 0,
          firstName: memberUser?.firstName ?? "Unknown",
          lastName: memberUser?.lastName ?? "Member",
          username: memberUser?.username ?? null,
          profilePhoto: memberProfile?.profilePhoto ?? null,
        },
        lastMessageContent: conv.lastMessageContent,
        lastMessageAt: conv.lastMessageAt,
        lastMessageSenderId: conv.lastMessageSenderId,
        unreadCount: conv.unreadCountUser1, // bot user's unread count represents CRM side
        category: hasActive ? "crm_active" : "crm_expired",
        relationshipStatus: "none",
        conversationType: "crm",
        brandStudioId: conv.brandStudioId ?? null,
        brandName: conv.brandName ?? null,
        branchId: conv.branchId ?? null,
        branchName: conv.branchName ?? null,
      });
    }
    return [...byId.values()].sort(
      (a, b) =>
        (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0),
    );
  }

  async searchMembersForAdmin(
    adminRole: string,
    opts: {
      search?: string;
      studioId?: string;
      branchId?: string;
      membershipStatus?: string;
      allowedStudioIds?: string[] | null;
      allowedBranchIds?: string[] | null;
      limit?: number;
    } = {},
  ) {
    const limit = opts.limit ?? 50;
    const search = opts.search?.trim();
    const superAdmin = adminRole === "super_admin";

    // Start with memberships + join users + memberProfiles
    const whereClauses: any[] = [];
    if (opts.membershipStatus)
      whereClauses.push(eq(memberMemberships.status, opts.membershipStatus));
    if (opts.studioId)
      whereClauses.push(eq(memberMemberships.studioId, opts.studioId));
    if (opts.branchId)
      whereClauses.push(eq(memberMemberships.branchId, opts.branchId));

    if (!superAdmin) {
      const scopePreds: any[] = [];
      if (opts.allowedStudioIds && opts.allowedStudioIds.length > 0) {
        scopePreds.push(
          inArray(memberMemberships.studioId, opts.allowedStudioIds),
        );
      }
      if (opts.allowedBranchIds && opts.allowedBranchIds.length > 0) {
        scopePreds.push(
          inArray(memberMemberships.branchId, opts.allowedBranchIds),
        );
      }
      if (scopePreds.length === 0) {
        // No scope set for non-super admin → no access to ANY members
        return [];
      }
      whereClauses.push(or(...scopePreds));
    }

    let query = db
      .selectDistinctOn([memberMemberships.befiterId], {
        befiterId: memberMemberships.befiterId,
        studioId: memberMemberships.studioId,
        studioName: memberMemberships.studioName,
        branchId: memberMemberships.branchId,
        brandName: memberMemberships.brandName,
        planName: memberMemberships.planName,
        status: memberMemberships.status,
        endDate: memberMemberships.endDate,
        isFrozen: memberMemberships.isFrozen,
        userId: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        email: users.email,
        userIsActive: users.isActive,
        profilePhoto: activeUserProfiles.profilePhoto,
      })
      .from(memberMemberships)
      .leftJoin(users, eq(users.befiterId, memberMemberships.befiterId))
      .leftJoin(activeUserProfiles, eq(activeUserProfiles.userId, users.id));

    if (whereClauses.length > 0) {
      query = query.where(and(...whereClauses)) as any;
    }

    // Prefilter by search (can't do distinctOn with ILIKE in select cleanly)
    type Row = {
      befiterId: string | null;
      studioId: string | null;
      studioName: string | null;
      branchId: string | null;
      brandName: string | null;
      planName: string | null;
      status: string;
      endDate: string | null;
      isFrozen: boolean;
      userId: number | null;
      firstName: string | null;
      lastName: string | null;
      email: string | null;
      userIsActive: boolean | null;
      profilePhoto: string | null;
    };
    let rows = (await query.limit(200)) as Row[];

    if (search) {
      const needle = search.toLowerCase();
      rows = rows.filter(
        (r) =>
          (r.firstName ?? "").toLowerCase().includes(needle) ||
          (r.lastName ?? "").toLowerCase().includes(needle) ||
          (r.email ?? "").toLowerCase().includes(needle) ||
          (r.befiterId ?? "").toLowerCase().includes(needle) ||
          (r.studioName ?? "").toLowerCase().includes(needle) ||
          (r.planName ?? "").toLowerCase().includes(needle),
      );
    }
    return rows.slice(0, limit);
  }

  async updateConversation(
    id: number,
    updates: Partial<InsertConversation>,
  ): Promise<Conversation | undefined> {
    const [updated] = await db
      .update(conversations)
      .set(updates)
      .where(eq(conversations.id, id))
      .returning();
    return updated || undefined;
  }

  // User Settings methods
  async getUserSettings(userId: number): Promise<UserSettings | undefined> {
    const [settings] = await db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId));
    return settings || undefined;
  }

  async createUserSettings(
    settings: InsertUserSettings,
  ): Promise<UserSettings> {
    const [created] = await db
      .insert(userSettings)
      .values(settings)
      .returning();
    return created;
  }

  async updateUserSettings(
    userId: number,
    updates: Partial<InsertUserSettings>,
  ): Promise<UserSettings | undefined> {
    const [updated] = await db
      .update(userSettings)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(userSettings.userId, userId))
      .returning();
    return updated || undefined;
  }

  // AI Coach Chat methods
  async createAiCoachMessage(
    message: InsertAiCoachMessage,
  ): Promise<AiCoachMessage> {
    const [created] = await db
      .insert(aiCoachMessages)
      .values(message)
      .returning();
    return created;
  }

  async getAiCoachMessages(userId: number): Promise<AiCoachMessage[]> {
    // Calculate 24 hours ago timestamp
    const twentyFourHoursAgo = new Date();
    twentyFourHoursAgo.setHours(twentyFourHoursAgo.getHours() - 24);

    // Auto-cleanup: Delete messages older than 24 hours for this user
    await db
      .delete(aiCoachMessages)
      .where(
        and(
          eq(aiCoachMessages.userId, userId),
          lt(aiCoachMessages.createdAt, twentyFourHoursAgo),
        ),
      );

    // Fetch only messages from the last 24 hours
    return await db
      .select()
      .from(aiCoachMessages)
      .where(
        and(
          eq(aiCoachMessages.userId, userId),
          gt(aiCoachMessages.createdAt, twentyFourHoursAgo),
        ),
      )
      .orderBy(aiCoachMessages.createdAt);
  }

  async clearAiCoachHistory(userId: number): Promise<void> {
    await db.delete(aiCoachMessages).where(eq(aiCoachMessages.userId, userId));
  }

  // Admin user query functions
  async getAdminUserByEmail(email: string): Promise<any | undefined> {
    const [admin] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.email, email))
      .limit(1);
    return admin || undefined;
  }

  async getAdminUserById(id: number): Promise<User | undefined> {
    const [admin] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.id, id))
      .limit(1);
    return admin as unknown as User | undefined;
  }

  // ========================================
  // WILDWALKERS METHODS
  // ========================================

  // Categories
  async getWildWalkerCategories(): Promise<WildwalkerCategory[]> {
    return await db
      .select()
      .from(wildwalkerCategories)
      .where(eq(wildwalkerCategories.isActive, true))
      .orderBy(wildwalkerCategories.targetDistanceKm);
  }

  async getWildWalkerCategory(
    id: number,
  ): Promise<WildwalkerCategory | undefined> {
    const [category] = await db
      .select()
      .from(wildwalkerCategories)
      .where(eq(wildwalkerCategories.id, id))
      .limit(1);
    return category || undefined;
  }

  async createWildWalkerCategory(
    category: InsertWildwalkerCategory,
  ): Promise<WildwalkerCategory> {
    const [created] = await db
      .insert(wildwalkerCategories)
      .values(category)
      .returning();
    return created;
  }

  // Locations
  async getWildWalkerLocations(): Promise<WildwalkerLocation[]> {
    return await db
      .select()
      .from(wildwalkerLocations)
      .where(eq(wildwalkerLocations.isActive, true))
      .orderBy(wildwalkerLocations.city);
  }

  async getWildWalkerLocationsByCity(
    city: string,
  ): Promise<WildwalkerLocation[]> {
    const trimmedCity = city.trim();
    if (!trimmedCity || trimmedCity.length < 2) {
      return [];
    }

    return await db
      .select()
      .from(wildwalkerLocations)
      .where(
        and(
          or(
            ilike(wildwalkerLocations.city, `%${trimmedCity}%`),
            ilike(wildwalkerLocations.area, `%${trimmedCity}%`),
            ilike(wildwalkerLocations.locality, `%${trimmedCity}%`),
          ),
          eq(wildwalkerLocations.isActive, true),
        ),
      )
      .orderBy(wildwalkerLocations.city, wildwalkerLocations.area)
      .limit(50);
  }

  async getWildWalkerLocationsByPincode(
    pincode: string,
  ): Promise<WildwalkerLocation[]> {
    const trimmedPincode = pincode.trim();
    if (!trimmedPincode || trimmedPincode.length < 3) {
      return [];
    }

    return await db
      .select()
      .from(wildwalkerLocations)
      .where(
        and(
          like(wildwalkerLocations.pincode, `${trimmedPincode}%`),
          eq(wildwalkerLocations.isActive, true),
        ),
      )
      .orderBy(asc(wildwalkerLocations.pincode), asc(wildwalkerLocations.area))
      .limit(50);
  }

  async getWildWalkerLocation(
    id: number,
  ): Promise<WildwalkerLocation | undefined> {
    const [location] = await db
      .select()
      .from(wildwalkerLocations)
      .where(eq(wildwalkerLocations.id, id))
      .limit(1);
    return location || undefined;
  }

  async createWildWalkerLocation(
    location: InsertWildwalkerLocation,
  ): Promise<WildwalkerLocation> {
    // Check if location already exists by pincode
    const existing = await db
      .select()
      .from(wildwalkerLocations)
      .where(
        and(
          location.pincode
            ? eq(wildwalkerLocations.pincode, location.pincode)
            : sql`TRUE`,
          eq(wildwalkerLocations.city, location.city),
        ),
      )
      .limit(1);

    if (existing.length > 0) {
      return existing[0];
    }

    const [created] = await db
      .insert(wildwalkerLocations)
      .values(location)
      .returning();
    return created;
  }

  // Memberships
  async createWildWalkerMembership(
    membership: InsertWildwalkerMembership,
  ): Promise<WildwalkerMembership> {
    const [created] = await db
      .insert(wildwalkerMemberships)
      .values(membership)
      .returning();
    return created;
  }

  async getWildWalkerMembership(
    userId: number,
  ): Promise<WildwalkerMembership | undefined> {
    const [membership] = await db
      .select()
      .from(wildwalkerMemberships)
      .where(eq(wildwalkerMemberships.userId, userId))
      .limit(1);
    return membership || undefined;
  }

  async updateWildWalkerMembership(
    userId: number,
    updates: Partial<InsertWildwalkerMembership>,
  ): Promise<WildwalkerMembership | undefined> {
    const [updated] = await db
      .update(wildwalkerMemberships)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(wildwalkerMemberships.userId, userId))
      .returning();
    return updated || undefined;
  }

  async getWildWalkerMemberCountByPincode(pincode: string): Promise<number> {
    const result = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(wildwalkerMemberships)
      .where(eq(wildwalkerMemberships.pincode, pincode));
    return result[0]?.count || 0;
  }

  // Sessions
  async createWildWalkerSession(
    session: InsertWildwalkerSession,
  ): Promise<WildwalkerSession> {
    const result = await this.createWildWalkerSessionIfNoneActive(session);
    return result.session;
  }

  async createWildWalkerSessionIfNoneActive(
    session: InsertWildwalkerSession,
  ): Promise<{ created: boolean; session: WildwalkerSession }> {
    return db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(${session.userId}, 582741)`,
      );
      const [active] = await tx
        .select()
        .from(wildwalkerSessions)
        .where(
          and(
            eq(wildwalkerSessions.userId, session.userId),
            eq(wildwalkerSessions.status, "in_progress"),
          ),
        )
        .orderBy(desc(wildwalkerSessions.startedAt))
        .limit(1);

      if (active) return { created: false, session: active };

      const [created] = await tx
        .insert(wildwalkerSessions)
        .values(session)
        .returning();
      return { created: true, session: created };
    });
  }

  async getActiveWildWalkerSession(
    userId: number,
  ): Promise<WildwalkerSession | undefined> {
    const [session] = await db
      .select()
      .from(wildwalkerSessions)
      .where(
        and(
          eq(wildwalkerSessions.userId, userId),
          eq(wildwalkerSessions.status, "in_progress"),
        ),
      )
      .orderBy(desc(wildwalkerSessions.startedAt))
      .limit(1);
    return session || undefined;
  }

  async getWildWalkerSession(
    id: number,
  ): Promise<WildwalkerSession | undefined> {
    const [session] = await db
      .select()
      .from(wildwalkerSessions)
      .where(eq(wildwalkerSessions.id, id))
      .limit(1);
    return session || undefined;
  }

  async updateWildWalkerSession(
    id: number,
    updates: Partial<InsertWildwalkerSession>,
  ): Promise<WildwalkerSession | undefined> {
    const [updated] = await db
      .update(wildwalkerSessions)
      .set(updates)
      .where(eq(wildwalkerSessions.id, id))
      .returning();
    return updated || undefined;
  }

  async getUserWildWalkerSessions(
    userId: number,
    limit: number = 50,
  ): Promise<WildwalkerSession[]> {
    return await db
      .select()
      .from(wildwalkerSessions)
      .where(eq(wildwalkerSessions.userId, userId))
      .orderBy(desc(wildwalkerSessions.completedAt))
      .limit(limit);
  }

  async getTodayWildWalkerSession(
    userId: number,
  ): Promise<WildwalkerSession | undefined> {
    const today = new Date().toISOString().split("T")[0];
    const [session] = await db
      .select()
      .from(wildwalkerSessions)
      .where(
        and(
          eq(wildwalkerSessions.userId, userId),
          eq(wildwalkerSessions.sessionDate, today),
        ),
      )
      .limit(1);
    return session || undefined;
  }

  // Trackpoints
  async createWildWalkerTrackpoint(
    trackpoint: InsertWildwalkerTrackpoint,
  ): Promise<WildwalkerTrackpoint> {
    const [created] = await db
      .insert(wildwalkerTrackpoints)
      .values(trackpoint)
      .returning();
    return created;
  }

  async createWildWalkerTrackpoints(
    trackpoints: InsertWildwalkerTrackpoint[],
  ): Promise<WildwalkerTrackpoint[]> {
    if (trackpoints.length === 0) return [];
    const sessionId = trackpoints[0].sessionId;
    const uniqueTrackpoints = Array.from(
      new Map(
        trackpoints.map((trackpoint) => [
          `${trackpoint.sessionId}:${trackpoint.sequence}`,
          trackpoint,
        ]),
      ).values(),
    );
    if (uniqueTrackpoints.some((trackpoint) => trackpoint.sessionId !== sessionId)) {
      throw new Error("A trackpoint batch must belong to one walk session.");
    }

    return db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(${sessionId}, 582742)`,
      );
      const sequences = uniqueTrackpoints.map((trackpoint) => trackpoint.sequence);
      const existing = await tx
        .select({ sequence: wildwalkerTrackpoints.sequence })
        .from(wildwalkerTrackpoints)
        .where(
          and(
            eq(wildwalkerTrackpoints.sessionId, sessionId),
            inArray(wildwalkerTrackpoints.sequence, sequences),
          ),
        );
      const existingSequences = new Set(existing.map((point) => point.sequence));
      const missing = uniqueTrackpoints.filter(
        (trackpoint) => !existingSequences.has(trackpoint.sequence),
      );

      return missing.length > 0
        ? tx.insert(wildwalkerTrackpoints).values(missing).returning()
        : [];
    });
  }

  async getSessionTrackpoints(
    sessionId: number,
  ): Promise<WildwalkerTrackpoint[]> {
    const points = await db
      .select()
      .from(wildwalkerTrackpoints)
      .where(eq(wildwalkerTrackpoints.sessionId, sessionId))
      .orderBy(wildwalkerTrackpoints.sequence);
    const bySequence = new Map<number, WildwalkerTrackpoint>();
    for (const point of points) {
      if (!bySequence.has(point.sequence)) bySequence.set(point.sequence, point);
    }
    return Array.from(bySequence.values());
  }

  // Calories Burn Data
  async getWildWalkerCaloriesBurnData(): Promise<WildwalkerCaloriesBurn[]> {
    return await db
      .select()
      .from(wildwalkerCaloriesBurn)
      .orderBy(wildwalkerCaloriesBurn.speedKmh);
  }

  async getWildWalkerCaloriesBurnBySpeed(
    speedKmh: number,
  ): Promise<WildwalkerCaloriesBurn | undefined> {
    const allData = await this.getWildWalkerCaloriesBurnData();
    // Find closest speed match
    let closest = allData[0];
    let minDiff = Math.abs(
      parseFloat(allData[0].speedKmh.toString()) - speedKmh,
    );

    for (const data of allData) {
      const diff = Math.abs(parseFloat(data.speedKmh.toString()) - speedKmh);
      if (diff < minDiff) {
        minDiff = diff;
        closest = data;
      }
    }
    return closest;
  }

  // Partners
  async getWildWalkerPartners(
    locationId?: number,
  ): Promise<WildwalkerPartner[]> {
    if (locationId) {
      return await db
        .select()
        .from(wildwalkerPartners)
        .where(
          and(
            eq(wildwalkerPartners.locationId, locationId),
            eq(wildwalkerPartners.isActive, true),
          ),
        );
    }
    return await db
      .select()
      .from(wildwalkerPartners)
      .where(eq(wildwalkerPartners.isActive, true));
  }

  async getWildWalkerPartner(
    id: number,
  ): Promise<WildwalkerPartner | undefined> {
    const [partner] = await db
      .select()
      .from(wildwalkerPartners)
      .where(eq(wildwalkerPartners.id, id))
      .limit(1);
    return partner || undefined;
  }

  async createWildWalkerPartner(
    partner: InsertWildwalkerPartner,
  ): Promise<WildwalkerPartner> {
    const [created] = await db
      .insert(wildwalkerPartners)
      .values(partner)
      .returning();
    return created;
  }

  // Rewards
  async createWildWalkerReward(
    reward: InsertWildwalkerReward,
  ): Promise<WildwalkerReward> {
    const [created] = await db
      .insert(wildwalkerRewards)
      .values(reward)
      .returning();
    return created;
  }

  async getUserWildWalkerRewards(
    membershipId: number,
  ): Promise<WildwalkerReward[]> {
    return await db
      .select()
      .from(wildwalkerRewards)
      .where(eq(wildwalkerRewards.membershipId, membershipId))
      .orderBy(desc(wildwalkerRewards.earnedAt));
  }

  async redeemWildWalkerReward(
    id: number,
  ): Promise<WildwalkerReward | undefined> {
    const [redeemed] = await db
      .update(wildwalkerRewards)
      .set({
        status: "redeemed",
        redeemedAt: new Date(),
      })
      .where(eq(wildwalkerRewards.id, id))
      .returning();
    return redeemed || undefined;
  }

  // Leaderboards
  async getWildWalkerLeaderboard(
    scope: string,
    scopeValue?: string,
    limit: number = 100,
  ): Promise<WildwalkerLeaderboard[]> {
    const conditions = [eq(wildwalkerLeaderboards.scope, scope)];
    if (scopeValue) {
      conditions.push(eq(wildwalkerLeaderboards.scopeValue, scopeValue));
    }

    return await db
      .select()
      .from(wildwalkerLeaderboards)
      .where(and(...conditions))
      .orderBy(wildwalkerLeaderboards.rank)
      .limit(limit);
  }

  async getUserLeaderboardRank(
    userId: number,
    scope: string,
    scopeValue?: string,
  ): Promise<number | null> {
    const conditions = [
      eq(wildwalkerLeaderboards.userId, userId),
      eq(wildwalkerLeaderboards.scope, scope),
    ];
    if (scopeValue) {
      conditions.push(eq(wildwalkerLeaderboards.scopeValue, scopeValue));
    }

    const [entry] = await db
      .select()
      .from(wildwalkerLeaderboards)
      .where(and(...conditions))
      .limit(1);

    return entry?.rank ?? null;
  }

  async updateWildWalkerLeaderboard(
    leaderboard: InsertWildwalkerLeaderboard,
  ): Promise<WildwalkerLeaderboard> {
    const [updated] = await db
      .insert(wildwalkerLeaderboards)
      .values({ ...leaderboard, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: [wildwalkerLeaderboards.scope, wildwalkerLeaderboards.userId],
        set: { ...leaderboard, updatedAt: new Date() },
      })
      .returning();
    return updated;
  }

  async refreshLeaderboards(): Promise<void> {
    // This would be called by a cron job to recalculate all leaderboards
    // Implementation would be complex - placeholder for now
    // Would calculate scores for all users and update leaderboard table
  }

  // Milestones
  async getWildWalkerMilestones(): Promise<WildwalkerMilestone[]> {
    return await db
      .select()
      .from(wildwalkerMilestones)
      .where(eq(wildwalkerMilestones.isActive, true))
      .orderBy(wildwalkerMilestones.sortOrder);
  }

  async getUserMilestoneProgress(
    membershipId: number,
  ): Promise<WildwalkerMilestoneProgress[]> {
    return await db
      .select()
      .from(wildwalkerMilestoneProgress)
      .where(eq(wildwalkerMilestoneProgress.membershipId, membershipId));
  }

  async updateMilestoneProgress(
    membershipId: number,
    milestoneId: number,
    progress: number,
  ): Promise<WildwalkerMilestoneProgress | undefined> {
    const [updated] = await db
      .insert(wildwalkerMilestoneProgress)
      .values({
        membershipId,
        milestoneId,
        progress: progress.toString(),
        targetValue: "0", // Will be updated based on milestone criteria
        isCompleted: false,
      })
      .onConflictDoUpdate({
        target: [
          wildwalkerMilestoneProgress.membershipId,
          wildwalkerMilestoneProgress.milestoneId,
        ],
        set: { progress: progress.toString() },
      })
      .returning();
    return updated || undefined;
  }

  // Challenges
  async getActiveWildWalkerChallenges(
    scope?: string,
    scopeValue?: string,
  ): Promise<WildwalkerChallenge[]> {
    const conditions = [eq(wildwalkerChallenges.status, "active")];
    if (scope) {
      conditions.push(eq(wildwalkerChallenges.scope, scope));
    }
    if (scopeValue) {
      conditions.push(eq(wildwalkerChallenges.scopeValue, scopeValue));
    }

    return await db
      .select()
      .from(wildwalkerChallenges)
      .where(and(...conditions))
      .orderBy(wildwalkerChallenges.endDate);
  }

  async getWildWalkerChallenge(
    id: number,
  ): Promise<WildwalkerChallenge | undefined> {
    const [challenge] = await db
      .select()
      .from(wildwalkerChallenges)
      .where(eq(wildwalkerChallenges.id, id))
      .limit(1);
    return challenge || undefined;
  }

  async createWildWalkerChallenge(
    challenge: InsertWildwalkerChallenge,
  ): Promise<WildwalkerChallenge> {
    const [created] = await db
      .insert(wildwalkerChallenges)
      .values(challenge)
      .returning();
    return created;
  }

  async joinWildWalkerChallenge(
    challengeId: number,
    membershipId: number,
  ): Promise<WildwalkerChallengeParticipant> {
    const [participant] = await db
      .insert(wildwalkerChallengeParticipants)
      .values({
        challengeId,
        membershipId,
        contribution: "0",
      })
      .returning();

    // Update participant count
    await db
      .update(wildwalkerChallenges)
      .set({
        participantCount: sql`${wildwalkerChallenges.participantCount} + 1`,
      })
      .where(eq(wildwalkerChallenges.id, challengeId));

    return participant;
  }

  async updateChallengeContribution(
    challengeId: number,
    membershipId: number,
    contribution: number,
  ): Promise<WildwalkerChallengeParticipant | undefined> {
    const [updated] = await db
      .update(wildwalkerChallengeParticipants)
      .set({
        contribution: contribution.toString(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(wildwalkerChallengeParticipants.challengeId, challengeId),
          eq(wildwalkerChallengeParticipants.membershipId, membershipId),
        ),
      )
      .returning();
    return updated || undefined;
  }

  async leaveWildWalkerChallenge(
    challengeId: number,
    membershipId: number,
  ): Promise<void> {
    await db
      .delete(wildwalkerChallengeParticipants)
      .where(
        and(
          eq(wildwalkerChallengeParticipants.challengeId, challengeId),
          eq(wildwalkerChallengeParticipants.membershipId, membershipId),
        ),
      );

    // Update participant count
    await db
      .update(wildwalkerChallenges)
      .set({
        participantCount: sql`${wildwalkerChallenges.participantCount} - 1`,
      })
      .where(eq(wildwalkerChallenges.id, challengeId));
  }

  async getUserJoinedChallenges(membershipId: number): Promise<number[]> {
    const participants = await db
      .select({ challengeId: wildwalkerChallengeParticipants.challengeId })
      .from(wildwalkerChallengeParticipants)
      .where(eq(wildwalkerChallengeParticipants.membershipId, membershipId));

    return participants.map((p) => p.challengeId);
  }

  async deactivateWildWalkerMembership(
    userId: number,
  ): Promise<WildwalkerMembership | undefined> {
    const [updated] = await db
      .update(wildwalkerMemberships)
      .set({
        status: "inactive",
        updatedAt: new Date(),
      })
      .where(eq(wildwalkerMemberships.userId, userId))
      .returning();
    return updated || undefined;
  }
}

// ── Community Hubs DatabaseStorage methods ──────────────────────────────────
DatabaseStorage.prototype.createCommunityHub = async function (
  data: InsertCommunityHub,
  creatorId?: number,
): Promise<CommunityHub> {
  const [hub] = await db
    .insert(communityHubs)
    .values({
      ...data,
      createdByUserId: creatorId,
      memberCount: creatorId ? 1 : 0,
    })
    .returning();

  if (creatorId) {
    await db.insert(communityHubMembers).values({
      communityHubId: hub.id,
      userId: creatorId,
      role: "owner",
      status: "active",
      accessSource: "manual",
    });
  }

  return hub;
};

DatabaseStorage.prototype.getCommunityHubById = async function (
  id: number,
): Promise<CommunityHub | undefined> {
  const [hub] = await db
    .select()
    .from(communityHubs)
    .where(eq(communityHubs.id, id))
    .limit(1);
  return hub || undefined;
};

DatabaseStorage.prototype.getCommunityHubByExternalId = async function (
  externalId: string,
): Promise<CommunityHub | undefined> {
  const [hub] = await db
    .select()
    .from(communityHubs)
    .where(eq(communityHubs.externalCommunityId, externalId))
    .limit(1);
  return hub || undefined;
};

DatabaseStorage.prototype.updateCommunityHub = async function (
  id: number,
  updates: Partial<InsertCommunityHub>,
): Promise<CommunityHub | undefined> {
  const [hub] = await db
    .update(communityHubs)
    .set({
      ...updates,
      updatedAt: new Date(),
    })
    .where(eq(communityHubs.id, id))
    .returning();
  return hub || undefined;
};

DatabaseStorage.prototype.archiveCommunityHub = async function (
  id: number,
): Promise<boolean> {
  const [hub] = await db
    .update(communityHubs)
    .set({
      status: "archived",
      archivedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(communityHubs.id, id))
    .returning();
  return Boolean(hub);
};

DatabaseStorage.prototype.deleteCommunityHub = async function (
  id: number,
): Promise<boolean> {
  const [deleted] = await db
    .delete(communityHubs)
    .where(eq(communityHubs.id, id))
    .returning({ id: communityHubs.id });
  return Boolean(deleted);
};

DatabaseStorage.prototype.listCommunityHubsForUser = async function (
  userId: number,
  scopeOrOpts: "mine" | "all" | { scope?: "mine" | "all" } = "mine",
): Promise<
  Array<
    CommunityHub & {
      membership?: CommunityHubMember | null;
      unreadAnnouncementsCount?: number;
      groupCount?: number;
    }
  >
> {
  const scope =
    typeof scopeOrOpts === "object" && scopeOrOpts !== null
      ? scopeOrOpts.scope || "mine"
      : scopeOrOpts || "mine";

  if (scope === "mine") {
    // Earlier legacy accepts left private-group invitees pending even after
    // marking the invite accepted. Repair only that exact historical state.
    await db.execute(sql`
      with repaired as (
        update community_members gm set status = 'active'
        from communities g
        where gm.community_id = g.id and gm.user_id = ${userId}
          and gm.status = 'pending' and g.status = 'active'
          and g.external_group_id is null
          and (g.parent_community_id is null or exists (
            select 1 from community_hubs h where h.id = g.parent_community_id and h.type <> 'studio' and h.status = 'active'
          ))
          and exists (
            select 1 from community_invites i where i.invitee_user_id = gm.user_id
              and coalesce(i.group_id, i.community_id) = gm.community_id and i.status = 'accepted'
          )
        returning gm.community_id
      )
      update communities g set member_count = (
        select count(*)::int from community_members m where m.community_id = g.id and m.status = 'active'
      ) + 1 where g.id in (select community_id from repaired)
    `);
    // Repair legacy child invitations that granted a social group but omitted
    // its parent. Never restore explicitly left/banned parent memberships.
    await db.execute(sql`
      with repaired as (
        insert into community_hub_members (community_hub_id, user_id, role, status, access_source)
        select distinct h.id, cast(${userId} as integer), 'member', 'active', 'invitation'
        from community_members gm
        join communities g on g.id = gm.community_id
        join community_hubs h on h.id = g.parent_community_id
        where gm.user_id = ${userId} and gm.status = 'active'
          and h.type <> 'studio' and h.status = 'active'
          and g.status = 'active' and g.external_group_id is null
        on conflict (community_hub_id, user_id) do nothing
        returning community_hub_id
      )
      update community_hubs h set
        member_count = (select count(*)::int from community_hub_members m where m.community_hub_id = h.id and m.status = 'active') + 1,
        updated_at = now()
      where h.id in (select community_hub_id from repaired)
    `);
    // Strictly query active memberships for current user
    const memberRows = await db
      .select({
        hub: communityHubs,
        membership: communityHubMembers,
      })
      .from(communityHubMembers)
      .innerJoin(
        communityHubs,
        eq(communityHubMembers.communityHubId, communityHubs.id),
      )
      .where(
        and(
          eq(communityHubMembers.userId, userId),
          eq(communityHubMembers.status, "active"),
          eq(communityHubs.status, "active"),
        ),
      );

    const results: Array<
      CommunityHub & {
        membership?: CommunityHubMember | null;
        unreadAnnouncementsCount?: number;
        groupCount?: number;
      }
    > = [];

    const seenHubIds = new Set<number>();
    for (const row of memberRows) {
      if (seenHubIds.has(row.hub.id)) continue;
      seenHubIds.add(row.hub.id);

      // Count child groups in communities
      const [groupCountResult] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(communities)
        .where(
          and(
            eq(communities.parentCommunityId, row.hub.id),
            eq(communities.status, "active"),
          ),
        );

      // Count unread announcements
      let unreadAnnouncementsCount = 0;
      const lastRead = row.membership.lastReadAnnouncementAt;
      const unreadCondition = lastRead
        ? and(
            eq(communityMessages.communityHubId, row.hub.id),
            eq(communityMessages.isAnnouncement, true),
            gt(communityMessages.createdAt, lastRead),
          )
        : and(
            eq(communityMessages.communityHubId, row.hub.id),
            eq(communityMessages.isAnnouncement, true),
          );

      const [unreadAnnounceResult] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(communityMessages)
        .where(unreadCondition);

      unreadAnnouncementsCount = unreadAnnounceResult?.count || 0;

      results.push({
        ...row.hub,
        membership: row.membership,
        unreadAnnouncementsCount,
        groupCount: groupCountResult?.count || 0,
      });
    }

    return results;
  } else {
    // scope === "all": return active public/discoverable hubs
    const allHubs = await db
      .select()
      .from(communityHubs)
      .where(
        and(
          eq(communityHubs.status, "active"),
          inArray(communityHubs.visibility, ["public", "discoverable"]),
        ),
      )
      .orderBy(desc(communityHubs.id));

    const results: Array<
      CommunityHub & {
        membership?: CommunityHubMember | null;
        unreadAnnouncementsCount?: number;
        groupCount?: number;
      }
    > = [];

    for (const hub of allHubs) {
      const [membership] = await db
        .select()
        .from(communityHubMembers)
        .where(
          and(
            eq(communityHubMembers.communityHubId, hub.id),
            eq(communityHubMembers.userId, userId),
          ),
        )
        .limit(1);

      const [groupCountResult] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(communities)
        .where(
          and(
            eq(communities.parentCommunityId, hub.id),
            eq(communities.status, "active"),
          ),
        );

      results.push({
        ...hub,
        membership: membership || null,
        unreadAnnouncementsCount: 0,
        groupCount: groupCountResult?.count || 0,
      });
    }
    return results;
  }
};

DatabaseStorage.prototype.discoverCommunityHubs = async function (opts: {
  query?: string;
  cursor?: number;
  limit?: number;
}): Promise<{
  communities: CommunityHub[];
  nextCursor?: number;
  total: number;
}> {
  const limit = Math.min(Math.max(opts.limit || 20, 1), 50);
  const conditions = [
    inArray(communityHubs.type, ["private", "public"]),
    eq(communityHubs.status, "active"),
    inArray(communityHubs.visibility, ["public", "discoverable"]),
  ];

  if (opts.query && opts.query.trim()) {
    const q = `%${opts.query.trim()}%`;
    conditions.push(
      or(ilike(communityHubs.name, q), ilike(communityHubs.description, q))!,
    );
  }

  if (opts.cursor) {
    conditions.push(lt(communityHubs.id, opts.cursor));
  }

  const [countResult] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(communityHubs)
    .where(and(...conditions.slice(0, opts.cursor ? -1 : undefined)));

  const rows = await db
    .select()
    .from(communityHubs)
    .where(and(...conditions))
    .orderBy(desc(communityHubs.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? items[items.length - 1].id : undefined;

  return {
    communities: items,
    nextCursor,
    total: countResult?.count || 0,
  };
};

DatabaseStorage.prototype.addCommunityHubMember = async function (
  data: InsertCommunityHubMember,
): Promise<CommunityHubMember> {
  const [member] = await db
    .insert(communityHubMembers)
    .values(data)
    .onConflictDoUpdate({
      target: [communityHubMembers.communityHubId, communityHubMembers.userId],
      set: {
        role: sql`excluded.role`,
        status: sql`excluded.status`,
        accessSource: sql`excluded.access_source`,
        accessStartsAt: sql`excluded.access_starts_at`,
        accessEndsAt: sql`excluded.access_ends_at`,
        updatedAt: new Date(),
      },
    })
    .returning();

  // update memberCount
  const [activeCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(communityHubMembers)
    .where(
      and(
        eq(communityHubMembers.communityHubId, data.communityHubId),
        eq(communityHubMembers.status, "active"),
      ),
    );

  await db
    .update(communityHubs)
    .set({ memberCount: activeCount?.count || 0, updatedAt: new Date() })
    .where(eq(communityHubs.id, data.communityHubId));

  return member;
};

DatabaseStorage.prototype.getCommunityHubMember = async function (
  hubId: number,
  userId: number,
): Promise<CommunityHubMember | undefined> {
  const [m] = await db
    .select()
    .from(communityHubMembers)
    .where(
      and(
        eq(communityHubMembers.communityHubId, hubId),
        eq(communityHubMembers.userId, userId),
      ),
    )
    .limit(1);
  return m || undefined;
};

DatabaseStorage.prototype.updateCommunityHubMember = async function (
  hubId: number,
  userId: number,
  updates: Partial<InsertCommunityHubMember>,
): Promise<CommunityHubMember | undefined> {
  const [updated] = await db
    .update(communityHubMembers)
    .set({
      ...updates,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(communityHubMembers.communityHubId, hubId),
        eq(communityHubMembers.userId, userId),
      ),
    )
    .returning();
  return updated || undefined;
};

DatabaseStorage.prototype.removeCommunityHubMember = async function (
  hubId: number,
  userId: number,
): Promise<boolean> {
  const [removed] = await db
    .delete(communityHubMembers)
    .where(
      and(
        eq(communityHubMembers.communityHubId, hubId),
        eq(communityHubMembers.userId, userId),
      ),
    )
    .returning();

  if (removed) {
    const [activeCount] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(communityHubMembers)
      .where(
        and(
          eq(communityHubMembers.communityHubId, hubId),
          eq(communityHubMembers.status, "active"),
        ),
      );

    await db
      .update(communityHubs)
      .set({ memberCount: activeCount?.count || 0, updatedAt: new Date() })
      .where(eq(communityHubs.id, hubId));
    return true;
  }
  return false;
};

DatabaseStorage.prototype.listCommunityHubMembers = async function (
  hubId: number,
  opts?: { limit?: number; cursor?: number; status?: "active" | "pending" },
): Promise<
  Array<
    CommunityHubMember & {
      user: Pick<User, "id" | "firstName" | "lastName" | "username">;
    }
  >
> {
  const limit = Math.min(Math.max(opts?.limit || 50, 1), 100);
  const conditions = [
    eq(communityHubMembers.communityHubId, hubId),
    eq(communityHubMembers.status, opts?.status ?? "active"),
  ];

  if (opts?.cursor) {
    conditions.push(gt(communityHubMembers.id, opts.cursor));
  }

  const rows = await db
    .select({
      member: communityHubMembers,
      user: {
        id: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        username: users.username,
      },
    })
    .from(communityHubMembers)
    .innerJoin(users, eq(communityHubMembers.userId, users.id))
    .where(and(...conditions))
    .orderBy(asc(communityHubMembers.id))
    .limit(limit);

  return rows.map((r) => ({
    ...r.member,
    user: r.user,
  }));
};

DatabaseStorage.prototype.upsertCommunityAccess = async function (data: {
  externalCommunityId?: string;
  communityHubId?: number;
  befiterId: string;
  userId: number;
  status: string;
  role?: string;
  accessSource: string;
  startsAt?: Date | null;
  endsAt?: Date | null;
  occurredAt: Date;
}): Promise<CommunityHubMember> {
  let targetHubId = data.communityHubId;
  if (!targetHubId && data.externalCommunityId) {
    const hub = await DatabaseStorage.prototype.getCommunityHubByExternalId(
      data.externalCommunityId,
    );
    if (hub) targetHubId = hub.id;
  }

  if (!targetHubId) {
    throw new Error(
      `Cannot upsert community access: community hub not found for externalId=${data.externalCommunityId}`,
    );
  }

  // Idempotent upsert with event ordering
  const existing = await DatabaseStorage.prototype.getCommunityHubMember(
    targetHubId,
    data.userId,
  );

  // Keep a voluntary Studio-community exit until the member explicitly
  // re-enters through a new Store-approved flow.
  if (existing?.accessSource === "self_left") return existing;

  if (existing && existing.updatedAt && existing.updatedAt > data.occurredAt) {
    // An older event arrived out of order, do not overwrite fresher state
    return existing;
  }

  const [member] = await db
    .insert(communityHubMembers)
    .values({
      communityHubId: targetHubId,
      userId: data.userId,
      role: data.role || "member",
      status: data.status,
      accessSource: data.accessSource,
      accessStartsAt: data.startsAt,
      accessEndsAt: data.endsAt,
      grantedAt: data.occurredAt,
      updatedAt: data.occurredAt,
      revokedAt: data.status === "revoked" ? data.occurredAt : null,
    })
    .onConflictDoUpdate({
      target: [communityHubMembers.communityHubId, communityHubMembers.userId],
      set: {
        role: data.role ? sql`excluded.role` : communityHubMembers.role,
        status: sql`excluded.status`,
        accessSource: sql`excluded.access_source`,
        accessStartsAt: sql`COALESCE(excluded.access_starts_at, ${communityHubMembers.accessStartsAt})`,
        accessEndsAt: sql`COALESCE(excluded.access_ends_at, ${communityHubMembers.accessEndsAt})`,
        revokedAt:
          data.status === "revoked"
            ? data.occurredAt
            : sql`CASE WHEN excluded.status = 'active' THEN NULL ELSE ${communityHubMembers.revokedAt} END`,
        updatedAt: data.occurredAt,
      },
    })
    .returning();

  // Recalculate member count
  const [activeCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(communityHubMembers)
    .where(
      and(
        eq(communityHubMembers.communityHubId, targetHubId),
        eq(communityHubMembers.status, "active"),
      ),
    );

  await db
    .update(communityHubs)
    .set({ memberCount: activeCount?.count || 0, updatedAt: new Date() })
    .where(eq(communityHubs.id, targetHubId));

  return member;
};

DatabaseStorage.prototype.revokeCommunityAccess = async function (
  hubId: number,
  userId: number,
  occurredAt: Date,
): Promise<void> {
  await db
    .update(communityHubMembers)
    .set({
      status: "revoked",
      revokedAt: occurredAt,
      updatedAt: occurredAt,
    })
    .where(
      and(
        eq(communityHubMembers.communityHubId, hubId),
        eq(communityHubMembers.userId, userId),
      ),
    );

  // Silently revoke Store-managed child group access under this community
  const childGroups = await db
    .select({ id: communities.id })
    .from(communities)
    .where(eq(communities.parentCommunityId, hubId));

  if (childGroups.length > 0) {
    const groupIds = childGroups.map((g) => g.id);
    await db
      .update(communityMembers)
      .set({
        status: "left",
        revokedAt: occurredAt,
      })
      .where(
        and(
          inArray(communityMembers.communityId, groupIds),
          eq(communityMembers.userId, userId),
          eq(communityMembers.accessSource, "store_membership"),
        ),
      );
  }

  // Update member count
  const [activeCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(communityHubMembers)
    .where(
      and(
        eq(communityHubMembers.communityHubId, hubId),
        eq(communityHubMembers.status, "active"),
      ),
    );

  await db
    .update(communityHubs)
    .set({ memberCount: activeCount?.count || 0, updatedAt: new Date() })
    .where(eq(communityHubs.id, hubId));
};

// ── Community Hub Child Groups ──────────────────────────────────────────────
DatabaseStorage.prototype.listGroupsForCommunity = async function (
  hubId: number,
  userId?: number,
): Promise<
  Array<
    Community & {
      membership?: CommunityMember | null;
      lastMessage?: CommunityMessage | null;
      unreadCount?: number;
    }
  >
> {
  const groups = await db
    .select()
    .from(communities)
    .where(
      and(
        eq(communities.parentCommunityId, hubId),
      ),
    )
    .orderBy(asc(communities.sortOrder), asc(communities.name));
  const parentMembership = userId
    ? await DatabaseStorage.prototype.getCommunityHubMember(hubId, userId)
    : undefined;
  const parentHub = await DatabaseStorage.prototype.getCommunityHubById(hubId);
  const isParentAdmin =
    parentHub?.type !== "studio" &&
    (parentHub?.createdByUserId === userId ||
      (parentMembership?.status === "active" &&
        ["owner", "admin"].includes(parentMembership.role)));

  const results: Array<
    Community & {
      membership?: CommunityMember | null;
      lastMessage?: CommunityMessage | null;
      unreadCount?: number;
    }
  > = [];

  for (const group of groups) {
    let membership: CommunityMember | null = null;
    let unreadCount = 0;

    if (userId) {
      const [m] = await db
        .select()
        .from(communityMembers)
        .where(
          and(
            eq(communityMembers.communityId, group.id),
            eq(communityMembers.userId, userId),
          ),
        )
        .limit(1);
      membership = m || null;

      const isCreator = group.ownerId === userId;
      const isActive = membership?.status === "active";
      // Studio access remains group-specific; social community members may
      // discover other groups, but receive no chat content or invitation code.
      if (parentHub?.type === "studio" && !isCreator && !isActive) continue;

      if (membership?.status === "active") {
        const lastRead = membership.lastReadAt;
        const [unreadResult] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(communityMessages)
          .where(
            lastRead
              ? and(
                  eq(communityMessages.communityId, group.id),
                  gt(communityMessages.createdAt, lastRead),
                )
              : eq(communityMessages.communityId, group.id),
          );
        unreadCount = unreadResult?.count || 0;
      }
    }

    const isCreator = userId !== undefined && group.ownerId === userId;
    const canSeeGroupContent =
      userId === undefined ||
      isCreator ||
      membership?.status === "active" ||
      isParentAdmin;
    const lastMessage = canSeeGroupContent
      ? await DatabaseStorage.prototype.getLatestCommunityMessage(group.id)
      : undefined;
    const isGroupAdmin =
      membership?.status === "active" &&
      ["owner", "admin", "manager"].includes(membership.role);

    results.push({
      ...group,
      inviteCode: isGroupAdmin || isParentAdmin || isCreator ? group.inviteCode : null,
      membership,
      lastMessage: lastMessage || null,
      unreadCount,
    });
  }

  return results;
};

DatabaseStorage.prototype.getGroupWithCommunity = async function (
  groupId: number,
): Promise<
  { group: Community; communityHub: CommunityHub | null } | undefined
> {
  const group = await DatabaseStorage.prototype.getCommunityById(groupId);
  if (!group) return undefined;

  let communityHub: CommunityHub | null = null;
  if (group.parentCommunityId) {
    const hub = await DatabaseStorage.prototype.getCommunityHubById(
      group.parentCommunityId,
    );
    communityHub = hub || null;
  }

  return { group, communityHub };
};

DatabaseStorage.prototype.upsertGroupAccess = async function (data: {
  externalGroupId?: string;
  groupId?: number;
  parentCommunityId?: number;
  befiterId: string;
  userId: number;
  status: string;
  role?: string;
  accessSource: string;
  startsAt?: Date | null;
  endsAt?: Date | null;
  occurredAt: Date;
}): Promise<CommunityMember> {
  let targetGroupId = data.groupId;
  if (!targetGroupId && data.externalGroupId) {
    const [found] = await db
      .select({ id: communities.id })
      .from(communities)
      .where(eq(communities.externalGroupId, data.externalGroupId))
      .limit(1);
    if (found) targetGroupId = found.id;
  }

  if (!targetGroupId) {
    throw new Error(
      `Cannot upsert group access: group not found for externalGroupId=${data.externalGroupId}`,
    );
  }

  const [existingMembership] = await db.select().from(communityMembers).where(and(
    eq(communityMembers.communityId, targetGroupId), eq(communityMembers.userId, data.userId),
  ));
  // A member's voluntary Studio-chat opt-out survives repeated Store grants.
  // This is a local messaging preference, not a change to paid service access.
  if (existingMembership?.accessSource === "self_left") return existingMembership;

  const [member] = await db
    .insert(communityMembers)
    .values({
      communityId: targetGroupId,
      userId: data.userId,
      role: data.role || "member",
      status: data.status,
      accessSource: data.accessSource,
      accessStartsAt: data.startsAt,
      accessEndsAt: data.endsAt,
      revokedAt:
        data.status === "left" || data.status === "banned"
          ? data.occurredAt
          : null,
      joinedAt: data.occurredAt,
    })
    .onConflictDoUpdate({
      target: [communityMembers.communityId, communityMembers.userId],
      setWhere: sql`${communityMembers.accessSource} <> 'self_left'`,
      set: {
        role: data.role ? sql`excluded.role` : communityMembers.role,
        status: sql`excluded.status`,
        accessSource: sql`excluded.access_source`,
        accessStartsAt: sql`COALESCE(excluded.access_starts_at, ${communityMembers.accessStartsAt})`,
        accessEndsAt: sql`COALESCE(excluded.access_ends_at, ${communityMembers.accessEndsAt})`,
        revokedAt:
          data.status === "left" || data.status === "banned"
            ? data.occurredAt
            : sql`CASE WHEN excluded.status = 'active' THEN NULL ELSE ${communityMembers.revokedAt} END`,
      },
    })
    .returning();

  if (!member) {
    const existing = await DatabaseStorage.prototype.getCommunityMember(targetGroupId, data.userId);
    if (!existing) throw new Error("Group access could not be persisted");
    return existing;
  }

  // Recalculate member count for group
  const [activeCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(communityMembers)
    .where(
      and(
        eq(communityMembers.communityId, targetGroupId),
        eq(communityMembers.status, "active"),
      ),
    );

  await db
    .update(communities)
    .set({ memberCount: activeCount?.count || 0 })
    .where(eq(communities.id, targetGroupId));

  return member;
};

DatabaseStorage.prototype.revokeGroupAccess = async function (
  groupId: number,
  userId: number,
  occurredAt: Date,
): Promise<void> {
  await db
    .update(communityMembers)
    .set({
      status: "left",
      revokedAt: occurredAt,
    })
    .where(
      and(
        eq(communityMembers.communityId, groupId),
        eq(communityMembers.userId, userId),
      ),
    );

  const [activeCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(communityMembers)
    .where(
      and(
        eq(communityMembers.communityId, groupId),
        eq(communityMembers.status, "active"),
      ),
    );

  await db
    .update(communities)
    .set({ memberCount: activeCount?.count || 0 })
    .where(eq(communities.id, groupId));
};

// ── Announcements Storage Methods ──────────────────────────────────────────
DatabaseStorage.prototype.createCommunityAnnouncement = async function (
  hubId: number,
  senderId: number,
  content: string,
  mediaUrl?: string,
  messageType: "text" | "image" | "poll" = "text",
  pollData?: { question: string; options: string[]; endsAt?: Date | null },
): Promise<CommunityMessage & { poll?: CommunityPoll }> {
  const [announcement] = await db
    .insert(communityMessages)
    .values({
      communityHubId: hubId,
      communityId: null,
      senderId,
      content,
      mediaUrl: mediaUrl || null,
      messageType,
      isAnnouncement: true,
      isPinned: false,
    })
    .returning();

  if (!pollData) return announcement;
  const [poll] = await db
    .insert(communityPolls)
    .values({
      messageId: announcement.id,
      question: pollData.question,
      options: pollData.options,
      votes: "{}",
      endsAt: pollData.endsAt ?? null,
    })
    .returning();
  return { ...announcement, poll };
};

DatabaseStorage.prototype.listCommunityAnnouncements = async function (
  hubId: number,
  opts?: { limit?: number; cursor?: Date | null },
): Promise<{
  announcements: Array<
    CommunityMessage & {
      sender: Pick<User, "id" | "firstName" | "lastName" | "username" | "userType">;
    }
  >;
  nextCursor?: string;
}> {
  const limit = Math.min(Math.max(opts?.limit || 20, 1), 50);

  // Also match if message belongs to a child announcement group of this hub
  const childGroups = await db
    .select({ id: communities.id })
    .from(communities)
    .where(
      and(
        eq(communities.parentCommunityId, hubId),
        eq(communities.groupType, "announcement"),
      ),
    );
  const childGroupIds = childGroups.map((g) => g.id);

  const hubCondition =
    childGroupIds.length > 0
      ? or(
          eq(communityMessages.communityHubId, hubId),
          inArray(communityMessages.communityId, childGroupIds),
        )
      : eq(communityMessages.communityHubId, hubId);

  const conditions = [hubCondition, eq(communityMessages.isAnnouncement, true)];

  if (opts?.cursor) {
    conditions.push(lt(communityMessages.createdAt, opts.cursor));
  }

  const rows = await db
    .select({
      message: communityMessages,
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      username: users.username,
      userType: users.userType,
    })
    .from(communityMessages)
    .leftJoin(users, eq(communityMessages.senderId, users.id))
    .where(and(...conditions))
    .orderBy(desc(communityMessages.createdAt))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor =
    hasMore && items[items.length - 1].message.createdAt
      ? items[items.length - 1].message.createdAt!.toISOString()
      : undefined;
  const messageIds = items.map((r) => r.message.id);
  const polls = messageIds.length
    ? await db
        .select()
        .from(communityPolls)
        .where(inArray(communityPolls.messageId, messageIds))
    : [];
  const pollByMessageId = new Map<number, CommunityPoll>();
  for (const poll of polls) pollByMessageId.set(poll.messageId, poll);

  return {
    announcements: items.map((r) => ({
      ...r.message,
      sender: {
        id: r.id || r.message.senderId || 0,
        firstName: r.firstName || "Studio",
        lastName: r.lastName || "Announcement",
        username: r.username || "studio",
        userType: r.userType ?? "member",
      },
      poll: pollByMessageId.get(r.message.id) || null,
    })),
    nextCursor,
  };
};

DatabaseStorage.prototype.markCommunityAnnouncementsRead = async function (
  hubId: number,
  userId: number,
): Promise<void> {
  const readAt = new Date();
  await db
    .update(communityHubMembers)
    .set({
      lastReadAnnouncementAt: readAt,
      updatedAt: readAt,
    })
    .where(
      and(
        eq(communityHubMembers.communityHubId, hubId),
        eq(communityHubMembers.userId, userId),
      ),
    );
  await db.update(notifications).set({ isRead: true, readAt }).where(
    and(
      eq(notifications.userId, userId),
      or(
        and(
          eq(notifications.type, "community_announcement"),
          eq(notifications.relatedId, hubId),
        ),
        and(
          eq(notifications.type, "group_announcement"),
          inArray(notifications.relatedId,
            db.select({ id: communities.id }).from(communities)
              .where(eq(communities.parentCommunityId, hubId)),
          ),
        ),
      ),
      eq(notifications.isRead, false),
      lte(notifications.createdAt, readAt),
    ),
  );
};

// ── Community Invitations Storage Methods ───────────────────────────────────
DatabaseStorage.prototype.createCommunityInvitation = async function (data: {
  communityHubId: number;
  groupId?: number;
  invitedByUserId: number;
  inviteeUserId: number;
  source?: string;
  expiresAt?: Date | null;
}): Promise<CommunityInvite> {
  const [invite] = await db
    .insert(communityInvites)
    .values({
      communityHubId: data.communityHubId,
      groupId: data.groupId || null,
      communityId: data.groupId || null,
      invitedByUserId: data.invitedByUserId,
      inviteeUserId: data.inviteeUserId,
      source: data.source || "manual",
      status: "pending",
      expiresAt: data.expiresAt || null,
    })
    .returning();

  return invite;
};

DatabaseStorage.prototype.listUserCommunityInvitations = async function (
  userId: number,
): Promise<
  Array<
    CommunityInvite & {
      community: CommunityHub;
      group?: Community | null;
      invitedBy: Pick<User, "id" | "firstName" | "lastName" | "username">;
    }
  >
> {
  const rows = await db
    .select({
      invite: communityInvites,
      community: communityHubs,
      invitedBy: {
        id: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        username: users.username,
      },
    })
    .from(communityInvites)
    .leftJoin(communities, eq(communities.id, sql`coalesce(${communityInvites.groupId}, ${communityInvites.communityId})`))
    .innerJoin(
      communityHubs,
      eq(communityHubs.id, sql`coalesce(${communityInvites.communityHubId}, ${communities.parentCommunityId})`),
    )
    .innerJoin(users, eq(communityInvites.invitedByUserId, users.id))
    .where(
      and(
        eq(communityInvites.inviteeUserId, userId),
        eq(communityInvites.status, "pending"),
      ),
    )
    .orderBy(desc(communityInvites.createdAt));

  const results: Array<
    CommunityInvite & {
      community: CommunityHub;
      group?: Community | null;
      invitedBy: Pick<User, "id" | "firstName" | "lastName" | "username">;
    }
  > = [];

  for (const row of rows) {
    // Check if expired
    if (row.invite.expiresAt && new Date(row.invite.expiresAt) < new Date()) {
      await db
        .update(communityInvites)
        .set({ status: "expired" })
        .where(eq(communityInvites.id, row.invite.id));
      continue;
    }

    let group: Community | null = null;
    if (row.invite.groupId) {
      const g = await DatabaseStorage.prototype.getCommunityById(
        row.invite.groupId,
      );
      group = g || null;
    }

    results.push({
      ...row.invite,
      community: row.community,
      group,
      invitedBy: row.invitedBy,
    });
  }

  return results;
};

DatabaseStorage.prototype.getCommunityInvitationById = async function (
  inviteId: number,
): Promise<CommunityInvite | undefined> {
  const [invite] = await db
    .select()
    .from(communityInvites)
    .where(eq(communityInvites.id, inviteId))
    .limit(1);
  return invite || undefined;
};

DatabaseStorage.prototype.respondToCommunityInvitation = async function (
  inviteId: number,
  userId: number,
  response: "accept" | "decline",
): Promise<{
  success: boolean;
  membership?: CommunityHubMember;
  groupMembership?: CommunityMember;
}> {
  if (response === "accept") {
    const { acceptSocialInvitation } = await import("./services/communityParticipation");
    return acceptSocialInvitation(inviteId, userId);
  }
  const invite =
    await DatabaseStorage.prototype.getCommunityInviteById(inviteId);
  if (
    !invite ||
    invite.inviteeUserId !== userId ||
    invite.status !== "pending"
  ) {
    throw new Error("Invalid or inactive invitation");
  }

  if (invite.expiresAt && new Date(invite.expiresAt) < new Date()) {
    await db
      .update(communityInvites)
      .set({ status: "expired" })
      .where(eq(communityInvites.id, inviteId));
    throw new Error("Invitation has expired");
  }

  if (response === "decline") {
    await db
      .update(communityInvites)
      .set({ status: "declined" })
      .where(eq(communityInvites.id, inviteId));
    return { success: true };
  }

  return { success: true };
};

DatabaseStorage.prototype.redeemCommunityInviteCode = async function (
  code: string,
  userId: number,
): Promise<{ community: CommunityHub; membership: CommunityHubMember }> {
  // First check if code matches an existing standalone group/community with inviteCode
  const group = await DatabaseStorage.prototype.findCommunityByInviteCode(code);
  if (group) {
    let hub: CommunityHub | undefined;
    if (group.parentCommunityId) {
      hub = await DatabaseStorage.prototype.getCommunityHubById(
        group.parentCommunityId,
      );
    }

    if (!hub) {
      // Legacy standalone group join
      const existing = await DatabaseStorage.prototype.getCommunityMember(
        group.id,
        userId,
      );
      if (existing && existing.status === "active") {
        throw new Error("You are already a member of this community");
      }
      await DatabaseStorage.prototype.addCommunityMember({
        communityId: group.id,
        userId,
        role: "member",
        status: "active",
        accessSource: "invitation",
      });
      // Synthesize hub representation for client compatibility
      return {
        community: {
          id: group.id,
          externalCommunityId: null,
          type: "private",
          brandId: null,
          branchId: null,
          name: group.name,
          description: group.description,
          imageUrl: group.image,
          coverPhotoUrl: group.coverPhotoUrl,
          visibility: group.isPrivate ? "private" : "public",
          joinPolicy: "open",
          status: "active",
          memberCount: group.memberCount,
          createdByUserId: group.ownerId,
          createdAt: group.createdAt,
          updatedAt: group.createdAt,
          archivedAt: null,
        },
        membership: {
          id: 0,
          communityHubId: group.id,
          userId,
          role: "member",
          status: "active",
          accessSource: "invitation",
          externalAccessId: null,
          membershipId: null,
          serviceAccessId: null,
          accessStartsAt: null,
          accessEndsAt: null,
          lastReadAnnouncementAt: null,
          grantedAt: new Date(),
          revokedAt: null,
          updatedAt: new Date(),
        },
      };
    }

    // Has a real parent Community Hub:
    const membership = await DatabaseStorage.prototype.addCommunityHubMember({
      communityHubId: hub.id,
      userId,
      role: "member",
      status: "active",
      accessSource: "invitation",
    });

    await DatabaseStorage.prototype.addCommunityMember({
      communityId: group.id,
      userId,
      role: "member",
      status: "active",
      accessSource: "invitation",
    });

    return { community: hub, membership };
  }

  throw new Error("Invalid invite code");
};

// ── Access State Version Helper ─────────────────────────────────────────────
DatabaseStorage.prototype.getUserCommunityAccessState = async function (
  userId: number,
): Promise<{
  accessVersion: string;
  syncedAt: Date;
  communityCount: number;
  groupCount: number;
}> {
  const [hubCountResult] = await db
    .select({
      count: sql<number>`count(*)::int`,
      maxUpdated: sql<Date | null>`max(${communityHubMembers.updatedAt})`,
    })
    .from(communityHubMembers)
    .where(
      and(
        eq(communityHubMembers.userId, userId),
        eq(communityHubMembers.status, "active"),
      ),
    );

  const [groupCountResult] = await db
    .select({
      count: sql<number>`count(*)::int`,
      maxJoined: sql<Date | null>`max(${communityMembers.joinedAt})`,
    })
    .from(communityMembers)
    .where(
      and(
        eq(communityMembers.userId, userId),
        eq(communityMembers.status, "active"),
      ),
    );

  const communityCount = hubCountResult?.count || 0;
  const groupCount = groupCountResult?.count || 0;
  const time1 = hubCountResult?.maxUpdated
    ? new Date(hubCountResult.maxUpdated).getTime()
    : 0;
  const time2 = groupCountResult?.maxJoined
    ? new Date(groupCountResult.maxJoined).getTime()
    : 0;

  const accessVersion = `v-${communityCount}-${groupCount}-${Math.max(time1, time2)}`;

  return {
    accessVersion,
    syncedAt: new Date(),
    communityCount,
    groupCount,
  };
};

// Communities/Groups DatabaseStorage methods
DatabaseStorage.prototype.createCommunity = async function (
  data: InsertCommunity,
  creatorId: number,
): Promise<Community> {
  const { customAlphabet } = await import("nanoid");
  const nano = customAlphabet("ABCDEFGHJKLMNPQRSTUVWXYZ23456789", 10);
  let inviteCode = nano();
  for (let i = 0; i < 5; i++) {
    const existing = await db
      .select()
      .from(communities)
      .where(eq(communities.inviteCode, inviteCode))
      .limit(1);
    if (existing.length === 0) break;
    inviteCode = nano();
  }

  const [community] = await db
    .insert(communities)
    .values({
      ...data,
      ownerId: creatorId,
      inviteCode,
      memberCount: 1,
    })
    .returning();

  await db.insert(communityMembers).values({
    communityId: community.id,
    userId: creatorId,
    role: "admin",
    status: "active",
  });

  return community;
};

DatabaseStorage.prototype.getCommunityById = async function (
  id: number,
): Promise<Community | undefined> {
  const [c] = await db.select().from(communities).where(eq(communities.id, id));
  return c || undefined;
};

DatabaseStorage.prototype.findCommunityByInviteCode = async function (
  code: string,
): Promise<Community | undefined> {
  const [c] = await db
    .select()
    .from(communities)
    .where(eq(communities.inviteCode, code));
  return c || undefined;
};

DatabaseStorage.prototype.updateCommunity = async function (
  id: number,
  updates: Partial<InsertCommunity>,
): Promise<Community | undefined> {
  const [updated] = await db
    .update(communities)
    .set(updates)
    .where(eq(communities.id, id))
    .returning();
  return updated || undefined;
};

DatabaseStorage.prototype.deleteCommunity = async function (
  id: number,
): Promise<boolean> {
  // Defensive: storage-layer guard ensures the row only disappears when a real
  // community exists (the route layer enforces creator-only). We also clean up
  // dependent rows explicitly to avoid orphans when a CASCADE is missing.
  const [existing] = await db
    .select()
    .from(communities)
    .where(eq(communities.id, id));
  if (!existing) return false;
  await db
    .delete(communityMessages)
    .where(eq(communityMessages.communityId, id));
  await db.delete(communityMembers).where(eq(communityMembers.communityId, id));
  await db.delete(communityInvites).where(eq(communityInvites.communityId, id));
  const result = await db
    .delete(communities)
    .where(eq(communities.id, id))
    .returning({ id: communities.id });
  return result.length > 0;
};

DatabaseStorage.prototype.listCommunitiesForUser = async function (
  userId: number,
  filter: "mine" | "discover",
): Promise<
  Array<
    Community & {
      membership?: CommunityMember | null;
      lastMessage?: CommunityMessage | null;
    }
  >
> {
  if (filter === "mine") {
    const rows = await db
      .select({
        community: communities,
        membership: communityMembers,
      })
      .from(communityMembers)
      .innerJoin(communities, eq(communityMembers.communityId, communities.id))
      .where(
        and(
          eq(communityMembers.userId, userId),
          eq(communityMembers.status, "active"),
        ),
      );

    // Per-group unread counts in one pass (active memberships only).
    const unreadByCommunity =
      await DatabaseStorage.prototype.getUnreadCommunityCountsByCommunity.call(
        this,
        userId,
      );

    const results: Array<
      Community & {
        membership?: CommunityMember | null;
        lastMessage?: CommunityMessage | null;
        unreadCount?: number;
      }
    > = [];
    const seenIds = new Set<number>();
    for (const row of rows) {
      if (seenIds.has(row.community.id)) continue;
      seenIds.add(row.community.id);

      const [last] = await db
        .select()
        .from(communityMessages)
        .where(eq(communityMessages.communityId, row.community.id))
        .orderBy(desc(communityMessages.createdAt))
        .limit(1);
      results.push({
        ...row.community,
        membership: row.membership,
        lastMessage: last || null,
        unreadCount: unreadByCommunity.get(row.community.id) ?? 0,
      });
    }
    results.sort((a, b) => {
      const ta = a.lastMessage?.createdAt?.getTime() ?? 0;
      const tb = b.lastMessage?.createdAt?.getTime() ?? 0;
      return tb - ta;
    });
    return results;
  } else {
    const joined = await db
      .select({ communityId: communityMembers.communityId })
      .from(communityMembers)
      .where(
        and(
          eq(communityMembers.userId, userId),
          inArray(communityMembers.status, ["active", "pending"]),
        ),
      );
    const joinedIds = joined.map((r) => r.communityId);

    const all = await db
      .select()
      .from(communities)
      .where(
        and(eq(communities.isActive, true), eq(communities.isPrivate, false)),
      )
      .orderBy(desc(communities.createdAt));
    return all
      .filter((c) => !joinedIds.includes(c.id))
      .map((c) => ({ ...c, membership: null, lastMessage: null }));
  }
};

DatabaseStorage.prototype.addCommunityMember = async function (
  member: InsertCommunityMember,
): Promise<CommunityMember> {
  const [m] = await db
    .insert(communityMembers)
    .values(member)
    .onConflictDoUpdate({
      target: [communityMembers.communityId, communityMembers.userId],
      set: {
        role: member.role ? sql`excluded.role` : communityMembers.role,
        status: sql`excluded.status`,
        accessSource: member.accessSource
          ? sql`excluded.access_source`
          : communityMembers.accessSource,
        joinedAt: new Date(),
        revokedAt: null,
      },
    })
    .returning();

  const [activeCount] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(communityMembers)
    .where(
      and(
        eq(communityMembers.communityId, member.communityId),
        eq(communityMembers.status, "active"),
      ),
    );

  await db
    .update(communities)
    .set({ memberCount: activeCount?.count || 0 })
    .where(eq(communities.id, member.communityId));

  return m;
};

DatabaseStorage.prototype.getCommunityMember = async function (
  communityId: number,
  userId: number,
): Promise<CommunityMember | undefined> {
  const [m] = await db
    .select()
    .from(communityMembers)
    .where(
      and(
        eq(communityMembers.communityId, communityId),
        eq(communityMembers.userId, userId),
      ),
    );
  return m || undefined;
};

DatabaseStorage.prototype.listCommunityMembers = async function (
  communityId: number,
  opts: {
    status?: string;
    statuses?: string[];
    accessSource?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<
  Array<
    CommunityMember & {
      user: Pick<User, "id" | "firstName" | "lastName" | "username">;
    }
  >
> {
  const conditions = [eq(communityMembers.communityId, communityId)];
  if (opts.statuses?.length) {
    conditions.push(inArray(communityMembers.status, opts.statuses));
  } else {
    conditions.push(eq(communityMembers.status, opts.status || "active"));
  }
  if (opts.accessSource) {
    conditions.push(eq(communityMembers.accessSource, opts.accessSource));
  }
  const rows = await db
    .select({
      member: communityMembers,
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      username: users.username,
    })
    .from(communityMembers)
    .innerJoin(users, eq(communityMembers.userId, users.id))
    .where(and(...conditions))
    .limit(opts.limit ?? 200)
    .offset(opts.offset ?? 0);
  return rows.map((r) => ({
    ...r.member,
    user: {
      id: r.id,
      firstName: r.firstName,
      lastName: r.lastName,
      username: r.username,
    },
  }));
};

DatabaseStorage.prototype.updateCommunityMember = async function (
  communityId: number,
  userId: number,
  updates: Partial<InsertCommunityMember>,
): Promise<CommunityMember | undefined> {
  const [updated] = await db
    .update(communityMembers)
    .set(updates)
    .where(
      and(
        eq(communityMembers.communityId, communityId),
        eq(communityMembers.userId, userId),
      ),
    )
    .returning();
  return updated || undefined;
};

DatabaseStorage.prototype.updateMemberRole = async function (
  communityId: number,
  userId: number,
  role: string,
): Promise<CommunityMember | undefined> {
  // Storage-layer creator-protection: never allow the owner's role to be
  // changed (e.g. demoted from admin). Owner can only be replaced via
  // transferOwnership.
  const [community] = await db
    .select()
    .from(communities)
    .where(eq(communities.id, communityId));
  if (community && community.ownerId === userId) {
    throw new Error("Cannot change the role of the group creator");
  }
  const [updated] = await db
    .update(communityMembers)
    .set({ role })
    .where(
      and(
        eq(communityMembers.communityId, communityId),
        eq(communityMembers.userId, userId),
      ),
    )
    .returning();
  return updated || undefined;
};

DatabaseStorage.prototype.removeCommunityMember = async function (
  communityId: number,
  userId: number,
): Promise<boolean> {
  // Storage-layer creator-protection: refuse to remove the owner. Use
  // transferOwnership first or deleteCommunity if the creator is leaving.
  const [community] = await db
    .select()
    .from(communities)
    .where(eq(communities.id, communityId));
  if (community && community.ownerId === userId) {
    throw new Error(
      "Cannot remove the group creator. Transfer ownership first.",
    );
  }
  const existing = await this.getCommunityMember(communityId, userId);
  if (!existing) return false;
  await db
    .delete(communityMembers)
    .where(
      and(
        eq(communityMembers.communityId, communityId),
        eq(communityMembers.userId, userId),
      ),
    );
  if (existing.status === "active") {
    await db
      .update(communities)
      .set({ memberCount: sql`GREATEST(${communities.memberCount} - 1, 0)` })
      .where(eq(communities.id, communityId));
  }
  return true;
};

DatabaseStorage.prototype.transferOwnership = async function (
  communityId: number,
  newOwnerUserId: number,
): Promise<Community | undefined> {
  const [updated] = await db
    .update(communities)
    .set({ ownerId: newOwnerUserId })
    .where(eq(communities.id, communityId))
    .returning();
  await db
    .update(communityMembers)
    .set({ role: "admin" })
    .where(
      and(
        eq(communityMembers.communityId, communityId),
        eq(communityMembers.userId, newOwnerUserId),
      ),
    );
  return updated || undefined;
};

DatabaseStorage.prototype.listPendingJoinRequests = async function (
  communityId: number,
): Promise<
  Array<
    CommunityMember & {
      user: Pick<User, "id" | "firstName" | "lastName" | "username">;
    }
  >
> {
  return this.listCommunityMembers(communityId, { status: "pending" });
};

DatabaseStorage.prototype.approveJoinRequest = async function (
  communityId: number,
  userId: number,
): Promise<CommunityMember | undefined> {
  // Status-guarded: only increment memberCount when transitioning pending -> active.
  // Repeated approvals (or approving an already-active member) become a no-op.
  const [updated] = await db
    .update(communityMembers)
    .set({ status: "active", accessSource: "public_join" })
    .where(
      and(
        eq(communityMembers.communityId, communityId),
        eq(communityMembers.userId, userId),
        eq(communityMembers.status, "pending"),
      ),
    )
    .returning();
  if (updated) {
    await db
      .update(communities)
      .set({ memberCount: sql`${communities.memberCount} + 1` })
      .where(eq(communities.id, communityId));
    return updated;
  }
  // Idempotent return: if already active, return current row without bumping count.
  const [existing] = await db
    .select()
    .from(communityMembers)
    .where(
      and(
        eq(communityMembers.communityId, communityId),
        eq(communityMembers.userId, userId),
      ),
    );
  return existing || undefined;
};

DatabaseStorage.prototype.denyJoinRequest = async function (
  communityId: number,
  userId: number,
): Promise<boolean> {
  const result = await db
    .update(communityMembers)
    .set({ status: "rejected" })
    .where(
      and(
        eq(communityMembers.communityId, communityId),
        eq(communityMembers.userId, userId),
        eq(communityMembers.status, "pending"),
      ),
    )
    .returning({ id: communityMembers.id });
  return result.length > 0;
};

DatabaseStorage.prototype.createCommunityMessage = async function (
  message: InsertCommunityMessage,
  pollData?: { question: string; options: string[]; endsAt?: Date | null },
): Promise<CommunityMessage & { poll?: CommunityPoll }> {
  const [msg] = await db.insert(communityMessages).values(message).returning();
  if (pollData) {
    const [poll] = await db
      .insert(communityPolls)
      .values({
        messageId: msg.id,
        question: pollData.question,
        options: pollData.options,
        votes: "{}",
        endsAt: pollData.endsAt ?? null,
      })
      .returning();
    return { ...msg, poll };
  }
  return msg;
};

DatabaseStorage.prototype.listCommunityMessages = async function (
  communityId: number,
  opts: {
    cursor?: Date | null;
    limit?: number;
    channel?: "chat" | "announcements";
  },
): Promise<
  Array<
    CommunityMessage & {
      sender: Pick<User, "id" | "firstName" | "lastName" | "username" | "userType">;
      poll?: CommunityPoll | null;
    }
  >
> {
  const conds: any[] = [eq(communityMessages.communityId, communityId)];
  if (opts.channel === "announcements") {
    conds.push(eq(communityMessages.isAnnouncement, true));
  } else if (opts.channel === "chat") {
    // Chat channel excludes announcements ONLY for non-announcement groups
    const [grp] = await db
      .select({ groupType: communities.groupType })
      .from(communities)
      .where(eq(communities.id, communityId))
      .limit(1);
    if (grp?.groupType !== "announcement") {
      conds.push(eq(communityMessages.isAnnouncement, false));
    }
  }
  if (opts.cursor) {
    conds.push(lt(communityMessages.createdAt, opts.cursor));
  }
  const rows = await db
    .select({
      message: communityMessages,
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      username: users.username,
      userType: users.userType,
    })
    .from(communityMessages)
    .leftJoin(users, eq(communityMessages.senderId, users.id))
    .where(and(...conds))
    .orderBy(desc(communityMessages.createdAt))
    .limit(opts.limit ?? 50);

  const messageIds = rows.map((r) => r.message.id);
  const polls = messageIds.length
    ? await db
        .select()
        .from(communityPolls)
        .where(inArray(communityPolls.messageId, messageIds))
    : [];
  const pollByMsg = new Map<number, CommunityPoll>();
  for (const p of polls) pollByMsg.set(p.messageId, p);

  return rows
    .map((r) => ({
      ...r.message,
      sender: {
        id: r.id || r.message.senderId || 0,
        firstName: r.firstName || "Studio",
        lastName: r.lastName || "Announcement",
        username: r.username || "studio",
        userType: r.userType ?? "member",
      },
      poll: pollByMsg.get(r.message.id) || null,
    }))
    .reverse();
};

DatabaseStorage.prototype.pinCommunityMessage = async function (
  communityId: number,
  messageId: number,
): Promise<CommunityMessage | undefined> {
  const [target] = await db
    .select()
    .from(communityMessages)
    .where(
      and(
        eq(communityMessages.id, messageId),
        eq(communityMessages.communityId, communityId),
      ),
    );
  if (!target) return undefined;

  if (target.isPinned) {
    const [updated] = await db
      .update(communityMessages)
      .set({ isPinned: false })
      .where(eq(communityMessages.id, messageId))
      .returning();
    return updated;
  }

  const pinned = await db
    .select()
    .from(communityMessages)
    .where(
      and(
        eq(communityMessages.communityId, communityId),
        eq(communityMessages.isPinned, true),
      ),
    );
  if (pinned.length >= 3) {
    throw new Error("Maximum of 3 pinned messages allowed");
  }
  const [updated] = await db
    .update(communityMessages)
    .set({ isPinned: true })
    .where(eq(communityMessages.id, messageId))
    .returning();
  return updated;
};

DatabaseStorage.prototype.getCommunityPollById = async function (
  pollId: number,
): Promise<CommunityPoll | undefined> {
  const [p] = await db
    .select()
    .from(communityPolls)
    .where(eq(communityPolls.id, pollId));
  return p || undefined;
};

DatabaseStorage.prototype.getCommunityMessageById = async function (
  messageId: number,
): Promise<CommunityMessage | undefined> {
  const [m] = await db
    .select()
    .from(communityMessages)
    .where(eq(communityMessages.id, messageId));
  return m || undefined;
};

DatabaseStorage.prototype.voteOnPoll = async function (
  pollId: number,
  userId: number,
  optionIndex: number,
): Promise<CommunityPoll | undefined> {
  const [poll] = await db
    .select()
    .from(communityPolls)
    .where(eq(communityPolls.id, pollId));
  if (!poll) return undefined;
  if (optionIndex < 0 || optionIndex >= poll.options.length) {
    throw new Error("Invalid option index");
  }
  if (poll.endsAt && poll.endsAt.getTime() < Date.now()) {
    throw new Error("Poll has ended");
  }
  let votesObj: Record<string, number> = {};
  try {
    votesObj = JSON.parse(poll.votes || "{}");
  } catch {
    votesObj = {};
  }
  votesObj[String(userId)] = optionIndex;
  const [updated] = await db
    .update(communityPolls)
    .set({ votes: JSON.stringify(votesObj) })
    .where(eq(communityPolls.id, pollId))
    .returning();
  return updated;
};

DatabaseStorage.prototype.getRecentImageMessages = async function (
  communityId: number,
  limit = 50,
): Promise<CommunityMessage[]> {
  return await db
    .select()
    .from(communityMessages)
    .where(
      and(
        eq(communityMessages.communityId, communityId),
        eq(communityMessages.messageType, "image"),
      ),
    )
    .orderBy(desc(communityMessages.createdAt))
    .limit(limit);
};

DatabaseStorage.prototype.markCommunityRead = async function (
  communityId: number,
  userId: number,
  channel?: "chat" | "announcements",
): Promise<void> {
  const readAt = new Date();
  await db
    .update(communityMembers)
    .set({ lastReadAt: readAt })
    .where(
      and(
        eq(communityMembers.communityId, communityId),
        eq(communityMembers.userId, userId),
      ),
    );
  await db.update(notifications).set({ isRead: true, readAt }).where(
    groupNotificationReadFilter(userId, communityId, readAt, channel),
  );
};

// Count unread messages across all the user's active communities. Excludes the
// user's own messages so posting in a group never inflates their own badge.
DatabaseStorage.prototype.getUnreadCommunityMessageCount = async function (
  userId: number,
): Promise<number> {
  const perGroup =
    await DatabaseStorage.prototype.getUnreadCommunityCountsByCommunity.call(
      this,
      userId,
    );
  let total = 0;
  for (const v of perGroup.values()) total += v;
  return total;
};

// Per-community unread counts for the given user. Used by both
// getUnreadCommunityMessageCount and listCommunitiesForUser('mine').
DatabaseStorage.prototype.getUnreadCommunityCountsByCommunity = async function (
  userId: number,
): Promise<Map<number, number>> {
  const memberships = await db
    .select()
    .from(communityMembers)
    .where(
      and(
        eq(communityMembers.userId, userId),
        eq(communityMembers.status, "active"),
      ),
    );
  const out = new Map<number, number>();
  for (const m of memberships) {
    const conds = [
      eq(communityMessages.communityId, m.communityId),
      // Don't count messages the user wrote themselves.
      ne(communityMessages.senderId, userId),
    ];
    if (m.lastReadAt) conds.push(gt(communityMessages.createdAt, m.lastReadAt));
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(communityMessages)
      .where(and(...conds));
    out.set(m.communityId, count || 0);
  }
  return out;
};

DatabaseStorage.prototype.getLatestCommunityMessage = async function (
  communityId: number,
): Promise<CommunityMessage | undefined> {
  const [m] = await db
    .select()
    .from(communityMessages)
    .where(eq(communityMessages.communityId, communityId))
    .orderBy(desc(communityMessages.createdAt))
    .limit(1);
  return m || undefined;
};

DatabaseStorage.prototype.createCommunityInvite = async function (
  invite: InsertCommunityInvite,
): Promise<CommunityInvite> {
  const [created] = await db
    .insert(communityInvites)
    .values(invite)
    .returning();
  return created;
};

DatabaseStorage.prototype.findPendingInvite = async function (
  communityId: number,
  inviteeUserId: number,
): Promise<CommunityInvite | undefined> {
  const [inv] = await db
    .select()
    .from(communityInvites)
    .where(
      and(
        eq(communityInvites.communityId, communityId),
        eq(communityInvites.inviteeUserId, inviteeUserId),
        eq(communityInvites.status, "pending"),
      ),
    );
  return inv || undefined;
};

DatabaseStorage.prototype.getCommunityInviteById = async function (
  inviteId: number,
): Promise<CommunityInvite | undefined> {
  const [inv] = await db
    .select()
    .from(communityInvites)
    .where(eq(communityInvites.id, inviteId));
  return inv || undefined;
};

DatabaseStorage.prototype.updateCommunityInviteStatus = async function (
  inviteId: number,
  status: "accepted" | "declined",
): Promise<CommunityInvite | undefined> {
  const [updated] = await db
    .update(communityInvites)
    .set({ status })
    .where(eq(communityInvites.id, inviteId))
    .returning();
  return updated || undefined;
};

// Remove the bell notification card tied to a specific invite once the user
// has acted on it (accept/decline). Best-effort — we don't surface failures.
DatabaseStorage.prototype.deleteNotificationByRelatedInvite = async function (
  userId: number,
  inviteId: number,
): Promise<void> {
  await db
    .delete(notifications)
    .where(
      and(
        eq(notifications.userId, userId),
        eq(notifications.type, "community_invite"),
        eq(notifications.relatedId, inviteId),
      ),
    );
};

// ─── Buddy Finder DatabaseStorage methods ──────────────────────────────────
// Declaration merging so TS recognizes prototype-attached methods on the class.
export interface DatabaseStorage {
  searchBuddies(
    currentUserId: number,
    opts: { category: string; befiterOnly: boolean },
  ): Promise<
    Array<{
      user: User;
      profile: ActiveUserProfile | null;
      isBefiterMember: boolean;
    }>
  >;
  getNearbyUsers(
    currentUserId: number,
    lat: number,
    lng: number,
    radiusKm: number,
  ): Promise<
    Array<{
      user: User;
      profile: ActiveUserProfile | null;
      isBefiterMember: boolean;
    }>
  >;
  setUserCoordinates(userId: number, lat: number, lng: number): Promise<void>;
  clearUserCoordinates(userId: number): Promise<void>;
  touchLastActive(userId: number): Promise<void>;
  userHasBefiterMembership(userId: number): Promise<boolean>;
  createBuddyConnectRequest(
    req: InsertBuddyConnectRequest,
  ): Promise<BuddyConnectRequest>;
  listBuddyConnectRequests(
    userId: number,
    type: "incoming" | "outgoing",
  ): Promise<Array<BuddyConnectRequest & { fromUserDto: any; toUserDto: any }>>;
  getBuddyConnectRequestById(
    id: number,
  ): Promise<BuddyConnectRequest | undefined>;
  updateBuddyConnectRequest(
    id: number,
    status: "accepted" | "declined" | "withdrawn",
  ): Promise<BuddyConnectRequest | undefined>;
  countPendingOutgoingBuddyRequests(userId: number): Promise<number>;
  listWorkoutPosts(filters: {
    category?: string;
  }): Promise<
    Array<
      WorkoutPost & { creator: User; creatorProfile: ActiveUserProfile | null }
    >
  >;
  createWorkoutPost(post: InsertWorkoutPost): Promise<WorkoutPost>;
  joinWorkoutPost(
    postId: number,
    userId: number,
  ): Promise<WorkoutPost | undefined>;

  // Nutrition Log methods
  createNutritionLog(
    entry: InsertNutritionLog,
    loggedAt?: Date,
  ): Promise<NutritionLog>;
  getTodayNutritionLogs(userId: number, date: string): Promise<NutritionLog[]>;
  getNutritionLogsInRange(
    userId: number,
    from: string,
    to: string,
  ): Promise<NutritionLog[]>;
}

DatabaseStorage.prototype.searchBuddies = async function (
  currentUserId: number,
  opts: { category: string; befiterOnly: boolean },
): Promise<
  Array<{
    user: User;
    profile: ActiveUserProfile | null;
    isBefiterMember: boolean;
  }>
> {
  // Active = updated/lastActive within last 60 days OR never set (give a chance)
  const cutoff = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
  const locationCutoff = nearbyLocationCutoff();

  const rows = await db
    .select({
      user: users,
      profile: activeUserProfiles,
      memberClientId: memberProfiles.clientId,
      profileVisibility: userSettings.profileVisibility,
    })
    .from(users)
    .innerJoin(activeUserProfiles, eq(activeUserProfiles.userId, users.id))
    .leftJoin(memberProfiles, eq(memberProfiles.userId, users.id))
    .leftJoin(userSettings, eq(userSettings.userId, users.id))
    .where(
      and(
        ne(users.id, currentUserId),
        eq(users.isActive, true),
        gt(activeUserProfiles.locationSavedAt, locationCutoff),
        or(
          gt(activeUserProfiles.lastActiveAt, cutoff),
          // include profiles that have never been "touched" yet
          sql`${activeUserProfiles.lastActiveAt} IS NULL`,
        ),
        // Buddy search is public discovery; "friends" and "private" stay hidden.
        or(
          sql`${userSettings.profileVisibility} IS NULL`,
          eq(userSettings.profileVisibility, "public"),
        ),
      ),
    )
    .limit(500);

  const seen = new Set<number>();
  const result: Array<{
    user: User;
    profile: ActiveUserProfile | null;
    isBefiterMember: boolean;
  }> = [];
  for (const row of rows) {
    if (!hasFreshNearbyCoordinates(row.profile)) continue;
    if (seen.has(row.user.id)) continue;
    seen.add(row.user.id);
    const isBefiterMember = !!row.memberClientId;
    if (opts.befiterOnly && !isBefiterMember) continue;
    result.push({ user: row.user, profile: row.profile, isBefiterMember });
  }
  return result;
};

DatabaseStorage.prototype.getNearbyUsers = async function (
  currentUserId: number,
  lat: number,
  lng: number,
  radiusKm: number,
): Promise<
  Array<{
    user: User;
    profile: ActiveUserProfile | null;
    isBefiterMember: boolean;
  }>
> {
  // Approximate bounding box pre-filter (~111km per degree latitude)
  const latDelta = radiusKm / 111;
  const lngDelta = radiusKm / (111 * Math.cos((lat * Math.PI) / 180) || 1);
  const minLat = lat - latDelta;
  const maxLat = lat + latDelta;
  const minLng = lng - lngDelta;
  const maxLng = lng + lngDelta;
  const locationCutoff = nearbyLocationCutoff();

  const rows = await db
    .select({
      user: users,
      profile: activeUserProfiles,
      memberClientId: memberProfiles.clientId,
      profileVisibility: userSettings.profileVisibility,
      showLocation: userSettings.showLocation,
    })
    .from(users)
    .innerJoin(activeUserProfiles, eq(activeUserProfiles.userId, users.id))
    .leftJoin(memberProfiles, eq(memberProfiles.userId, users.id))
    .leftJoin(userSettings, eq(userSettings.userId, users.id))
    .where(
      and(
        ne(users.id, currentUserId),
        eq(users.isActive, true),
        gt(activeUserProfiles.locationSavedAt, locationCutoff),
        sql`${activeUserProfiles.lat} IS NOT NULL`,
        sql`${activeUserProfiles.lng} IS NOT NULL`,
        sql`${activeUserProfiles.lat}::double precision BETWEEN ${minLat} AND ${maxLat}`,
        sql`${activeUserProfiles.lng}::double precision BETWEEN ${minLng} AND ${maxLng}`,
        // Only public profiles opt into discovery; also honor location sharing.
        or(
          sql`${userSettings.profileVisibility} IS NULL`,
          eq(userSettings.profileVisibility, "public"),
        ),
        or(
          sql`${userSettings.showLocation} IS NULL`,
          eq(userSettings.showLocation, true),
        ),
      ),
    )
    .limit(200);

  const seen = new Set<number>();
  const result: Array<{
    user: User;
    profile: ActiveUserProfile | null;
    isBefiterMember: boolean;
  }> = [];
  for (const row of rows) {
    if (!hasFreshNearbyCoordinates(row.profile)) continue;
    if (seen.has(row.user.id)) continue;
    seen.add(row.user.id);
    result.push({
      user: row.user,
      profile: row.profile,
      isBefiterMember: !!row.memberClientId,
    });
  }
  return result;
};

DatabaseStorage.prototype.setUserCoordinates = async function (
  userId: number,
  lat: number,
  lng: number,
): Promise<void> {
  const approximate = roundNearbyCoordinates(lat, lng);
  const existing = await db
    .select()
    .from(activeUserProfiles)
    .where(eq(activeUserProfiles.userId, userId))
    .limit(1);
  if (existing.length === 0) {
    await db.insert(activeUserProfiles).values({
      userId,
      lat: String(approximate.lat) as any,
      lng: String(approximate.lng) as any,
      locationSavedAt: new Date(),
      lastActiveAt: new Date(),
      updatedAt: new Date(),
    });
  } else {
    await db
      .update(activeUserProfiles)
      .set({
        lat: String(approximate.lat) as any,
        lng: String(approximate.lng) as any,
        locationSavedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(activeUserProfiles.userId, userId));
  }
};

DatabaseStorage.prototype.clearUserCoordinates = async function (
  userId: number,
): Promise<void> {
  await db
    .update(activeUserProfiles)
    .set({
      ...clearedNearbyLocationFields(),
      updatedAt: new Date(),
    })
    .where(eq(activeUserProfiles.userId, userId));
};

DatabaseStorage.prototype.touchLastActive = async function (
  userId: number,
): Promise<void> {
  const existing = await db
    .select()
    .from(activeUserProfiles)
    .where(eq(activeUserProfiles.userId, userId))
    .limit(1);
  if (existing.length === 0) {
    await db.insert(activeUserProfiles).values({
      userId,
      lastActiveAt: new Date(),
      updatedAt: new Date(),
    });
  } else {
    await db
      .update(activeUserProfiles)
      .set({ lastActiveAt: new Date() })
      .where(eq(activeUserProfiles.userId, userId));
  }
};

DatabaseStorage.prototype.userHasBefiterMembership = async function (
  userId: number,
): Promise<boolean> {
  const [row] = await db
    .select({ id: memberProfiles.clientId })
    .from(memberProfiles)
    .where(eq(memberProfiles.userId, userId))
    .limit(1);
  return !!row;
};

DatabaseStorage.prototype.createBuddyConnectRequest = async function (
  req: InsertBuddyConnectRequest,
): Promise<BuddyConnectRequest> {
  const [row] = await db.insert(buddyConnectRequests).values(req).returning();
  return row;
};

DatabaseStorage.prototype.listBuddyConnectRequests = async function (
  userId: number,
  type: "incoming" | "outgoing",
) {
  const condition =
    type === "incoming"
      ? eq(buddyConnectRequests.toUserId, userId)
      : eq(buddyConnectRequests.fromUserId, userId);

  const rows = await db
    .select()
    .from(buddyConnectRequests)
    .where(condition)
    .orderBy(desc(buddyConnectRequests.createdAt))
    .limit(100);

  if (rows.length === 0) return [] as any;

  const userIds = Array.from(
    new Set(rows.flatMap((r) => [r.fromUserId, r.toUserId])),
  );
  const userRows = await db
    .select()
    .from(users)
    .where(inArray(users.id, userIds));
  const profileRows = await db
    .select()
    .from(activeUserProfiles)
    .where(inArray(activeUserProfiles.userId, userIds));
  const userById = new Map(userRows.map((u) => [u.id, u]));
  const profileByUserId = new Map(profileRows.map((p) => [p.userId, p]));

  // Lazy-import the serializer to avoid circular deps
  const { serializeBuddyUser } = await import("./services/buddyMatching");

  return rows.map((r) => {
    const from = userById.get(r.fromUserId);
    const to = userById.get(r.toUserId);
    return {
      ...r,
      fromUserDto: from
        ? serializeBuddyUser(from, profileByUserId.get(r.fromUserId) ?? null)
        : null,
      toUserDto: to
        ? serializeBuddyUser(to, profileByUserId.get(r.toUserId) ?? null)
        : null,
    };
  }) as any;
};

DatabaseStorage.prototype.getBuddyConnectRequestById = async function (
  id: number,
): Promise<BuddyConnectRequest | undefined> {
  const [row] = await db
    .select()
    .from(buddyConnectRequests)
    .where(eq(buddyConnectRequests.id, id));
  return row || undefined;
};

DatabaseStorage.prototype.updateBuddyConnectRequest = async function (
  id: number,
  status: "accepted" | "declined" | "withdrawn",
): Promise<BuddyConnectRequest | undefined> {
  const [row] = await db
    .update(buddyConnectRequests)
    .set({ status, respondedAt: new Date() })
    .where(eq(buddyConnectRequests.id, id))
    .returning();
  return row || undefined;
};

DatabaseStorage.prototype.countPendingOutgoingBuddyRequests = async function (
  userId: number,
): Promise<number> {
  const [row] = await db
    .select({ c: sql<number>`count(*)` })
    .from(buddyConnectRequests)
    .where(
      and(
        eq(buddyConnectRequests.fromUserId, userId),
        eq(buddyConnectRequests.status, "pending"),
      ),
    );
  return Number(row?.c ?? 0);
};

DatabaseStorage.prototype.listWorkoutPosts = async function (filters: {
  category?: string;
}): Promise<
  Array<
    WorkoutPost & { creator: User; creatorProfile: ActiveUserProfile | null }
  >
> {
  const conditions = [
    eq(workoutPosts.status, "open"),
    gt(workoutPosts.startTime, new Date(Date.now() - 60 * 60 * 1000)), // not started > 1h ago
  ];
  if (filters.category)
    conditions.push(eq(workoutPosts.category, filters.category));

  const rows = await db
    .select({
      post: workoutPosts,
      creator: users,
      creatorProfile: activeUserProfiles,
    })
    .from(workoutPosts)
    .innerJoin(users, eq(users.id, workoutPosts.creatorId))
    .leftJoin(
      activeUserProfiles,
      eq(activeUserProfiles.userId, workoutPosts.creatorId),
    )
    .where(and(...conditions))
    .orderBy(workoutPosts.startTime)
    .limit(100);

  return rows.map((r) => ({
    ...r.post,
    creator: r.creator,
    creatorProfile: r.creatorProfile,
  }));
};

DatabaseStorage.prototype.createWorkoutPost = async function (
  post: InsertWorkoutPost,
): Promise<WorkoutPost> {
  const [row] = await db.insert(workoutPosts).values(post).returning();
  return row;
};

DatabaseStorage.prototype.joinWorkoutPost = async function (
  postId: number,
  userId: number,
): Promise<WorkoutPost | undefined> {
  // Atomic conditional update — only succeeds when the post is still open and
  // has spare capacity. Postgres applies the array_append + length check as a
  // single statement so concurrent joins cannot overbook the post.
  const [updated] = await db
    .update(workoutPosts)
    .set({
      attendeeIds: sql`array_append(${workoutPosts.attendeeIds}, ${userId})`,
      status: sql`CASE
        WHEN coalesce(array_length(${workoutPosts.attendeeIds}, 1), 0) + 2 >= ${workoutPosts.maxAttendees}
        THEN 'full'
        ELSE 'open'
      END`,
    })
    .where(
      and(
        eq(workoutPosts.id, postId),
        eq(workoutPosts.status, "open"),
        ne(workoutPosts.creatorId, userId),
        sql`NOT (${workoutPosts.attendeeIds} @> ARRAY[${userId}]::integer[])`,
        // attendees + creator + this new join must fit inside maxAttendees
        sql`coalesce(array_length(${workoutPosts.attendeeIds}, 1), 0) + 2 <= ${workoutPosts.maxAttendees}`,
      ),
    )
    .returning();

  if (updated) return updated;

  // No row updated — return whatever the post currently looks like so the
  // caller can give a precise reason (already joined / full / closed / own).
  const [existing] = await db
    .select()
    .from(workoutPosts)
    .where(eq(workoutPosts.id, postId));
  return existing || undefined;
};

// ─── Daily Challenges ────────────────────────────────────────────────────────

export interface DatabaseStorage {
  listActiveChallengeTemplates(): Promise<ChallengeTemplate[]>;
  getUserDailyChallenge(
    userId: number,
    challengeDate: string,
  ): Promise<
    (UserDailyChallenge & { template: ChallengeTemplate }) | undefined
  >;
  getRecentTemplateIdsForUser(userId: number, days: number): Promise<number[]>;
  createUserDailyChallenge(
    input: InsertUserDailyChallenge,
  ): Promise<UserDailyChallenge>;
  updateUserDailyChallenge(
    id: number,
    patch: Partial<
      Pick<
        UserDailyChallenge,
        | "status"
        | "currentValue"
        | "bePointsAwarded"
        | "acceptedAt"
        | "completedAt"
        | "dismissedAt"
      >
    >,
  ): Promise<UserDailyChallenge | undefined>;
  getCompletedDailyChallengeCaloriesForDate(
    userId: number,
    challengeDate: string,
  ): Promise<number>;
}

DatabaseStorage.prototype.listActiveChallengeTemplates =
  async function (): Promise<ChallengeTemplate[]> {
    return db
      .select()
      .from(challengeTemplates)
      .where(eq(challengeTemplates.isActive, true))
      .orderBy(asc(challengeTemplates.id));
  };

DatabaseStorage.prototype.getUserDailyChallenge = async function (
  userId: number,
  challengeDate: string,
): Promise<(UserDailyChallenge & { template: ChallengeTemplate }) | undefined> {
  const [row] = await db
    .select({ udc: userDailyChallenges, tpl: challengeTemplates })
    .from(userDailyChallenges)
    .innerJoin(
      challengeTemplates,
      eq(challengeTemplates.id, userDailyChallenges.templateId),
    )
    .where(
      and(
        eq(userDailyChallenges.userId, userId),
        eq(userDailyChallenges.challengeDate, challengeDate),
      ),
    )
    .limit(1);
  if (!row) return undefined;
  return { ...row.udc, template: row.tpl };
};

DatabaseStorage.prototype.getRecentTemplateIdsForUser = async function (
  userId: number,
  days: number,
): Promise<number[]> {
  // Return templateIds the user has already been assigned in the last N days,
  // restricted to currently-active templates (so a deactivated template
  // doesn't permanently consume a slot in the rotation cooldown).
  const rows = await db
    .select({ templateId: userDailyChallenges.templateId })
    .from(userDailyChallenges)
    .innerJoin(
      challengeTemplates,
      eq(challengeTemplates.id, userDailyChallenges.templateId),
    )
    .where(
      and(
        eq(userDailyChallenges.userId, userId),
        eq(challengeTemplates.isActive, true),
      ),
    )
    .orderBy(desc(userDailyChallenges.id))
    .limit(days);
  return rows.map((r) => r.templateId);
};

DatabaseStorage.prototype.createUserDailyChallenge = async function (
  input: InsertUserDailyChallenge,
): Promise<UserDailyChallenge> {
  // Use ON CONFLICT DO NOTHING against the (user_id, challenge_date) unique
  // index so concurrent requests cannot create duplicate rows for the same
  // user/day. If a row already exists we re-fetch and return it.
  const [row] = await db
    .insert(userDailyChallenges)
    .values(input)
    .onConflictDoNothing({
      target: [userDailyChallenges.userId, userDailyChallenges.challengeDate],
    })
    .returning();
  if (row) return row;
  const [existing] = await db
    .select()
    .from(userDailyChallenges)
    .where(
      and(
        eq(userDailyChallenges.userId, input.userId),
        eq(userDailyChallenges.challengeDate, input.challengeDate),
      ),
    )
    .limit(1);
  return existing!;
};

DatabaseStorage.prototype.updateUserDailyChallenge = async function (
  id: number,
  patch: Partial<
    Pick<
      UserDailyChallenge,
      | "status"
      | "currentValue"
      | "bePointsAwarded"
      | "acceptedAt"
      | "completedAt"
      | "dismissedAt"
    >
  >,
): Promise<UserDailyChallenge | undefined> {
  const [row] = await db
    .update(userDailyChallenges)
    .set(patch)
    .where(eq(userDailyChallenges.id, id))
    .returning();
  return row || undefined;
};

DatabaseStorage.prototype.getCompletedDailyChallengeCaloriesForDate =
  async function (userId: number, challengeDate: string): Promise<number> {
    // Sum caloriesBurned across templates for all challenges the user marked
    // completed on the given local date. Returns 0 if none.
    const rows = await db
      .select({ kcal: challengeTemplates.caloriesBurned })
      .from(userDailyChallenges)
      .innerJoin(
        challengeTemplates,
        eq(challengeTemplates.id, userDailyChallenges.templateId),
      )
      .where(
        and(
          eq(userDailyChallenges.userId, userId),
          eq(userDailyChallenges.challengeDate, challengeDate),
          eq(userDailyChallenges.status, "completed"),
        ),
      );
    return rows.reduce((sum, r) => sum + (r.kcal ?? 0), 0);
  };

// ── Nutrition Log ─────────────────────────────────────────────────────────────
DatabaseStorage.prototype.createNutritionLog = async function (
  entry: InsertNutritionLog,
  loggedAt?: Date,
): Promise<NutritionLog> {
  const [row] = await db
    .insert(nutritionLog)
    .values({ ...entry, ...(loggedAt ? { loggedAt } : {}) })
    .returning();
  return row;
};

DatabaseStorage.prototype.getTodayNutritionLogs = async function (
  userId: number,
  date: string,
): Promise<NutritionLog[]> {
  return db
    .select()
    .from(nutritionLog)
    .where(
      and(eq(nutritionLog.userId, userId), eq(nutritionLog.loggedDate, date)),
    )
    .orderBy(asc(nutritionLog.loggedAt));
};

DatabaseStorage.prototype.getNutritionLogsInRange = async function (
  userId: number,
  from: string,
  to: string,
): Promise<NutritionLog[]> {
  return db
    .select()
    .from(nutritionLog)
    .where(
      and(
        eq(nutritionLog.userId, userId),
        gte(nutritionLog.loggedDate, from),
        lte(nutritionLog.loggedDate, to),
      ),
    )
    .orderBy(asc(nutritionLog.loggedAt));
};

export const storage = new DatabaseStorage();
