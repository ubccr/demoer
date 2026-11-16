export const port = Number(process.env.BACKEND_PORT) || 3001;
// Unset means every interface. Set 127.0.0.1 behind a same-host proxy so tutorial containers cannot reach the backend directly.
export const hostname = process.env.BACKEND_HOST?.trim() || undefined;
export const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:3000";

// Proxy subdomains are deliberately not allowed: they serve learner-controlled content and are same-site, so they would read the API (invite codes included) as whoever visited.
export function isAllowedOrigin(origin: string): boolean {
    return origin === FRONTEND_URL;
}
