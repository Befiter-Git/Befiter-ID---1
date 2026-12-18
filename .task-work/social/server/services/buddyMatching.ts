import type { User, ActiveUserProfile } from "@shared/schema";
import { deriveAgeFromDateOfBirth } from "@shared/utils/date-of-birth";

export type BuddyCategory = "fitness" | "sports" | "wellness" | "nutrition";
export type FitnessLevel = "beginner" | "intermediate" | "advanced";

export interface BuddyUserDTO {
  id: number;
  alias: string;
  displayName: string;
  photoUrl?: string;
  age: number;
  gender: "male" | "female" | "other";
  fitnessLevel: FitnessLevel;
  fitnessInterests: string[];
  fitnessScore: number;
  location: { lat: number; lng: number; address: string };
  lastActiveAt: string;
  responseRate: number;
  bio?: string;
  isBefiterMember?: boolean;
}

export interface BuddyMatchDTO {
  user: BuddyUserDTO;
  matchScore: number;
  distance: number;
  commonInterests: string[];
  suggestedVenues: any[];
}

export interface SearchFilterInput {
  category: BuddyCategory;
  activity?: string;
  ageMin?: number;
  ageMax?: number;
  gender?: "male" | "female" | "any";
  fitnessLevel?: FitnessLevel | "any";
  fitnessScoreMin?: number;
  fitnessScoreMax?: number;
  schedulePreference?: "morning" | "afternoon" | "evening" | "flexible" | "any";
  befiterOnly?: boolean;
  radius?: number; // km
}

const CATEGORY_INTEREST_MAP: Record<BuddyCategory, string[]> = {
  fitness: ["gym", "running", "weightlifting", "cardio", "crossfit", "hiit", "cycling", "swimming"],
  sports: ["cricket", "football", "badminton", "tennis", "basketball", "volleyball", "table tennis"],
  wellness: ["yoga", "pilates", "meditation", "breathwork", "stretching", "tai chi", "massage"],
  nutrition: ["nutrition", "diet", "meal planning", "cooking", "healthy eating"],
};

export function fitnessLevelFromScore(score: number | null | undefined): FitnessLevel {
  const s = Number(score ?? 0);
  if (s >= 8) return "advanced";
  if (s >= 4) return "intermediate";
  return "beginner";
}

function deg2rad(deg: number): number {
  return deg * (Math.PI / 180);
}

export function calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = deg2rad(lat2 - lat1);
  const dLon = deg2rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

export function serializeBuddyUser(
  user: User,
  profile: ActiveUserProfile | null | undefined,
  opts: { isBefiterMember?: boolean } = {},
): BuddyUserDTO {
  const dob = profile?.dateOfBirth ?? null;
  const age = deriveAgeFromDateOfBirth(dob) ?? 0;
  const fitnessScore = Number(profile?.fitnessScore ?? 0);
  const interests = profile?.interests ?? [];
  // Privacy: never expose another user's *exact* coordinates. We round to
  // 2 decimal places (~1.1km of jitter at India's latitudes) which is enough
  // for "near you" UX but not enough to identify a home address. The server
  // still has the exact coords for distance/Haversine calculations.
  const rawLat = profile?.lat != null ? Number(profile.lat) : 0;
  const rawLng = profile?.lng != null ? Number(profile.lng) : 0;
  const lat = Math.round(rawLat * 100) / 100;
  const lng = Math.round(rawLng * 100) / 100;
  const address = [profile?.locality, profile?.city].filter(Boolean).join(", ") || "Location not set";

  const fullName =
    [user.firstName, user.lastName].filter(Boolean).join(" ") ||
    user.username ||
    user.email ||
    `Member ${user.id}`;
  const alias =
    user.username || user.firstName || user.email?.split("@")[0] || `member-${user.id}`;

  return {
    id: user.id,
    alias,
    displayName: fullName,
    photoUrl: profile?.profilePhoto || undefined,
    age: Number(age) || 0,
    gender: ((profile?.gender as any) || "other") as "male" | "female" | "other",
    fitnessLevel: fitnessLevelFromScore(fitnessScore),
    fitnessInterests: interests,
    fitnessScore: Math.round(fitnessScore * 10), // 0-10 scale → 0-100 display
    location: { lat, lng, address },
    lastActiveAt: (profile?.lastActiveAt ?? profile?.updatedAt ?? new Date()).toISOString(),
    responseRate: 1.0,
    bio: profile?.bio || undefined,
    isBefiterMember: opts.isBefiterMember,
  };
}

export function calculateMatchScore(
  current: { lat: number; lng: number; interests: string[]; fitnessScore: number; fitnessLevel: FitnessLevel },
  candidate: BuddyUserDTO,
): { score: number; distance: number; commonInterests: string[] } {
  const distance = calculateDistance(current.lat, current.lng, candidate.location.lat, candidate.location.lng);

  let score = 0;
  // Proximity (0-30)
  score += Math.max(0, 30 - distance * 3);

  // Interest overlap (0-20)
  const lowerCurrent = current.interests.map((i) => i.toLowerCase());
  const commonInterests = candidate.fitnessInterests.filter((i) => lowerCurrent.includes(i.toLowerCase()));
  score += Math.min(20, commonInterests.length * 5);

  // Fitness level similarity (0-15)
  const levels: FitnessLevel[] = ["beginner", "intermediate", "advanced"];
  const diff = Math.abs(levels.indexOf(current.fitnessLevel) - levels.indexOf(candidate.fitnessLevel));
  score += Math.max(0, 15 - diff * 7);

  // Fitness score similarity (0-15)
  const scoreDiff = Math.abs(current.fitnessScore - candidate.fitnessScore);
  score += Math.max(0, 15 - scoreDiff * 0.15);

  // Response rate (0-10)
  score += candidate.responseRate * 10;

  // Recent activity bonus (0-10)
  const last = new Date(candidate.lastActiveAt).getTime();
  const hoursSince = (Date.now() - last) / (1000 * 60 * 60);
  score += Math.max(0, 10 - hoursSince);

  return {
    score: Math.min(100, Math.round(score)),
    distance,
    commonInterests,
  };
}

export function passesSearchFilters(
  candidate: BuddyUserDTO,
  filters: SearchFilterInput,
  candidateProfile: ActiveUserProfile | null | undefined,
): boolean {
  if (filters.ageMin != null && candidate.age && candidate.age < filters.ageMin) return false;
  if (filters.ageMax != null && candidate.age && candidate.age > filters.ageMax) return false;

  if (filters.gender && filters.gender !== "any" && candidate.gender !== filters.gender) return false;

  if (filters.fitnessLevel && filters.fitnessLevel !== "any" && candidate.fitnessLevel !== filters.fitnessLevel) {
    return false;
  }

  const scoreOnDisplayScale = candidate.fitnessScore;
  if (filters.fitnessScoreMin != null && scoreOnDisplayScale < filters.fitnessScoreMin) return false;
  if (filters.fitnessScoreMax != null && scoreOnDisplayScale > filters.fitnessScoreMax) return false;

  if (filters.schedulePreference && filters.schedulePreference !== "any") {
    const pref = candidateProfile?.schedulePreference;
    // 'flexible' on either side counts as a match
    if (pref && pref !== "flexible" && filters.schedulePreference !== "flexible" && pref !== filters.schedulePreference) {
      return false;
    }
  }

  if (filters.befiterOnly && !candidate.isBefiterMember) return false;

  // Activity match — if specified, candidate must list it (case-insensitive). If candidate has no interests, allow.
  if (filters.activity && filters.activity !== "any" && filters.activity.trim()) {
    const wanted = filters.activity.toLowerCase();
    if (candidate.fitnessInterests.length > 0) {
      const has = candidate.fitnessInterests.some((i) => i.toLowerCase().includes(wanted));
      if (!has) return false;
    }
  }

  return true;
}
