// Models the SQL commit boundary for handler tests. PostgreSQL fault tests
// separately verify rollback when record_admin_audit fails after storage writes.
module.exports=function adminStorageMock(runtime){
 const receipts=new Map();
 return (sql,args)=>{
  if(!sql.includes('log_economy.admin_storage_result(')&&!sql.includes('log_economy.commit_admin_storage('))return undefined;
  const key=args[4]+':'+args[6],hash=JSON.stringify(args.slice(0,8)),prior=receipts.get(key);
  if(prior){if(prior.hash!==hash)throw Error('ADMIN_REQUEST_CONFLICT');return [{result:prior.result}];}
  if(sql.includes('admin_storage_result('))return [{result:null}];
  const result=JSON.parse(args[9]);
  runtime.storageWrite(JSON.parse(args[8]));
  receipts.set(key,{hash,result});
  return [{result}];
 };
};
