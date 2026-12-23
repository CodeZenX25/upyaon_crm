/** Never log tokens, passwords, phone numbers or emails. Shared by every app's logger. */
export const REDACT_PATHS = [
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'authorization',
  'phone',
  'email',
  '*.password',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.authorization',
  '*.phone',
  '*.email',
  'req.headers.authorization',
  'req.headers.cookie',
];
