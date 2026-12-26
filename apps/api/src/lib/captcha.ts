/**
 * Pluggable captcha hook for public forms. No provider is bundled: register one at startup with
 * `setCaptchaVerifier` (Cloudflare Turnstile, hCaptcha, reCAPTCHA...). A form with
 * `captchaRequired` and NO registered verifier fails closed (503), it never skips the check.
 */
export interface CaptchaVerifier {
  /** true = a human; false = rejected. May throw on a provider outage (treated as unavailable). */
  verify(token: string | null, ctx: { ip: string; formKey: string }): Promise<boolean>;
}

let verifier: CaptchaVerifier | null = null;

export const setCaptchaVerifier = (v: CaptchaVerifier | null): void => {
  verifier = v;
};
export const getCaptchaVerifier = (): CaptchaVerifier | null => verifier;
