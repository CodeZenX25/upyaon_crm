// Runs once at server startup: fail fast if configuration is invalid.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { getConfig } = await import('./config');
    getConfig();
  }
}
