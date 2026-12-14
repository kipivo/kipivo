import { z } from "zod";
import { resolveMatches, type ResolveResult } from "./resolve.js";

export type Place = {
  name: string;
  admin1?: string;
  admin2?: string;
  country?: string;
  timezone?: string;
  latitude: number;
  longitude: number;
  geocoder: "Open-Meteo" | "Photon";
};
const lat = z.number().min(-90).max(90);
const lon = z.number().min(-180).max(180);
const label = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\p{L}\p{M} .’'()-]+$/u);
const primary = z.object({
  name: label,
  latitude: lat,
  longitude: lon,
  admin1: label.optional(),
  admin2: label.optional(),
  country: label.optional(),
  timezone: z
    .string()
    .regex(/^[\w/+-]{1,80}$/)
    .optional(),
});
const secondary = z.object({
  properties: z.object({
    name: label,
    state: label.optional(),
    city: label.optional(),
    country: label.optional(),
    osm_key: z.enum(["place", "boundary"]),
    type: z.enum([
      "county",
      "city",
      "district",
      "town",
      "village",
      "locality",
      "suburb",
      "municipality",
    ]),
  }),
  geometry: z.object({ type: z.literal("Point"), coordinates: z.tuple([lon, lat]) }),
});

function canonical(name: string) {
  return name
    .normalize("NFC")
    .toLowerCase()
    .replaceAll("臺", "台")
    .replaceAll("縣", "县")
    .replaceAll("區", "区")
    .replace(/(?<=\p{Script=Han}{2})(?:市|都|省)$/u, "")
    .replace(/(?:특별시|광역시)$/u, "");
}

// Extract administrative qualifiers only from the structured location field.
// Never strip words such as 下 at the start of 下花园区.
function parts(location: string) {
  const [place, ...regions] = location.split(/[,，]/u).map((s) => s.trim());
  const name = place!;
  const qualified =
    /^(?:(\p{Script=Han}{2,3}省))?(?:(\p{Script=Han}{2,5}市))?(\p{Script=Han}{1,7}[县区縣區])$/u.exec(
      name,
    );
  if (qualified) regions.push(qualified[1] ?? "", qualified[2] ?? "");
  return { name: qualified?.[3] ?? name, regions: regions.filter(Boolean) };
}

// A correction can remove stray request wording, but never remove a
// structured region or repeat the same place under a normalized spelling.
export function isLocationCorrection(original: string, value: string) {
  const source = original.normalize("NFC");
  const next = value.trim().normalize("NFC");
  if (next.length < 2 || next.length >= source.length || !source.includes(next)) return false;
  const before = parts(source),
    after = parts(next);
  return (
    !sameName(before.name, after.name) &&
    before.regions.every((region) => after.regions.includes(region))
  );
}

function distinctPlaces(places: Place[]) {
  const result: Place[] = [];
  for (const p of places) {
    // OSM often returns the administrative polygon and its town centre.
    const duplicate = result.some(
      (q) =>
        p.name === q.name &&
        p.country === q.country &&
        p.admin1 === q.admin1 &&
        p.admin2 === q.admin2 &&
        ((p.latitude === q.latitude && p.longitude === q.longitude) ||
          (p.geocoder === "Photon" &&
            p.admin1 &&
            Math.abs(p.latitude - q.latitude) < 0.1 &&
            Math.abs(p.longitude - q.longitude) < 0.1)),
    );
    if (!duplicate) result.push(p);
  }
  return result;
}

function sameName(a: string, b: string) {
  // A province and a city can share their stem, e.g. 吉林省 and 吉林市.
  if (/[省市都]$/u.test(a) && /[省市都]$/u.test(b) && a.at(-1) !== b.at(-1)) return false;
  return canonical(a) === canonical(b);
}

function matchesRegion(place: Place, regions: string[]) {
  return regions.every((region) =>
    [place.admin1, place.admin2, place.country].some((s) => s && sameName(s, region)),
  );
}

export async function geocode(
  location: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): Promise<ResolveResult<Place>> {
  const { name, regions } = parts(location);
  if (!name || !/^[\p{L}\p{M} .’',，-]{1,80}$/u.test(location)) return { status: "not_found" };
  // Match names in the script supplied by the user, independent of the UI language.
  const language = /\p{Script=Arabic}/u.test(name)
    ? "ar"
    : /\p{Script=Hangul}/u.test(name)
      ? "ko"
      : /天気|東京|[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name)
        ? "ja"
        : /\p{Script=Han}/u.test(name)
          ? "zh"
          : /[áéíóúñ]/iu.test(name)
            ? "es"
            : "en";
  const options = { signal, redirect: "error" as const };
  const res = await fetchImpl(
    "https://geocoding-api.open-meteo.com/v1/search?name=" +
      encodeURIComponent(name) +
      "&count=5&language=" +
      language +
      "&format=json",
    options,
  );
  if (!res.ok) throw new Error("Weather geocoding failed.");
  const { results = [] } = z
    .object({ results: z.array(z.unknown()).optional() })
    .parse(await res.json());
  const matches = results.flatMap((row): Place[] => {
    const parsed = primary.safeParse(row);
    if (!parsed.success || !sameName(parsed.data.name, name)) return [];
    const place: Place = { ...parsed.data, geocoder: "Open-Meteo" };
    return matchesRegion(place, regions) ? [place] : [];
  });
  if (matches.length) return resolveMatches(distinctPlaces(matches));

  // Only send a public place name, never the user's message. No fuzzy match
  // and no POIs or businesses as a substitute for a missing administrative area.
  signal.throwIfAborted();
  const query = [name, ...regions].join(" ");
  const fallback = await fetchImpl(
    "https://photon.komoot.io/api/?limit=3&q=" + encodeURIComponent(query),
    options,
  );
  if (!fallback.ok) throw new Error("Weather location service unavailable.");
  const { features } = z.object({ features: z.array(z.unknown()) }).parse(await fallback.json());
  const unverified: Place[] = [];
  const candidates = features.flatMap((feature): Place[] => {
    const result = secondary.safeParse(feature);
    if (!result.success) return [];
    const { properties: p, geometry } = result.data;
    if (!sameName(p.name, name)) return [];
    const [longitude, latitude] = geometry.coordinates;
    const place: Place = {
      name: p.name,
      admin1: p.state,
      admin2: p.city,
      country: p.country,
      latitude,
      longitude,
      geocoder: "Photon",
    };
    if (matchesRegion(place, regions)) return [place];
    // Photon may omit the prefecture. Offer the provincial match for
    // confirmation instead of silently dropping a requested city.
    if (
      !p.city &&
      p.state &&
      regions.some((r) => r.endsWith("市")) &&
      matchesRegion(
        place,
        regions.filter((r) => !r.endsWith("市")),
      )
    )
      unverified.push(place);
    return [];
  });
  if (!candidates.length && unverified.length)
    return { status: "ambiguous", candidates: distinctPlaces(unverified) };
  return resolveMatches(distinctPlaces(candidates));
}
