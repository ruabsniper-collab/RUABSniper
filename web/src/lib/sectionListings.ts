import type { Course, Section, SectionWithCourse } from "../types/db";

/** Preserve the exact listing's title, credits, core codes and school identity. */
export function sectionWithCourse(section: Section, course: Course): SectionWithCourse {
  const listing = course.section_listings?.[section.index_number];
  return { ...section, courses: listing ? { ...course, ...listing, course_string: listing.course_string ?? null } : course };
}
