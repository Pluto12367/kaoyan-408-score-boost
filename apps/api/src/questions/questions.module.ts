import { Module } from '@nestjs/common';
import { AiBridgeModule } from '../ai-bridge/ai-bridge.module';
import { AuthModule } from '../auth/auth.module';
import { QuestionsController, TeacherQuestionsController } from './questions.controller';
import { QuestionsService } from './questions.service';
import { AiVariantService } from './ai-variant.service';
import { AiTutorLogRepository } from '../study/ai-tutor-log.repository';
import { PrismaModule } from '../prisma/prisma.module';
import { ImportBatchService } from './import/import-batch.service';
import { ImportStorageService } from './import/import-storage.service';
import {
  QuestionImportAssetController,
  QuestionImportCandidateAssetController,
  QuestionImportController,
} from './import/question-import.controller';
import { QuestionTemplateService } from './import/question-template.service';
import { ImportCleanupInterceptor } from './import/import-cleanup.interceptor';
import { loadImportConfig, QUESTION_IMPORT_CONFIG } from './import/import-config';
import { ImportCandidateService } from './import/import-candidate.service';
import { ImportValidationService } from './import/import-validation';
import { ImportWorkerService } from './import/import-worker.service';
import { TableImportParser } from './import/table-import.parser';
import { ImportConfirmationService } from './import/import-confirmation.service';
import { ImportQualityService } from './import/import-quality.service';
import { MineruProvider } from './import/providers/mineru.provider';
import { FakeDocumentProvider } from './import/providers/fake-document.provider';
import { PdfDocumentService } from './import/pdf-document.service';
import { PdfPageRenderer } from './import/pdf-page-renderer';
import { QuestionStructureService } from './import/question-structure.service';
import { ImportAssetService } from './import/import-asset.service';
import { TencentPageOcrProvider } from './import/providers/tencent-page-ocr.provider';
import { ImportCleanupService } from './import/import-cleanup.service';

@Module({
  imports: [AuthModule, PrismaModule, AiBridgeModule],
  controllers: [
    QuestionsController,
    TeacherQuestionsController,
    QuestionImportController,
    QuestionImportAssetController,
    QuestionImportCandidateAssetController,
  ],
  providers: [
    QuestionsService, AiVariantService, AiTutorLogRepository, ImportBatchService, ImportCandidateService, ImportConfirmationService, ImportAssetService, ImportValidationService, ImportWorkerService, ImportCleanupService,
    TableImportParser, { provide: QUESTION_IMPORT_CONFIG, useFactory: loadImportConfig }, ImportStorageService,
    QuestionTemplateService, ImportCleanupInterceptor, ImportQualityService,
    PdfDocumentService, PdfPageRenderer, QuestionStructureService,
    { provide: TencentPageOcrProvider, useFactory: (quality: ImportQualityService) => new TencentPageOcrProvider(
      process.env.TENCENTCLOUD_SECRET_ID, process.env.TENCENTCLOUD_SECRET_KEY, process.env.TENCENTCLOUD_REGION ?? 'ap-shanghai', {}, quality,
    ), inject: [ImportQualityService] },
    { provide: MineruProvider, useFactory: (storage: ImportStorageService, quality: ImportQualityService) => {
      if (process.env.QUESTION_IMPORT_DOCUMENT_PROVIDER === 'fake' && process.env.ALLOW_FAKE_DOCUMENT_PROVIDER === 'true') {
        return new FakeDocumentProvider();
      }
      return new MineruProvider(process.env.MINERU_API_TOKEN, {
        resolveSource: (input) => storage.resolveProviderSplitPdfPath(input.storageKey, input.pageStart, input.pageEnd),
        persistRaw: (result) => storage.putProviderArtifacts(result),
      }, quality);
    }, inject: [ImportStorageService, ImportQualityService] },
  ],
  exports: [QuestionsService],
})
export class QuestionsModule {}
