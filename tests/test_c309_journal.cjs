const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const createJournal=require('./c309_test_journal.cjs');

test('journal rejects missing and duplicate entries',t=>{
  const journal=createJournal();
  t.after(()=>journal.close());
  assert.throws(()=>journal.load('order'),{code:'ENOENT'});
  journal.save('order',{id:9});
  assert.throws(()=>journal.save('order',{id:10}),{code:'EEXIST'});
  assert.deepEqual(journal.load('order'),{id:9});
});

test('journal authenticates payload and purpose before parsing the order',t=>{
  const journal=createJournal();
  t.after(()=>journal.close());
  journal.save('order',{id:9});
  const original=fs.readFileSync;
  let saved;
  const read=t.mock.method(fs,'readFileSync',(...args)=>{
    saved=JSON.parse(original(...args));
    return JSON.stringify({...saved,text:'{"id":10}'});
  });
  assert.throws(()=>journal.load('order'),/authentication failed/);
  read.mock.mockImplementation(()=>JSON.stringify(saved));
  assert.throws(()=>journal.load('prepared'),/authentication failed/);
  const other=createJournal();
  t.after(()=>other.close());
  assert.throws(()=>other.load('order'),/authentication failed/);
});
