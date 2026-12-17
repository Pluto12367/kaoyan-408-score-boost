import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ScoreCenterController } from './routes';
import { ScoreCenterService } from './service';
import { RecommendationService } from '../study/recommendation.service';
import { RecommendationActionAdapterService } from '../study/recommendation-action-adapter.service';
import { StudyPlanRepository } from '../study/study-plan.repository';
import { ErrorPatternService } from '../study/error-pattern.service';
import { ErrorDiagnosisService } from '../study/error-diagnosis.service';
import { TrainingPrescriptionService } from '../study/training-prescription.service';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [ScoreCenterController],
  providers: [
    ScoreCenterService,
    RecommendationService,
    RecommendationActionAdapterService,
    StudyPlanRepository,
    // LEARNING-LOOP-001 B2-b：处方富化需要在本模块内可解析的处方服务。
    // 这三个服务都是**无状态只读投影**（仅依赖可选的 Prisma 客户端与纯逻辑），
    // 因此在本模块再注册一份不会引入共享可变状态；这也避免了
    // StudyModule ↔ ScoreCenterModule 的反向 import（StudyModule 已 import 本模块，
    // 反向即形成模块环，属 current-sprint §8 登记的地雷）。
    ErrorPatternService,
    ErrorDiagnosisService,
    TrainingPrescriptionService,
  ],
  // S2: StudyPlanRepository is exported for the transfer-probe plan carrier
  // (C2) — the probe plan is the only new writer, reusing the same repository.
  exports: [ScoreCenterService, RecommendationService, RecommendationActionAdapterService, StudyPlanRepository],
})
export class ScoreCenterModule {}
