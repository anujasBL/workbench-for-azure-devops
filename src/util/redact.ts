/**
 * Scrubs anything that looks like a credential from text before it is logged.
 * Applied to every line the extension writes to its output channel, as a
 * second line of defence: the HTTP layer never logs headers or bodies anyway.
 */

const PATTERNS: Array<[RegExp, string]> = [
  // Authorization header values
  [/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, '$1 [REDACTED]'],
  // JWTs (Entra access tokens)
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, '[REDACTED-JWT]'],
  // Credentials embedded in URLs: https://user:secret@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[REDACTED]@'],
  // query-string style secrets
  [/\b(access_token|token|pat|password|client_secret)=([^&\s]+)/gi, '$1=[REDACTED]'],
  // Azure DevOps PATs: 84 characters with "AZDO" at 76-80, and legacy 52-char base32 PATs
  [/\b[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4}\b/g, '[REDACTED-PAT]'],
  [/\b[a-z2-7]{52}\b/g, '[REDACTED-PAT]'],
];

export function redact(text: string): string {
  let out = text;
  for (const [pattern, replacement] of PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** Redacts every value it is told is secret, plus the generic patterns. */
export function redactKnown(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 8) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  return redact(out);
}
