import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
process.env.TS_NODE_PROJECT = resolve('apps/api/tsconfig.json');
const require = createRequire(import.meta.url);
require('ts-node/register');
const {stageMetrics, stageQuestions} = require('../apps/api/src/study/stage-metrics.ts');
const a = {id:'a',type:'单选题'}, b = {...a,id:'b'}, c = {id:'c',type:'综合题'};
const correct = questionId => ({questionId,correct:true});
test('partial score counts missing objective questions and separates self assessment',()=>{
  const m = stageMetrics([a,b,c],[correct('a'),correct('c')]);
  assert.equal(m.score,50);
  assert.equal(m.answeredAccuracyRate,1);
  assert.equal(m.selfAssessedCount,1);
  assert.equal(m.unansweredCount,1);
  assert.equal(m.qualification,'partial');
});
test('no objective evidence means no new assessment and no historical score',()=>{
  assert.deepEqual(stageQuestions([c],1),[]);
  assert.deepEqual(stageQuestions([c,b],1),[b]);
  assert.equal(stageMetrics([c],[correct('c')]).score,null);
});
test('complete mixed submission cannot increase score through self grading',()=>{
  const m=stageMetrics([a,c],[{questionId:'a',correct:false},correct('c')]);
  assert.equal(m.score,0);
  assert.equal(m.qualification,'complete');
});

const { stageHistoryMetrics, eligibleStageSession } = require('../apps/api/src/study/stage-metrics.ts');
test('legacy sessions cannot establish assessment eligibility',()=>{
  assert.equal(eligibleStageSession('session-old'),false);
  assert.equal(eligibleStageSession('session-stage-direct-old'),false);
  assert.equal(eligibleStageSession('stage-v2-123'),true);
});
test('history distinguishes unanswered from missing, duplicate or foreign evidence',()=>{
  const row = {questionIds:['a','b'],questionSnapshot:[a,b],answers:{a:{selectedAnswer:'A'},b:{selectedAnswer:'B'}}};
  const r = {...correct('a'),selectedAnswer:'A'};
  for(const records of [[r],[r,r],[r,{...r,questionId:'c'}],[r,{...r,questionId:'b'}]]) {
    assert.equal(stageHistoryMetrics({...row,practiceRecords:records}).score,null);
  }
  assert.equal(stageHistoryMetrics({...row,answers:{a:row.answers.a},practiceRecords:[r]}).score,50);
});

test('a complete submission reserves the study day inside its transaction, before post-processing',async()=>{
  const {reserveStageDay} = require('../apps/api/src/study/stage-commit.ts');
  const events=[];
  const tx = {userEvent:{createMany:async ({data,skipDuplicates})=>{
    assert.equal(skipDuplicates,true);
    if(events.some(e=>e.eventKey===data[0].eventKey))return {count:0};
    events.push(data[0]);return {count:1};
  }}};
  const session={id:'stage-v2-a',userId:'u',lastActiveAt:'2026-12-18T02:00:00Z',questionSnapshot:[a,b]};
  await reserveStageDay(tx,session,[correct('a')]);
  await reserveStageDay(tx,{...session,id:'old'},[correct('a'),correct('b')]);
  assert.equal(events.length,0);
  for(const id of ['stage-v2-a','stage-v2-b']) await reserveStageDay(tx,{...session,id},[correct('a'),correct('b')]);
  assert.equal(events.length,1);
  assert.equal(events[0].payload.sessionId,session.id);
  await reserveStageDay(tx,{...session,id:'stage-v2-c',lastActiveAt:'2026-12-19T02:00:00Z'},[correct('a'),correct('b')]);
  assert.equal(events.length,2);
});
