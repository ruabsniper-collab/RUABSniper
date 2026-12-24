import type { ProfessorRmpMatch } from "../types/db";
import { ArrowUpRightIcon, StarIcon } from "./icons";

export function RatingBadge({ rating, name, unavailable, tile = false }: { unavailable?: boolean; rating: ProfessorRmpMatch | null | undefined; name?: string; tile?: boolean }) {
  const label = name && <span className="section-professor-name">{name}</span>;
  const wrap = tile ? "section-rmp-tile" : name ? "section-professor-details" : "badge";
  if (!rating || rating.confidence < 0.72 || rating.avg_rating == null || !rating.profile_url) {
    return <span className={wrap}>{tile && <span className="section-score-label">RMP rating</span>}{label}<span className="badge unrated">{unavailable ? "RMP unavailable" : "No RMP match"}</span></span>;
  }
  const tone = rating.avg_rating >= 4 ? "high" : rating.avg_rating >= 3 ? "mid" : "low";
  const count = rating.num_ratings;
  const score = count ? rating.avg_rating.toFixed(1) : null;
  return (
    <a className={wrap} href={rating.profile_url} target="_blank" rel="noopener noreferrer"
      aria-label={`View ${name ?? "professor"} on Rate My Professors, ${rating.num_ratings ? rating.avg_rating.toFixed(1) + " from " + rating.num_ratings + " ratings" : "no ratings yet"}`}
      onClick={e => e.stopPropagation()}>
      {tile && <span className="section-score-label">RMP rating <ArrowUpRightIcon /></span>}
      {tile && score && <strong className={`section-score rating-${tone}`}><StarIcon /> {score}</strong>}
      {label}
      {score ? <span className={`badge rating-${tone}`}>
        {!tile && <strong><StarIcon /> {score}</strong>}
        <span className="badge-sub">{count} rating{count === 1 ? "" : "s"}</span>
      </span> : <span className="badge unrated">No ratings yet</span>}
      {!tile && <span className="profile-arrow" aria-hidden="true"><ArrowUpRightIcon /></span>}
    </a>
  );
}
