import { Navigate } from "react-router-dom";

// Old bookmarks use the same live list as the Snipes tab. Avoid a second
// polling loop and independent copy of the cached seat statuses.
export function OpenSnipesPage() {
  return <Navigate replace to="/watches?status=open" />;
}
