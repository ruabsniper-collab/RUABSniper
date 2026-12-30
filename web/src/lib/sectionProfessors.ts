import type { ProfessorRmpMatch, SectionWithCourse } from "../types/db";

export function sectionProfessors({ instructors, professorRatings }: Pick<SectionWithCourse, "instructors" | "professorRatings">) {
  const byName = new Map<string, { name: string; rating: ProfessorRmpMatch | null }>();

  instructors.forEach((rawName, index) => {
    const name = rawName.trim();
    if (!name) return;
    const key = name.toLowerCase().replace(/\s*,\s*/g, ", ").replace(/\s+/g, " ");
    // An unverified identity must never replace or hide another instructor.
    const candidate = professorRatings?.[index];
    const rating = candidate?.rmp_legacy_id && candidate.match_method !== "none" && candidate.confidence >= 0.72
      ? candidate : null;
    const previous = byName.get(key);
    if (!previous) {
      byName.set(key, { name, rating });
    } else if (!previous.rating?.rmp_legacy_id && rating?.rmp_legacy_id) {
      previous.rating = rating;
    }
  });

  // Catalog aliases can point to the same verified RMP profile.
  const seenProfiles = new Set<string>();
  return [...byName.values()].filter(({ rating }) => {
    const id = rating?.rmp_legacy_id;
    if (!id) return true;
    if (seenProfiles.has(id)) return false;
    seenProfiles.add(id);
    return true;
  });
}
