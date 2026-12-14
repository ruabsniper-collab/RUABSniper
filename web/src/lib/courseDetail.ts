type Rated = { section_number: string; professorRating?: { avg_rating: number | null; num_ratings: number | null } | null };

function score(row: Rated) {
  const rating = row.professorRating;
  return rating?.num_ratings ? rating.avg_rating ?? 0 : 0;
}

export function byProfessor(a: Rated, b: Rated) {
  return score(b) - score(a) ||
    (score(a) ? (b.professorRating?.num_ratings ?? 0) - (a.professorRating?.num_ratings ?? 0) : 0) ||
    a.section_number.localeCompare(b.section_number, "en", { numeric: true });
}

const normalize = (name: string) => name.trim().toUpperCase().replace(/\s+/g, " ").replace(/, */g, ", ");
const teamKey = (members: string[]) => [...new Set(members.map(normalize))].sort().join(" + ");

export function gradeRoster(names: string[], roster: string[][], expanded: boolean) {
  const current = new Set(roster.flat().map(normalize).filter(Boolean));
  const groups = new Set(roster.map(teamKey));
  const lastNames = new Set([...current].map(n => n.split(",")[0]));
  const possible = names.filter(name => !name.includes(" + ") && name.includes(",") &&
    !current.has(normalize(name)) && current.has(normalize(name).split(",")[0]));
  const matches = names.filter(name => possible.includes(name) || (name.includes(" + ") ? groups.has(teamKey(name.split(" + "))) :
    name.includes(",") ? current.has(normalize(name)) : lastNames.has(normalize(name))));
  const visible = expanded ? names : matches;
  const known = new Set(matches.flatMap(n => n.split(" + ").map(normalize)));
  return {
    matches,
    possible,
    individual: visible.filter(n => !n.includes(" + ") && n.includes(",") && !possible.includes(n)),
    surnames: visible.filter(n => !n.includes(" + ") && !n.includes(",")),
    teams: visible.filter(n => n.includes(" + ")),
    missing: [...current].filter(n => n.includes(",") && !known.has(n)).sort()
  };
}
