const AUTH_PATHS = ["/sign-in", "/sign-up", "/forgot-password", "/reset-password", "/verify-email"];

export function safeReturnPath(value: unknown, fallback = "/"): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\u0000-\u001f\u007f]/.test(value)) return fallback;

  try {
    const parsed = new URL(value, "https://rades.invalid");
    if (parsed.origin !== "https://rades.invalid" || !parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return fallback;
    const decodedPathname = decodeURIComponent(parsed.pathname);
    if (decodedPathname.includes("\\") || decodedPathname.startsWith("//")) return fallback;
    if (AUTH_PATHS.some(path => decodedPathname === path || decodedPathname.startsWith(`${path}/`))) return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
