const PLACEHOLDER_SECRET_PATTERN =
  /replace-me|replace-with|example\.com|your-key|your-key-here|<.*>|xxx{3,}/i;

/**
 * Treat only explicit local development/test or unset NODE_ENV as non-public.
 * Public deployment environments (`production`, `staging`, case variants, or
 * unknown non-dev values) fail closed with no hardcoded secrets or demo login.
 */
export function isLocalDevOrTestEnv(nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
  const normalized = (nodeEnv ?? '').trim().toLowerCase();
  return normalized === '' || normalized === 'development' || normalized === 'test';
}

export function isPublicDeployEnv(nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
  return !isLocalDevOrTestEnv(nodeEnv);
}

/**
 * Resolve a symmetric secret across candidate env vars, failing fast in any
 * non-dev/test environment if missing, blank, or still set to a placeholder.
 */
export function resolveRuntimeSecret(input: {
  envKeys: readonly string[];
  devFallback: string;
  missingMessage: string;
  nodeEnv?: string;
}): string {
  const isPublic = isPublicDeployEnv(input.nodeEnv);
  for (const key of input.envKeys) {
    const value = process.env[key]?.trim();
    if (!value) continue;
    if (isPublic && PLACEHOLDER_SECRET_PATTERN.test(value)) {
      throw new Error(input.missingMessage);
    }
    return value;
  }
  if (isPublic) {
    throw new Error(input.missingMessage);
  }
  return input.devFallback;
}
