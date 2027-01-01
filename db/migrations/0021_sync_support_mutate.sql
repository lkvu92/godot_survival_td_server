-- Sync public.support_mutate with server/nakama/data/modules/support.ts
-- (adds error_code fields SUPPORT_DAILY_LIMIT, SUPPORT_NOT_FOUND, SUPPORT_CONFLICT, SUPPORT_CLOSED)

CREATE OR REPLACE FUNCTION public.support_mutate(actor uuid, is_admin boolean, operation text, r jsonb, new_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
 DECLARE t support_tickets%ROWTYPE; receipt support_receipts%ROWTYPE; result JSONB; next_status TEXT; note BOOLEAN; count_n INT;
 BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('support:'||actor::text,0));
 SELECT * INTO receipt FROM support_receipts WHERE actor_id=actor AND request_id=(r->>'request_id')::uuid;
 IF FOUND THEN
   IF receipt.fingerprint=jsonb_build_object('action',operation,'request',r-'character_name') THEN RETURN receipt.result; END IF;
   RETURN jsonb_build_object('success',false,'code',409,'message','Mã yêu cầu đã dùng cho nội dung khác.');
 END IF;
 IF operation='create' THEN
   SELECT COUNT(*) INTO count_n FROM support_tickets WHERE owner_id=actor AND created_at>NOW()-INTERVAL '24 hours';
   IF count_n>=5 OR (SELECT COUNT(*) FROM support_tickets WHERE owner_id=actor AND status NOT IN ('closed','resolved'))>=5 THEN RETURN jsonb_build_object('success',false,'code',429,'error_code','SUPPORT_DAILY_LIMIT','message','Đã đạt giới hạn 5 yêu cầu trong ngày hoặc đang mở.'); END IF;
   INSERT INTO support_tickets(id,owner_id,server_id,generation,character_name,category,title,metadata,public_seq,player_read_seq)
    VALUES(new_id,actor,COALESCE(r->>'server_id',''),COALESCE((r->>'generation')::int,0),COALESCE(r->>'character_name',''),r->>'category',r->>'title',COALESCE(r->'metadata','{}'),1,1) RETURNING * INTO t;
   INSERT INTO support_messages(ticket_id,author_id,author_kind,body) VALUES(t.id,actor,'player',r->>'body');
 ELSE
   SELECT * INTO t FROM support_tickets WHERE id=(r->>'ticket_id')::uuid FOR UPDATE;
   IF NOT FOUND OR (NOT is_admin AND t.owner_id<>actor) THEN RETURN jsonb_build_object('success',false,'code',404,'error_code','SUPPORT_NOT_FOUND','message','Không tìm thấy yêu cầu.'); END IF;
   IF t.version<>(r->>'expected_version')::int THEN RETURN jsonb_build_object('success',false,'code',409,'error_code','SUPPORT_CONFLICT','message','Yêu cầu đã thay đổi. Hãy tải lại trước khi thao tác.'); END IF;
   next_status:=t.status;
   IF operation='reply' THEN
     note:=is_admin AND COALESCE((r->>'internal')::boolean,false);
     IF t.status='closed' AND NOT note THEN RETURN jsonb_build_object('success',false,'code',409,'error_code','SUPPORT_CLOSED','message','Yêu cầu đã đóng. Hãy mở lại trước khi trả lời.'); END IF;
     SELECT COUNT(*) INTO count_n FROM support_messages WHERE author_id=actor AND created_at>NOW()-INTERVAL '1 hour';
     IF count_n>=30 THEN RETURN jsonb_build_object('success',false,'code',429,'message','Bạn gửi quá nhanh. Hãy thử lại sau.'); END IF;
     SELECT COUNT(*) INTO count_n FROM support_messages WHERE ticket_id=t.id;
     IF count_n>=500 THEN RETURN jsonb_build_object('success',false,'code',429,'message','Hội thoại đạt giới hạn 500 tin. Hãy tạo yêu cầu mới.'); END IF;
     INSERT INTO support_messages(ticket_id,author_id,author_kind,internal,body) VALUES(t.id,actor,CASE WHEN is_admin THEN 'admin' ELSE 'player' END,note,r->>'body');
     IF NOT note THEN
       IF (NOT is_admin AND t.status IN ('waiting_player','resolved')) OR (is_admin AND t.status='new') THEN next_status:='in_progress'; END IF;
       t.public_seq:=t.public_seq+1;
       IF NOT is_admin AND t.player_read_seq=t.public_seq-1 THEN t.player_read_seq:=t.public_seq; END IF;
     END IF;
   ELSIF operation='close' THEN
     IF t.status<>'resolved' THEN RETURN jsonb_build_object('success',false,'code',409,'message','Chỉ xác nhận đóng khi đã giải quyết.'); END IF;
     next_status:='closed';
   ELSIF operation='reopen' THEN
     IF t.status<>'closed' OR t.closed_at<NOW()-INTERVAL '7 days' THEN RETURN jsonb_build_object('success',false,'code',409,'message','Không thể mở lại. Hãy tạo yêu cầu mới.'); END IF;
     next_status:='in_progress';
   ELSIF operation='update' AND is_admin THEN
     next_status:=COALESCE(r->>'status',t.status);
     IF next_status<>t.status AND NOT (
       (t.status='new' AND next_status='in_progress') OR
       (t.status='in_progress' AND next_status IN ('waiting_player','resolved','closed')) OR
       (t.status='waiting_player' AND next_status IN ('in_progress','resolved','closed')) OR
       (t.status='resolved' AND next_status IN ('in_progress','closed')) OR
       (t.status='closed' AND next_status='in_progress' AND t.closed_at>=NOW()-INTERVAL '7 days')
     ) THEN RETURN jsonb_build_object('success',false,'code',409,'message','Chuyển trạng thái không hợp lệ.'); END IF;
     t.priority:=COALESCE(r->>'priority',t.priority);t.assignee:=COALESCE(r->>'assignee',t.assignee);
     IF next_status<>t.status THEN t.public_seq:=t.public_seq+1; END IF;
   ELSE RETURN jsonb_build_object('success',false,'code',400,'message','Thao tác không hợp lệ.');
   END IF;
   UPDATE support_tickets SET status=next_status,priority=t.priority,assignee=t.assignee,version=version+1,
     public_seq=t.public_seq,player_read_seq=t.player_read_seq,updated_at=NOW(),
     closed_at=CASE WHEN next_status='closed' THEN COALESCE(closed_at,NOW()) ELSE NULL END WHERE id=t.id RETURNING * INTO t;
 END IF;
 INSERT INTO support_ticket_events(ticket_id,actor_id,action,detail) VALUES(t.id,actor,operation,
   jsonb_build_object('version',t.version,'status',t.status,'priority',t.priority,'assignee',t.assignee,'internal',COALESCE(note,false)));
 result:=jsonb_build_object('success',true,'data',jsonb_build_object('ticket',to_jsonb(t)||jsonb_build_object('unread',t.public_seq>t.player_read_seq)));
 INSERT INTO support_receipts(actor_id,request_id,fingerprint,result) VALUES(actor,(r->>'request_id')::uuid,jsonb_build_object('action',operation,'request',r-'character_name'),result);
 RETURN result;
 END $function$
;
