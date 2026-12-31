// C379. Never accept the identity, admin flag or snapshot body from the request.
function c379Handler(admin:boolean):nkruntime.RpcFunction {
    return (ctx,_logger,nk,payload)=>{
        if(!ctx.userId)return serverFailure('AUTH_REQUIRED',401,'Cần đăng nhập.');
        const sessionError=requireCurrentLogin(ctx,nk);
        if(sessionError)return sessionError;
        if(admin){const denied=requireServerAdmin(ctx);if(denied)return denied;}
        if(!payload||payload.length>8192)return serverFailure('INVALID_REQUEST',400,'Yêu cầu không hợp lệ.');
        try {
            const input=JSON.parse(payload);
            const verb=String(input.action||'');
            if(verb==='HISTORY'){
                const row=nk.sqlQuery('SELECT c379.history($1::uuid,$2::uuid,$3::boolean)::text AS result',
                    [ctx.userId,input.ticket,admin])[0];
                return supportResult(JSON.parse(row.result));
            }
            const allowed=admin?['OPEN','UNDO','PREVIEW','APPROVE','APPLY','REJECT','CANCEL']:['OPEN','UNDO','CONFIRM','WITHDRAW'];
            if(allowed.indexOf(verb)<0)return serverFailure('FORBIDDEN',403,'Thao tác không được phép.');
            const args:Record<string,string>={};
            for(const key of ['ticket','case_id','owner','scope','order','kind','reason','plan_id','digest','parent']){
                if(typeof input[key]==='string')args[key]=input[key];
            }
            if(!admin)args.owner=ctx.userId;
            else args.system_admin='true'; // Set only after requireServerAdmin. Never read from input.
            if(verb==='OPEN'||verb==='UNDO'){
                const ticket=nk.sqlQuery('SELECT owner_id::text AS uid FROM support_tickets WHERE id=$1::uuid',[args.ticket])[0];
                if(!ticket||(!admin&&ticket.uid!==ctx.userId))
                    return serverFailure('FORBIDDEN',403,'Sai chủ yêu cầu.');
            }
            const row=nk.sqlQuery('SELECT c379.command($1::uuid,$2::uuid,$3,$4::jsonb)::text AS result',
                [ctx.userId,input.request_id,verb,JSON.stringify(args)])[0];
            return supportResult(JSON.parse(row.result));
        } catch(_e){
            return serverFailure('ROLLBACK_UNAVAILABLE',409,'Không thể xử lý. Kiểm tra quyền, phiếu hỗ trợ và mốc khôi phục.');
        }
    };
}
