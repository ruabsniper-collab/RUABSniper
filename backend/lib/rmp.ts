// Unofficial RateMyProfessors GraphQL client.
//
// RMP has no public API. This speaks to the same internal GraphQL endpoint
// their own site uses, the way community wrapper packages
// (@mtucourses/rate-my-professors, ratemyprofessor-api) do. It can break if
// RMP changes their schema — every call is wrapped so a break degrades to
// "no match" rather than crashing the whole ingest run.

import { distance } from "fastest-levenshtein";
import { compatibleProfessorFirstName, compatibleSurname } from "../../web/src/lib/professorIdentity.js";

const ENDPOINT = "https://www.ratemyprofessors.com/graphql";
// Well-known public token used by RMP's own web client for unauthenticated
// reads (base64 of "test:test"). Not a secret of ours.
const AUTH_HEADER = "Basic dGVzdDp0ZXN0";

export const RUTGERS_RMP_SCHOOL_ID = "825";

function schoolGraphId(numericId: string): string {
  return Buffer.from(`School-${numericId}`).toString("base64");
}

export type RmpCandidate = {
  legacyId: string;
  firstName: string;
  lastName: string;
  department: string | null;
  avgRating: number | null;
  numRatings: number | null;
  wouldTakeAgainPercent: number | null;
  avgDifficulty: number | null;
};

const SEARCH_QUERY = `
  query RuabsniperTeacherSearch($text: String!, $schoolID: ID!) {
    newSearch {
      teachers(query: { text: $text, schoolID: $schoolID }) {
        edges {
          node {
            legacyId
            firstName
            lastName
            department
            avgRating
            numRatings
            wouldTakeAgainPercent
            avgDifficulty
          }
        }
      }
    }
  }
`;

const REQUEST_TIMEOUT_MS = 20_000;

/** Refresh the already matched profile without searching for a different person. */
export async function getProfessor(legacyId:string):Promise<RmpCandidate>{
  if(!/^\d+$/.test(legacyId))throw new Error("Invalid RMP profile ID");
  const res=await fetch(ENDPOINT,{
    method:"POST",headers:{"Content-Type":"application/json",Authorization:AUTH_HEADER},
    body:JSON.stringify({query:`query RuabsniperTeacherRefresh($id:ID!){node(id:$id){... on Teacher {
      legacyId firstName lastName department avgRating numRatings wouldTakeAgainPercent avgDifficulty school { legacyId }
    }}}`,variables:{id:Buffer.from(`Teacher-${legacyId}`).toString("base64")}}),
    signal:AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if(!res.ok)throw new Error(`RMP profile ${res.status} ${res.statusText}`);
  const json=await res.json() as {data?:{node?:RmpCandidate & {school?:{legacyId:string|number}}};errors?:unknown};
  const node=json.data?.node;
  // This Rutgers mathematician's 477 reviews are under RMP's second
  // Rutgers listing. The instructor's CV confirms that assignment.
  // Never broaden school searches, or accept other profiles from that listing.
  const reviewedRutgersProfile = legacyId === "2973906" && String(node?.school?.legacyId) === "824"
    && node?.department === "Mathematics" && node.firstName === "Swee Hong" && node.lastName === "Chan";
  if(json.errors || !node || String(node.legacyId)!==legacyId ||
    (String(node.school?.legacyId)!==RUTGERS_RMP_SCHOOL_ID && !reviewedRutgersProfile) ||
    !Number.isSafeInteger(node.numRatings) || node.numRatings!<0 ||
    typeof node.avgRating!=="number" || !Number.isFinite(node.avgRating) || node.avgRating<0 || node.avgRating>5)
    throw new Error("RMP profile could not be verified; keeping the previous ratings");
  return {...node,legacyId:String(node.legacyId)};
}

export async function searchProfessors(
  nameText: string,
  schoolNumericId = RUTGERS_RMP_SCHOOL_ID,
): Promise<RmpCandidate[]> {
  // Without a timeout, a fetch whose underlying connection dies silently
  // (e.g. the laptop running match-professors.ts sleeps mid-request) never
  // resolves or rejects — the whole batch run hangs forever on that one
  // await, indistinguishable from "still working" until someone notices no
  // progress is being made. Verified live: a 12-run reprocessing job sat at
  // "running" with zero new output for 7 hours after a lid-close.
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: AUTH_HEADER,
    },
    body: JSON.stringify({
      query: SEARCH_QUERY,
      variables: { text: nameText, schoolID: schoolGraphId(schoolNumericId) },
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`RMP graphql ${res.status} ${res.statusText}`);
  }

  const json = (await res.json()) as {
    data?: { newSearch?: { teachers?: { edges?: { node: RmpCandidate }[] } } };
    errors?: unknown;
  };

  if (json.errors) {
    throw new Error(`RMP graphql errors: ${JSON.stringify(json.errors)}`);
  }

  return (json.data?.newSearch?.teachers?.edges ?? []).map((e) => e.node);
}

export function profileUrl(legacyId: string): string {
  return `https://www.ratemyprofessors.com/professor/${legacyId}`;
}

/** "Last, First Middle" (SOC format) -> { first, last } best-effort. */
export function splitSocName(socName: string): { first: string; last: string } {
  const [lastRaw, restRaw] = socName.split(",").map((s) => s?.trim() ?? "");
  const first = (restRaw ?? "").split(/\s+/)[0] ?? "";
  return { first, last: lastRaw ?? "" };
}

function normalize(s: string): string {
  return s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/[^a-z\s]/g, "");
}

/** 0..1, higher = more similar. */
function similarity(a: string, b: string): number {
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return 0;
  const maxLen = Math.max(na.length, nb.length);
  return 1 - distance(na, nb) / maxLen;
}

export type MatchResult =
  | { method: "exact" | "fuzzy"; confidence: number; candidate: RmpCandidate }
  | { method: "none"; confidence: 0; candidate: null };

/**
 * Fuzzy-matches a SOC instructor name against RMP search results.
 * Gates: the normalized surname must match and a supplied given name must
 * agree independently. A shared surname cannot outweigh a different first name.
 *
 * When SOC gives no first name at all (a bare last name, no comma — this
 * happens for real, verified live against several Fall 2026 instructors
 * like "NIKPOUR" and "DESORBO"), don't blend in a full-name comparison —
 * `similarity(" nikpour", "fereydoun nikpour")` scores badly no matter how
 * right the match is, since half the comparison is empty. Score on the last
 * name alone only when the search results identify one distinct person.
 * Initial-only names require that same disambiguation.
 */
export function pickBestMatch(socName: string, candidates: RmpCandidate[]): MatchResult {
  const { first, last } = splitSocName(socName);
  if (!last || candidates.length === 0) return { method: "none", confidence: 0, candidate: null };

  let best: { score: number; candidate: RmpCandidate } | null = null;
  // A surname or initial alone is ambiguous when several distinct people fit it.
  const eligible = candidates.filter(c => compatibleSurname(last, c.lastName) &&
    (!first || compatibleProfessorFirstName(socName, c.firstName)));
  if ((!first || normalize(first).length === 1) && new Set(eligible.map(c => normalize(c.firstName))).size > 1)
    return { method: "none", confidence: 0, candidate: null };
  // Two rated profiles for the same name can belong to different people.
  // An unrated duplicate should never displace the sole reviewed profile.
  const reviewed = eligible.filter(c => (c.numRatings ?? 0) > 0);
  if (new Set(reviewed.map(c => String(c.legacyId))).size > 1)
    return { method: "none", confidence: 0, candidate: null };
  for (const c of reviewed.length ? reviewed : eligible) {
    const lastSim = similarity(last, c.lastName ?? "");
    if (lastSim < 0.6) continue;
    const score = first
      ? lastSim * 0.4 + similarity(`${first} ${last}`, `${c.firstName ?? ""} ${c.lastName ?? ""}`) * 0.6
      : lastSim;
    // Tie-break toward the more-reviewed profile — RMP sometimes has a
    // second, all-zero "ghost" entry for the same real person (seen live:
    // Fereydoun Nikpour has one with 71 ratings and one with 0).
    if (!best || score > best.score || (score === best.score && (c.numRatings ?? 0) > (best.candidate.numRatings ?? 0))) {
      best = { score, candidate: c };
    }
  }

  if (!best) return { method: "none", confidence: 0, candidate: null };
  if (best.score >= 0.97) return { method: "exact", confidence: best.score, candidate: best.candidate };
  if (best.score >= 0.72) return { method: "fuzzy", confidence: best.score, candidate: best.candidate };
  return { method: "none", confidence: 0, candidate: null };
}

/** Verify cached identity as well as profile ID before retaining an old match. */
export async function resolveProfessorMatch(socName: string, previousId?: string | null): Promise<MatchResult> {
  const { first, last } = splitSocName(socName);
  if (previousId && first && normalize(first).length > 1) {
    const profile = await getProfessor(previousId);
    const verified = pickBestMatch(socName, [profile]);
    if (verified.candidate) return verified;
  }
  return pickBestMatch(socName, await searchProfessors(first ? `${first} ${last}` : last));
}
