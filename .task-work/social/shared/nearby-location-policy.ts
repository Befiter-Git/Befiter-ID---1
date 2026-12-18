export const NEARBY_LOCATION_TTL_MS = 24 * 60 * 60 * 1000;

export function nearbyLocationCutoff(now = Date.now()): Date {
  return new Date(now - NEARBY_LOCATION_TTL_MS);
}

export function roundNearbyCoordinates(lat: number, lng: number): { lat: number; lng: number } {
  return {
    lat: Number(lat.toFixed(3)),
    lng: Number(lng.toFixed(3)),
  };
}

export function isNearbyLocationFresh(
  savedAt: Date | string | null | undefined,
  now = Date.now(),
): boolean {
  if (savedAt == null) return false;
  const timestamp = savedAt instanceof Date ? savedAt.getTime() : Date.parse(savedAt);
  return Number.isFinite(timestamp) && timestamp <= now && now - timestamp < NEARBY_LOCATION_TTL_MS;
}

export function hasFreshNearbyCoordinates(
  profile: {
    lat?: string | number | null;
    lng?: string | number | null;
    locationSavedAt?: Date | string | null;
  } | null | undefined,
  now = Date.now(),
): boolean {
  if (!profile || profile.lat == null || profile.lng == null) return false;
  const lat = Number(profile.lat);
  const lng = Number(profile.lng);
  return Number.isFinite(lat)
    && lat >= -90
    && lat <= 90
    && Number.isFinite(lng)
    && lng >= -180
    && lng <= 180
    && isNearbyLocationFresh(profile.locationSavedAt, now);
}

export function clearedNearbyLocationFields() {
  return { lat: null, lng: null, locationSavedAt: null };
}

export function shouldPersistNearbyLocation(value: unknown): boolean {
  // Keep the existing behavior for older clients that do not send this option.
  return value !== "false";
}
