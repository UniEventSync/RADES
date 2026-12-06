import { ErrorPage } from "@/components/error-page";

export default function ForbiddenPage() {
  return <ErrorPage title="You don’t have access" message="Your account doesn’t have permission to view this page." statusCode={403} primaryAction={{ label: "Explore events", href: "/events" }} secondaryAction={{ label: "Go home", href: "/" }} />;
}
