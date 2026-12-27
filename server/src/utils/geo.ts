/**
 * Default city-center coordinates used only as approximate fallbacks when the
 * user has not supplied exact delivery lat/lng coordinates.
 */
export const DEFAULT_CITY_COORDS: Record<string, { lat: number; lng: number }> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  pune: { lat: 18.5204, lng: 73.8567 },
  chennai: { lat: 13.0827, lng: 80.2707 },
};

const EARTH_RADIUS_KM = 6371;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Computes great-circle distance in kilometers between two lat/lng coordinates
 * using the Haversine formula.
 */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_KM * c * 100) / 100;
}

export type EtaSource =
  | "exact_coordinates"
  | "city_center_estimate"
  | "fallback_no_coords";

export interface EtaEstimate {
  eta_minutes: number;
  prep_minutes: number;
  travel_minutes: number;
  distance_km: number | null;
  eta_is_estimate: boolean;
  eta_source: EtaSource;
  eta_note: string;
}

/**
 * Estimates delivery ETA from prep minutes + Haversine travel time.
 * Always reports the coordinate source honestly so callers never claim exact
 * delivery times without sufficient location data.
 */
export function estimateEta(input: {
  prepMinutes: number;
  restaurantLat: number;
  restaurantLng: number;
  restaurantCity: string;
  userLat?: number | null;
  userLng?: number | null;
  userCity?: string | null;
  speedKmh: number;
  fallbackTravelMinutes: number;
}): EtaEstimate {
  const hasExactCoords =
    typeof input.userLat === "number" &&
    Number.isFinite(input.userLat) &&
    typeof input.userLng === "number" &&
    Number.isFinite(input.userLng);

  if (hasExactCoords) {
    const distanceKm = haversineDistanceKm(
      input.restaurantLat,
      input.restaurantLng,
      input.userLat as number,
      input.userLng as number,
    );
    const travelMinutes = Math.max(5, Math.ceil((distanceKm / input.speedKmh) * 60));
    return {
      eta_minutes: input.prepMinutes + travelMinutes,
      prep_minutes: input.prepMinutes,
      travel_minutes: travelMinutes,
      distance_km: distanceKm,
      eta_is_estimate: false,
      eta_source: "exact_coordinates",
      eta_note: `Computed via Haversine distance (${distanceKm} km at ${input.speedKmh} km/h) plus ${input.prepMinutes} min prep.`,
    };
  }

  const normalizedCity = (input.userCity ?? "").trim().toLowerCase();
  const restaurantCityNorm = input.restaurantCity.trim().toLowerCase();
  const cityCoords =
    normalizedCity === restaurantCityNorm ? DEFAULT_CITY_COORDS[normalizedCity] : undefined;

  if (cityCoords) {
    const distanceKm = haversineDistanceKm(
      input.restaurantLat,
      input.restaurantLng,
      cityCoords.lat,
      cityCoords.lng,
    );
    const travelMinutes = Math.max(5, Math.ceil((distanceKm / input.speedKmh) * 60));
    return {
      eta_minutes: input.prepMinutes + travelMinutes,
      prep_minutes: input.prepMinutes,
      travel_minutes: travelMinutes,
      distance_km: distanceKm,
      eta_is_estimate: true,
      eta_source: "city_center_estimate",
      eta_note: `Approximate estimate using ${input.restaurantCity} city center (${distanceKm} km) — exact delivery coordinates were not provided.`,
    };
  }

  return {
    eta_minutes: input.prepMinutes + input.fallbackTravelMinutes,
    prep_minutes: input.prepMinutes,
    travel_minutes: input.fallbackTravelMinutes,
    distance_km: null,
    eta_is_estimate: true,
    eta_source: "fallback_no_coords",
    eta_note: `Estimated fallback (${input.prepMinutes} min prep + ${input.fallbackTravelMinutes} min default travel) because matching delivery coordinates are unavailable.`,
  };
}
