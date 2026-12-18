import { Injectable } from '@nestjs/common';
import type { DiagnosticProfile, Subject } from '@kaoyan408/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class LearningProfileRepository {
  constructor(private readonly prisma: PrismaService) {}

  get enabled() {
    return Boolean(process.env.DATABASE_URL);
  }

  async load(userId?: string): Promise<Map<string, DiagnosticProfile>> {
    const profiles = new Map<string, DiagnosticProfile>();
    if (!this.enabled) return profiles;

    const select = {id:true,targetScore:true,currentScore:true,dailyHours:true,
      remainingDays:true,studyStage:true,weakestSubject:true,diagnosis:true};
    const users = userId === undefined
      ? await this.prisma.user.findMany({select, where:{
          targetScore:{not:null},currentScore:{not:null},dailyHours:{not:null},
          remainingDays:{not:null},studyStage:{not:null},weakestSubject:{not:null},
        }})
      : [await this.prisma.user.findUnique({where:{id:userId},select})];
    for (const user of users) {
      if (!user || user.targetScore == null || user.currentScore == null || user.dailyHours == null ||
          user.remainingDays == null || user.studyStage == null || user.weakestSubject == null) continue;
      profiles.set(user.id, {
        targetScore: user.targetScore,
        currentScore: user.currentScore,
        remainingDays: user.remainingDays,
        dailyHours: user.dailyHours,
        stage: user.studyStage as DiagnosticProfile['stage'],
        weakestSubject: user.weakestSubject as Subject,
        diagnosis: user.diagnosis ?? '已恢复学习诊断档案。',
      });
    }
    return profiles;
  }

  async save(userId: string, profile: DiagnosticProfile, tx?: Prisma.TransactionClient) {
    if (!this.enabled) return;
    // A0.2a: an explicit transaction client keeps the diagnostic write inside
    // the caller's onboarding transaction; omitted keeps the independent path.
    const db = tx ?? this.prisma;
    await db.user.update({
      where: { id: userId },
      data: {
        targetScore: profile.targetScore,
        currentScore: profile.currentScore,
        remainingDays: profile.remainingDays,
        dailyHours: profile.dailyHours,
        studyStage: profile.stage,
        weakestSubject: profile.weakestSubject,
        diagnosis: profile.diagnosis,
      },
    });
  }
}
