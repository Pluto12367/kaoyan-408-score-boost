import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
process.env.TS_NODE_PROJECT = fileURLToPath(new URL('../apps/api/tsconfig.json', import.meta.url));
require('ts-node/register');
const { StudyService } = require('../apps/api/src/study/study.service.ts');

function harness() {
  const service = Object.create(StudyService.prototype);
  const calls = [];
  service.student = { id: 'u-1' };
  const questions = [{id:'q-1',type:'单选题',knowledgePointIds:['kp-1']}];
  const session = {lastActiveAt:'2026-12-18T01:00:00Z',id:'session-1',userId:'u-1',type:'stage_assessment',questionIds:['q-1'],
    questionSnapshot:questions,answers:{},markedQuestions:[],revision:0,totalActiveMs:0,lastResumeAt:Date.now()};
  Object.assign(service, {
    getStageAssessment: () => ({questions}),
    startPracticeSession: async () => session,
    getOwnSessionForActor: async () => session,
    filterReleasedSnapshot: async () => questions,
    stageReplays: new Map(), practiceSessions: new Map(), submittingSessionIds: new Set(), records: [],
    buildPracticeRecord: input => ({...input,correct:true,mistakeReason:null}),
    learningSessionRepository: {commitSubmission:async () => {calls.push('practice');return true;}},
    refreshNodeMasteryCache: async () => {}, applyPracticeProgressToTasks: async () => {},
    trackUserEvent: async () => {},
    createStageAssessmentResult: async () => { calls.push('result'); return { id:'stage-result-1',score:100,adjustment:{applied:true} }; },
  });
  service.learningLoopTrigger = { maybeGenerateLearningLoopPlan: async (userId, input) => { calls.push({ userId, ...input }); return {status:'generated'}; } };
  service.logger = { warn() {}, error() {} };
  return { service, calls };
}
const input = { userId: 'u-1', answers: [{ questionId: 'q-1', selectedAnswer: 'A', timeSpentSec: 20 }] };

test('direct stage assessment triggers the next recommendation only after its result exists', async () => {
  const { service, calls } = harness();
  const resultDate = require('../apps/api/src/study/study-date.ts').todayKey();
  const result = await service.submitStageAssessment(input);
  assert.deepEqual(result, { id: 'stage-result-1', score: 100, adjustment: {applied:true}, synchronizationWarnings: [] });
  assert.deepEqual(calls, ['practice', 'result', { userId: 'u-1', triggerType: 'stage_assessment', sourceId: 'session-1', scheduledDate: resultDate }]);
});

test('failed stage result never triggers a recommendation', async () => {
  const { service, calls } = harness();
  service.createStageAssessmentResult = async () => { throw new Error('result failed'); };
  await assert.rejects(service.submitStageAssessment(input), /结果同步失败/);
  assert.deepEqual(calls, ['practice']);
});

test('failed recommendation does not erase a successful direct assessment result', async () => {
  const { service } = harness();
  service.learningLoopTrigger.maybeGenerateLearningLoopPlan = async () => { throw new Error('recommendation failed'); };
  assert.equal((await service.submitStageAssessment(input)).score, 100);
});

test('partial assessment cannot complete ordinary tasks or trigger tomorrow',async()=>{
  const {service,calls}=harness();
  service.applyPracticeProgressToTasks=async()=>calls.push('ordinary task');
  service.createStageAssessmentResult=async()=>({id:'partial',adjustment:{applied:false}});
  await service.submitStageAssessment(input);
  assert.deepEqual(calls,['practice']);
});
test('plan failure is visible after a successful adjustment',async()=>{
  const {service}=harness();
  service.learningLoopTrigger.maybeGenerateLearningLoopPlan=async()=>({status:'failed',error:'down'});
  const result=await service.submitStageAssessment(input);
  assert.ok(result.synchronizationWarnings.includes('stage_plan'));
});
test('direct replay uses original result even after selection changes, rejects a different body',async()=>{
  const {service,calls}=harness();
  const body={...input,idempotencyKey:'k'};
  const first=await service.submitStageAssessment(body);
  service.getStageAssessment=()=>({questions:[]});
  assert.deepEqual(await service.submitStageAssessment(body),first);
  await assert.rejects(service.submitStageAssessment({...body,answers:[{...input.answers[0],selectedAnswer:'B'}]}),e=>e.status===409);
  assert.equal(calls.filter(x=>x==='practice').length,1);
});
