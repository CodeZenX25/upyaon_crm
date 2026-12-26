/** Only same-site relative paths may be used as a post-login destination (no open redirects). */
export function safeNext(value: string | null | undefined, fallback = '/'): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return fallback;
  }
  if (/^\/(login|forgot-password|reset-password)(\/|\?|#|$)/.test(value)) return fallback;
  return value;
}
