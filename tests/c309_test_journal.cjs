// Synthetic payment fixtures only. The signing key lives for one test process.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {randomBytes,createHmac}=require('node:crypto');
const assert=require('node:assert/strict');

module.exports=function createTestJournal(){
  const key=randomBytes(32);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'c309-journal-'));
  const file=name=>{
    assert(['order','prepared'].includes(name));
    return path.join(dir,name);
  };
  const sign=(name,text)=>createHmac('sha256',key).update(name+'\n'+text).digest('hex');
  const verify=(name,{text,mac})=>{
    if(sign(name,text)!==mac)throw Error('Journal authentication failed');
    return JSON.parse(text);
  };
  return {
    save(name,value){
      const text=JSON.stringify(value);
      const mac=sign(name,text);
      fs.writeFileSync(file(name),JSON.stringify({text,mac}),{flag:'wx',mode:0o600,flush:true});
    },
    load(name){return verify(name,JSON.parse(fs.readFileSync(file(name),'utf8')));},
    close(){
      for(const name of ['order','prepared'])fs.rmSync(file(name),{force:true});
      fs.rmdirSync(dir);
      key.fill(0);
    }
  };
};
