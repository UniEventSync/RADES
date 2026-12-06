"use client";

import { ErrorPage } from "@/components/error-page";

export default function NotFound() {
  return <ErrorPage title="We couldn’t find that page" message="The page may have moved, or the address may be incorrect." statusCode={404} primaryAction={{ label: "Explore events", href: "/events" }} secondaryAction={{ label: "Go back", onClick: () => window.history.back() }} />;
}
