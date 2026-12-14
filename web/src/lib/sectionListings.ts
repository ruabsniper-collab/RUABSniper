import { courseInstructors } from "./courseInstructors";
import type { Course, Section, SectionWithCourse } from "../types/db";

/** Preserve the exact listing's title, credits, core codes and school identity. */
export function sectionWithCourse(section: Section, course: Course): SectionWithCourse {
  const listing = course.section_listings?.[section.index_number];
  const courses = listing ? { ...course, ...listing, course_string: listing.course_string ?? null } : course;
  return { ...section, instructors: courseInstructors(section, courses.course_string), courses };
}
