const SENSITIVE_KEYS = [
  'password',
  'passwordHash',
  'token',
  'accessToken',
  'refreshToken',
  'access_token',
  'accessTokenEnc',
  'input_token',
  'appsecret_proof',
  'verifyToken',
  'appSecret',
  'idToken',
  'secret',
  'apiKey',
  'authorization',
  'cookie',
  'phone',
  'phoneNumber',
  'mobile',
  'email',
];

/**
 * Never log tokens, passwords, phone numbers or emails. Covers the key at the
 * top level and up to three levels deep (pino wildcards match one level each).
 */
export const REDACT_PATHS: string[] = [
  ...SENSITIVE_KEYS,
  ...SENSITIVE_KEYS.map((k) => `*.${k}`),
  ...SENSITIVE_KEYS.map((k) => `*.*.${k}`),
  ...SENSITIVE_KEYS.map((k) => `*.*.*.${k}`),
  'req.headers.authorization',
  'req.headers.cookie',
  'headers.authorization',
  'headers.cookie',
  'headers["set-cookie"]',
];
