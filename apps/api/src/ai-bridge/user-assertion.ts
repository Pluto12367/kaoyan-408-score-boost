import { createHmac } from 'node:crypto';

export interface UserAssertionInput {
  userId: string;
  requestId: string;
  serviceToken: string;
  ttlSeconds?: number;
  now?: number;
}

export function createUserAssertion(input: UserAssertionInput): string {
  const userId = input.userId?.trim();
  const requestId = input.requestId?.trim();
  const serviceToken = input.serviceToken?.trim();
  if (!userId) throw new Error('createUserAssertion requires userId');
  if (!requestId) throw new Error('createUserAssertion requires requestId');
  if (!serviceToken) throw new Error('createUserAssertion requires serviceToken');
  const ttlSeconds = input.ttlSeconds ?? 60;
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error('createUserAssertion ttlSeconds must be positive');
  }
  const now = input.now ?? Date.now();
  const payload = Buffer.from(
    JSON.stringify({
      sub: userId,
      requestId,
      exp: Math.floor(now / 1000) + Math.floor(ttlSeconds),
    }),
  ).toString('base64url');
  const signature = createHmac('sha256', serviceToken).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
