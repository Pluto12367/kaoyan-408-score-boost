import { BadRequestException, Inject, Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import {
  buildAiVariantSystemPrompt,
  buildAiVariantUserPrompt,
  parseAiVariantJson,
  type AiVariantDraft,
} from '@kaoyan408/shared';
import type { AiBridgeService } from '../ai-bridge/ai-bridge.service';
import { AiTutorLogRepository } from '../study/ai-tutor-log.repository';
import { QuestionsService } from './questions.service';

// AI 变式题：同知识点变式题生成 -> 教师核对 -> 确认入库（进入审核队列）。
// 未配置 AI_API_KEY 时明确报错，绝不静默回退到假数据。
@Injectable()
export class AiVariantService {
  private readonly logger = new Logger(AiVariantService.name);

  constructor(
    private readonly questionsService: QuestionsService,
    private readonly logRepository: AiTutorLogRepository,
    // M6-b1：统一 AI 传输走 AI_BRIDGE（local 委托 DeepSeek，python 走 Python 服务）。
    @Optional() @Inject('AI_BRIDGE') private readonly bridge?: AiBridgeService | null,
  ) {}

  get configured(): boolean {
    return Boolean(this.bridge);
  }

  async generate(userId: string, questionId: string, count: number): Promise<{ source: string; items: AiVariantDraft[] }> {
    const question = await this.questionsService.findQuestionById(questionId);
    if (!question) throw new BadRequestException(`Question ${questionId} was not found`);
    if (!this.bridge) {
      throw new ServiceUnavailableException('AI_API_KEY 未配置，无法生成 AI 变式题（不会静默回退）。');
    }
    const prompt = `${buildAiVariantSystemPrompt()}\n\n${buildAiVariantUserPrompt(question, count)}`;
    try {
      const result = await this.bridge.chatCompletions({
        messages: [
          { role: 'system', content: buildAiVariantSystemPrompt() },
          { role: 'user', content: buildAiVariantUserPrompt(question, count) },
        ],
        jsonMode: true,
      });
      if (!result) {
        throw new ServiceUnavailableException('AI 返回空结果，请重试。');
      }
      const { content, model } = result;
      await this.logRepository.create({ userId, questionId, prompt, response: content });
      const items = parseAiVariantJson(content);
      if (items.length === 0) {
        throw new ServiceUnavailableException('AI 返回的变式题格式无效，请重试。');
      }
      return { source: model, items };
    } catch (error) {
      await this.logRepository
        .create({
          userId,
          questionId,
          prompt,
          response: `ERROR: ${error instanceof Error ? error.message : String(error)}`,
        })
        .catch(() => undefined);
      throw error;
    }
  }

  async confirm(userId: string, sourceQuestionId: string, draft: AiVariantDraft) {
    const source = await this.questionsService.findQuestionById(sourceQuestionId);
    if (!source) throw new BadRequestException(`Question ${sourceQuestionId} was not found`);
    const question = await this.questionsService.createQuestion({
      stem: draft.stem,
      options: draft.options,
      answer: draft.answer,
      analysis: draft.analysis,
      knowledgePointIds: source.knowledgePointIds,
      difficulty: draft.difficulty,
      type: '选择题',
      source: 'AI 变式题',
      year: new Date().getFullYear(),
      expectedTimeSec: source.expectedTimeSec ?? 100,
    });
    await this.logRepository
      .create({ userId, questionId: sourceQuestionId, prompt: 'confirm-ai-variant', response: JSON.stringify(draft) })
      .catch(() => undefined);
    return question;
  }
}
