import test from 'node:test';
import assert from 'node:assert/strict';
import { clearTrainingSearch, trainingLibraryFilters, trainingLibraryParams } from '../src/pages/training/trainingLibraryModel.js';
import { trainingManageFilters, trainingManageParams } from '../src/pages/training/trainingManageModel.js';

test('clearing applied Training search preserves pending Library and Management choices without applying them',()=>{
 for(const [read,write,extra,pending] of [[trainingLibraryFilters,trainingLibraryParams,'topic','Pending topic'],[trainingManageFilters,trainingManageParams,'status','draft']]){
  const previous=new URLSearchParams('q=Applied&type=video&page=2&view=preserved');
  const applied=read(previous);const draft={...applied,type:'pdf',[extra]:pending};
  const clear=clearTrainingSearch(applied,draft);
  assert.equal(clear.applied.q,'');assert.equal(clear.applied.type,'video');assert.equal(clear.applied[extra],'');
  assert.deepEqual(clear.draft,{...draft,q:''});assert.equal(draft.q,'Applied');assert.equal(applied.q,'Applied');
  const clearedUrl=write(previous,clear.applied);
  assert.equal(clearedUrl.get('q'),null);assert.equal(clearedUrl.get('page'),null);assert.equal(clearedUrl.get('view'),'preserved');
  assert.deepEqual(read(previous),applied);assert.deepEqual(read(clearedUrl),clear.applied);
  const submitted=read(write(clearedUrl,clear.draft));assert.equal(submitted.type,'pdf');assert.equal(submitted[extra],pending);assert.equal(submitted.q,'');
 }
});
