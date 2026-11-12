# C276 — Nakama trong controlled DB failback

Plan diễn tập và kết quả nghiệm thu: [local rehearsal C276](../../infra/13_C276_LOCAL_REHEARSAL_ACCEPTANCE.md).

Contract: [C276](contracts/C276_CONTROLLED_DB_FAILBACK.md). Workflow và adapter: [data_center](../../data_center/CONTROLLED_FAILBACK.md).

`node_operator.py hold --state-dir <node-state>` tạo `global-maintenance` và readiness maintenance marker. Hold chặn start/migrate/resume/workers-start. Hold không tự dừng process hoặc socket: gọi `stop` trên mọi node và dừng toàn bộ writer ngoài Compose. Dùng đúng state-dir/project/env của từng node; gọi bằng state-dir khác sẽ không nhìn thấy hold.

Sau khi DB mới đã được xác minh và được cấp ownership duy nhất, `start --maintenance-confirmed` được phép dưới hold để khởi động app còn drained. Đây là xác nhận có chủ đích của operator; global Gateway maintenance và network fencing phải vẫn có hiệu lực. Identity có thể có hoạt động riêng khi start nên không được cấp DB writer mới trước bước ownership.

Sau kiểm tra app, `release-hold --maintenance-confirmed` chỉ gỡ global hold, **không gỡ readiness marker**. Gọi resume, rồi workers-start, xác minh hai node, cuối cùng mới gỡ Gateway maintenance. Không gọi migration hoặc seed tự động khi failback DB đã có schema.

Không retarget DB theo health của SV3. Boot advisory lock trong PostgreSQL không chống split-brain giữa hai DB; quyền primary phải được xác minh bởi fencing ngoài DB. Nếu SV3 đã nhận commit mới thì không trỏ về DR stale khi gặp lỗi.
