import { SetMetadata } from '@nestjs/common';
import type { UserRole } from '@kaoyan408/shared';

export const ROLES_KEY = 'roles';
export const IS_PUBLIC_KEY = 'isPublic';

export function Roles(...roles: UserRole[]) {
  return SetMetadata(ROLES_KEY, roles);
}

/** Explicit opt-out for routes that intentionally serve unauthenticated traffic. */
export function Public() {
  return SetMetadata(IS_PUBLIC_KEY, true);
}
