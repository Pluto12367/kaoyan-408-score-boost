import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import type { UserProfile } from '@kaoyan408/shared';
import { CurrentUser } from '../auth/current-user.decorator';
import { RoleGuard } from '../auth/role.guard';
import { Roles } from '../auth/roles.decorator';
import { isPlanWriteGuardError } from '../study/plan-write-guard';
import { isValidManualRequestKey, ScoreCenterService } from './service';

const ALLOWED_MINUTES = new Set([30, 60, 120, 180]);

@Controller()
export class ScoreCenterController {
  private readonly logger = new Logger(ScoreCenterController.name);

  constructor(private readonly scoreCenterService: ScoreCenterService) {}

  @Get('knowledge/mastery')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getMyMastery(@CurrentUser() user: UserProfile) {
    return this.scoreCenterService.getMyMastery(user.id);
  }

  @Get('mastery-trend')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getMasteryTrend(@CurrentUser() user: UserProfile, @Query('days') days?: string) {
    const parsed = days ? Number.parseInt(days, 10) : 14;
    return this.scoreCenterService.getMasteryTrend(user.id, Number.isNaN(parsed) ? 14 : parsed);
  }

  @Get('knowledge/:id')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getKnowledgeDetail(@CurrentUser() user: UserProfile, @Param('id') id: string) {
    const detail = await this.scoreCenterService.getKnowledgeDetail(user.id, id);
    if (!detail) throw new NotFoundException(`Knowledge point ${id} was not found`);
    return detail;
  }

  @Get('knowledge/:id/quest')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getNodeQuest(@CurrentUser() user: UserProfile, @Param('id') id: string) {
    return this.scoreCenterService.getNodeQuest(user.id, id);
  }

  @Get('wrong-questions/:questionId/exam-links')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async getWrongQuestionExamLinks(@CurrentUser() user: UserProfile, @Param('questionId') questionId: string) {
    return this.scoreCenterService.getWrongQuestionExamLinks(questionId);
  }

  @Post('knowledge/:id/quest/complete')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async completeNodeQuest(
    @CurrentUser() user: UserProfile,
    @Param('id') id: string,
    @Body() body: { accuracy?: number },
  ) {
    const accuracy = typeof body.accuracy === 'number' ? body.accuracy : 0;
    const result = await this.scoreCenterService.completeNodeQuest(user.id, id, accuracy);
    if (!result) throw new NotFoundException(`Knowledge point ${id} was not found`);
    return result;
  }

  @Post('score-center/generate')
  @UseGuards(RoleGuard)
  @Roles('student', 'teacher', 'admin')
  async generate(
    @CurrentUser() user: UserProfile,
    @Body() body: { targetExamDate?: string; availableMinutes?: number; requestKey?: unknown },
    @Res({ passthrough: true }) res: Response,
  ) {
    if (typeof body.availableMinutes !== 'number' || !ALLOWED_MINUTES.has(body.availableMinutes)) {
      throw new BadRequestException('INVALID_AVAILABLE_MINUTES');
    }
    // FOLLOW-UP-04: requestKey is optional for legacy clients, but when present
    // it must already be one canonical UUID token. Rejecting before any service
    // call guarantees an invalid identifier performs zero writes.
    if (body.requestKey !== undefined && !isValidManualRequestKey(body.requestKey)) {
      throw new BadRequestException('INVALID_REQUEST_KEY');
    }
    // S1-I0 (INV-3 / API-5): the exam timeline is resolved server-side from the
    // canonical source (`User.examDate`). A client-supplied value is IGNORED,
    // never silently adopted — and the rejection is observable, so a client that
    // still invents an exam date leaves a trace instead of influencing the plan.
    if (body.targetExamDate != null) {
      this.logger.warn(
        'client_exam_date_ignored: /score-center/generate received a client-supplied targetExamDate; ' +
          'the canonical server-side exam timeline was used instead.',
      );
    }
    try {
      return await this.scoreCenterService.generateDailyPlan(user.id, {
        availableMinutes: body.availableMinutes as 30 | 60 | 120 | 180,
        requestKey: body.requestKey,
      });
    } catch (error) {
      // A0.1: plan-lifecycle safety rejections are NOT generation failures. They
      // must reach the client with their own status instead of being downgraded
      // into a 200 "stale plan" response that would hide a conflict.
      if (isPlanWriteGuardError(error)) {
        this.logger.warn(`plan_write_guard_rejected: ${error.code}`);
        if (error.status === 503) {
          throw new ServiceUnavailableException(error.code);
        }
        if (error.status === 409) {
          throw new ConflictException(error.code);
        }
        throw error;
      }
      this.logger.error(
        'Score-center plan generation failed, falling back to the last valid plan',
        error instanceof Error ? error.stack : String(error),
      );
      const fallback = await this.scoreCenterService.getTodayScoreCenterPlan(user.id);
      if (!fallback) throw error;
      res.status(200);
      return { ...fallback, stale: true };
    }
  }
}

function parseIsoDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
