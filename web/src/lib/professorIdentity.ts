const nameToken = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z]/g, "");

/** A shared surname cannot compensate for a different given name. */
export function compatibleProfessorFirstName(instructorName: string, firstName: string | null | undefined): boolean {
  const given = instructorName.split(",")[1]?.trim().split(/\s+/)[0];
  if (!given || !firstName) return false;
  const first = nameToken(given), candidate = nameToken(firstName.trim().split(/\s+/)[0]);
  return Boolean(first && candidate && (first === candidate || (first.length === 1 && candidate.startsWith(first))));
}
