// Only the hosted editor supports the session and write endpoints used by Gitleaf.
export function extractProjectId(url?: string): string | null {
  return url?.match(/^https:\/\/www\.overleaf\.com\/project\/([a-f0-9]+)(?=[/?#]|$)/i)?.[1] ?? null;
}
