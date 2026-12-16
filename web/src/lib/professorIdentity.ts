import type { ProfessorRmpMatch } from "../types/db";

const token = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const givenParts = (name: string) => name.replace(/\([^)]*\)/g, " ").trim().split(/\s+/).map(token).filter(Boolean);
const surname = (name: string) => token(name.replace(/\s+(?:jr|sr|ii|iii|iv)\.?$/i, ""));

export function compatibleProfessorFirstName(instructorName: string, firstName: string | null | undefined): boolean {
  return compatibleGivenParts(givenParts(instructorName.split(",")[1] ?? ""), firstName);
}

function compatibleGivenParts([given, middle]: string[], firstName: string | null | undefined) {
  const [candidate, second] = givenParts(firstName ?? "");
  if (!given || !candidate || !(given === candidate || (given.length === 1 && candidate.startsWith(given)))) return false;
  if (!middle || !second) return true;
  return middle === second || (Math.min(middle.length, second.length) === 1 && middle[0] === second[0]);
}

export function compatibleSurname(name: string, last: string | null | undefined): boolean {
  const expected = surname(name.split(",")[0]);
  return !!expected && expected === surname(last ?? "");
}

// Validate once on ingestion. Search, sorting and profile taps must agree, even
// while the nightly matching job is still refreshing older records.
export function trustedRating(r: ProfessorRmpMatch): boolean {
  if (r.match_method === "none" || !(r.confidence >= 0.72) || !r.rmp_legacy_id || !r.rmp_first_name || !r.rmp_last_name) return false;
  const parts = givenParts(r.instructor_name.split(",")[1] ?? "");
  return !!parts[0] && parts[0].length > 1 && compatibleGivenParts(parts, r.rmp_first_name)
    && compatibleSurname(r.instructor_name, r.rmp_last_name)
    && Number.isSafeInteger(r.num_ratings) && r.num_ratings! >= 0
    && r.avg_rating != null && Number.isFinite(r.avg_rating) && r.avg_rating <= 5
    && (r.num_ratings === 0 ? r.avg_rating >= 0 : r.avg_rating >= 1)
    && /^[1-9]\d*$/.test(r.rmp_legacy_id ?? "")
    && r.profile_url === "https://www.ratemyprofessors.com/professor/" + r.rmp_legacy_id;
}
