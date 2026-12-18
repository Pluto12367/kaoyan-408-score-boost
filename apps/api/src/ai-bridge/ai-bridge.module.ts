/**
 * AI Bridge Module (M6-a).
 *
 * Exposes the AI_BRIDGE provider built from env (AI_BACKEND=local|python).
 * Default is local — zero behavior change; python mode is a production
 * behavior switch gated on Owner approval (docs/migration/11 §4/§10).
 * Consumers inject 'AI_BRIDGE' starting M6-b.
 */

import { isPublicDeployEnv } from '../auth/auth-environment';
import { Module } from '@nestjs/common';
import { AiBridgeService, createAiBridgeFromEnv } from './ai-bridge.service';

@Module({
  providers: [
    {
      provide: 'AI_BRIDGE',
      useFactory: (): AiBridgeService | null => isPublicDeployEnv() ? null : createAiBridgeFromEnv(),
    },
  ],
  exports: ['AI_BRIDGE'],
})
export class AiBridgeModule {}
