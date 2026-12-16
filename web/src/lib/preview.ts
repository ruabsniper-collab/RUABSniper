import { createContext } from "react";
import type { SectionWithCourse } from "../types/db";

export type Preview = { section?: SectionWithCourse; buffer?: number };
export const PreviewContext = createContext<(preview: Preview) => void>(() => {});
