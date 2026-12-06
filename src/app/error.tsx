"use client";

import { useEffect } from "react";
import { ErrorPage } from "@/components/error-page";

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("RADES page error", error);
  }, [error]);

  return <ErrorPage title="Something went wrong" message="We couldn’t load this page. Please try again." statusCode={500} reference={error.digest} primaryAction={{ label: "Try again", onClick: reset }} secondaryAction={{ label: "Go home", href: "/" }} />;
}
