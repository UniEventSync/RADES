"use client";

import "./globals.css";
import { ErrorPage } from "@/components/error-page";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <ErrorPage title="RADES is temporarily unavailable" message="We couldn’t load the application. Please try again." statusCode={500} reference={error.digest} primaryAction={{ label: "Try again", onClick: reset }} secondaryAction={{ label: "Go home", href: "/" }} />
      </body>
    </html>
  );
}
