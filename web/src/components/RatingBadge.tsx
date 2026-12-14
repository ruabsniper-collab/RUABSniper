import type { ProfessorRmpMatch } from "../types/db";

export function RatingBadge({ rating, name, unavailable }: { unavailable?: boolean; rating: ProfessorRmpMatch | null | undefined; name?: string }) {
  const label = name && <span className="section-professor-name">{name}</span>;
  const wrap = name ? "section-professor-details" : "badge";
  if (!rating || rating.confidence < 0.72 || rating.avg_rating == null || !rating.profile_url) {
    return <span className={wrap}>{label}<span className="badge unrated">{unavailable ? "RMP unavailable" : "No RMP match"}</span></span>;
  }
  const tone = rating.avg_rating >= 4 ? "high" : rating.avg_rating >= 3 ? "mid" : "low";
  return (
    <a className={wrap} href={rating.profile_url} target="_blank" rel="noopener noreferrer"
      aria-label={`View ${name ?? "professor"} on Rate My Professors, ${rating.num_ratings ? rating.avg_rating.toFixed(1) + " from " + rating.num_ratings + " ratings" : "no ratings yet"}`}
      onClick={e => e.stopPropagation()}>
      {label}
      {rating.num_ratings ? <span className={`badge rating-${tone}`}>
        <strong>★ {rating.avg_rating.toFixed(1)}</strong>
        <span className="badge-sub">{rating.num_ratings} rating{rating.num_ratings === 1 ? "" : "s"}</span>
      </span> : <span className="badge unrated">No ratings yet</span>}
      <span className="profile-arrow" aria-hidden="true">↗</span>
    </a>
  );
}
