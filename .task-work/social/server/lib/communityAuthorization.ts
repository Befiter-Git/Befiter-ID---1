import type {
  CommunityHub,
  CommunityHubMember,
  Community,
  CommunityMember,
} from "@shared/schema";

export interface CommunityCapabilities {
  isMember: boolean;
  canView: boolean;
  canManage: boolean;
  canPostAnnouncement: boolean;
  canJoin: boolean;
  canLeave: boolean;
  canInvite: boolean;
  role: string | null;
  accessSource: string | null;
}

export interface GroupCapabilities {
  isMember: boolean;
  canView: boolean;
  canPostMessage: boolean;
  canManage: boolean;
  canPinMessage: boolean;
  canCreatePoll: boolean;
  canLeave: boolean;
  role: string | null;
  accessSource: string | null;
}

export class AuthorizationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 403) {
    super(message);
    this.name = "AuthorizationError";
    this.statusCode = statusCode;
  }
}

/**
 * Resolves capability flags for a Community Hub.
 */
export function resolveCommunityCapabilities(
  userId: number,
  hub: CommunityHub,
  membership?: CommunityHubMember | null,
): CommunityCapabilities {
  const isMember = Boolean(membership && membership.status === "active");
  const role = isMember ? membership?.role || "member" : null;
  const accessSource = isMember ? membership?.accessSource || null : null;

  const isOwnerOrAdmin = Boolean(
    isMember && (role === "owner" || role === "admin"),
  );
  const isModerator = Boolean(
    isMember && (role === "owner" || role === "admin" || role === "moderator"),
  );

  const canView =
    isMember ||
    (hub.type !== "studio" &&
      (hub.visibility === "public" || hub.visibility === "discoverable"));
  const canManage = isOwnerOrAdmin;
  const canPostAnnouncement = isModerator;
  const canJoin =
    !isMember &&
    hub.type !== "studio" &&
    (hub.visibility === "public" || hub.visibility === "discoverable") &&
    (hub.joinPolicy === "open" ||
      hub.joinPolicy === "automatic" ||
      hub.joinPolicy === "approval") &&
    hub.status === "active";
  const canLeave = isMember && accessSource !== "store_membership" &&
    role !== "owner" && hub.createdByUserId !== userId;
  const canInvite =
    isMember &&
    hub.joinPolicy !== "store_managed" &&
    (hub.joinPolicy === "open" || isModerator);

  return {
    isMember,
    canView,
    canManage,
    canPostAnnouncement,
    canJoin,
    canLeave,
    canInvite,
    role,
    accessSource,
  };
}

/**
 * Resolves capability flags for a Child Group within or outside a Community Hub.
 */
export function resolveGroupCapabilities(
  userId: number,
  group: Community,
  member?: CommunityMember | null,
  hubMembership?: CommunityHubMember | null,
): GroupCapabilities {
  const isMember = Boolean(member && member.status === "active");
  const role = isMember ? member?.role || "member" : null;
  const accessSource = isMember ? member?.accessSource || null : null;

  const isHubAdmin = Boolean(
    hubMembership &&
      hubMembership.status === "active" &&
      (hubMembership.role === "owner" || hubMembership.role === "admin"),
  );

  const isGroupAdmin = isMember && (role === "owner" || role === "admin");
  const canManage = isGroupAdmin || isHubAdmin;
  const canView = isMember || group.joinPolicy === "open" || !group.isPrivate;
  const canPostMessage =
    isMember && group.status === "active" && Boolean(group.isActive);
  const canPinMessage = canManage || (isMember && role === "moderator");
  const canCreatePoll = isMember;
  const canLeave = isMember && group.ownerId !== userId;

  return {
    isMember,
    canView,
    canPostMessage,
    canManage,
    canPinMessage,
    canCreatePoll,
    canLeave,
    role,
    accessSource,
  };
}

/**
 * Asserts that the member can view the Community Hub.
 */
export function assertCanViewCommunity(
  hub: CommunityHub,
  membership?: CommunityHubMember | null,
): void {
  const isMember = Boolean(membership && membership.status === "active");
  if (
    !isMember &&
    (hub.type === "studio" ||
      (hub.visibility !== "public" && hub.visibility !== "discoverable"))
  ) {
    throw new AuthorizationError(
      "You do not have access to this community",
      403,
    );
  }
}

/**
 * Asserts that the member can post an announcement in the Community Hub.
 */
export function assertCanPostAnnouncement(
  membership?: CommunityHubMember | null,
): void {
  if (
    !membership ||
    membership.status !== "active" ||
    !["owner", "admin", "moderator"].includes(membership.role)
  ) {
    throw new AuthorizationError(
      "Only community owners, admins, and moderators can post announcements",
      403,
    );
  }
}

/**
 * Asserts that the member can manage the Community Hub.
 */
export function assertCanManageCommunity(
  membership?: CommunityHubMember | null,
): void {
  if (
    !membership ||
    membership.status !== "active" ||
    !["owner", "admin"].includes(membership.role)
  ) {
    throw new AuthorizationError(
      "Only community owners and admins can manage this community",
      403,
    );
  }
}

/**
 * Asserts that the member can view the group messages and content.
 */
export function assertCanViewGroup(
  group: Community,
  member?: CommunityMember | null,
): void {
  if (!member || member.status !== "active") {
    throw new AuthorizationError("Active group membership required", 403);
  }
}

/**
 * Asserts that the member can post a message in the group.
 */
export function assertCanPostInGroup(
  group: Community,
  member?: CommunityMember | null,
): void {
  if (!member || member.status !== "active") {
    throw new AuthorizationError(
      "Active group membership required to send messages",
      403,
    );
  }
  if (group.status === "archived" || !group.isActive) {
    throw new AuthorizationError(
      "Cannot send messages to an inactive or archived group",
      400,
    );
  }
}

/**
 * Asserts that the member can pin/unpin messages in the group.
 */
export function assertCanPinGroupMessage(
  member?: CommunityMember | null,
  hubMembership?: CommunityHubMember | null,
): void {
  const isHubAdmin = Boolean(
    hubMembership &&
      hubMembership.status === "active" &&
      ["owner", "admin"].includes(hubMembership.role),
  );
  const isGroupStaff = Boolean(
    member &&
      member.status === "active" &&
      ["owner", "admin", "moderator"].includes(member.role),
  );

  if (!isHubAdmin && !isGroupStaff) {
    throw new AuthorizationError(
      "Only group or community admins and moderators can pin messages",
      403,
    );
  }
}
