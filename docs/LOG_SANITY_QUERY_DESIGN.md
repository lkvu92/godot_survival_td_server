# Thiết kế hệ thống Log, Sanity Check và Truy vấn - Survival TD

Phiên bản 1.1 - Cập nhật 2026-11-13 - Quy mô mục tiêu 500-2000 CCU. Mọi con số dung lượng, tải là ước tính theo giả định, cần đo lại sau 2-4 tuần chạy thật.

## 1. Mục tiêu và nguyên tắc

- Truy vết được mọi biến động tài sản của người chơi (vàng, gem, vật phẩm).
- Phát hiện gian lận ở mỗi trận/wave mà không gây lag cho client lẫn API.
- Chi phí hạ tầng thấp: không thêm VPS database mới, log lâu dài nằm ở S3.
- Quy tắc chọn nơi ghi: nếu mất một dòng log mà không giải thích được tiền hoặc tài sản của người chơi thì dòng đó phải ghi nguyên tử trong Postgres. Còn lại đi qua luồng bất đồng bộ.
- Server là nguồn sự thật. Client chỉ báo cáo số liệu tổng hợp, server tự kiểm tra bằng số liệu phía server.

## 2. Kiến trúc tổng thể

```
Client (Godot) -- RPC --> Gateway --> Nakama (n nodes)

Nakama:
  (A) Tầng A: operation, ledger, match_session, payment, consent, audit bằng chứng --> Postgres
  (B) Tầng B: match log, audit không cần bằng chứng, support projection --> Redis Stream
                                          \--> Lua: cập nhật cache 30 mục/user
  (C) Tầng C: log vận hành --> console (rotation 10 MB x 3)

Redis Stream --> Worker (batch) --> Parquet ZSTD --> S3
Postgres resource_ledger (chọn lô exported_at IS NULL, có manifest) --> Worker --> Parquet --> S3
S3 --> Job gộp file đêm --> DuckDB (tra cứu CS, điều tra, thống kê sanity)
```

## 3. Phân tầng log

| Tầng | Nội dung | Nơi ghi | Đảm bảo |
| --- | --- | --- | --- |
| A | Operation/ledger tài nguyên, match_session, payment/ads, consent, audit bằng chứng | Postgres, transaction nguyên tử theo nghiệp vụ | ACID; độ bền phụ thuộc cấu hình DB/backup và phục hồi đã nghiệm thu |
| B | Match log (kèm verdict), support events, sự kiện hành vi cần thiết, audit quản trị không cần bằng chứng (audit cần bằng chứng thuộc tầng A, xem mục 4.3) | Redis Stream, Worker, Parquet S3 | Best-effort ở đầu vào; sau khi vào stream thì at-least-once, dedup bằng event\_id |
| C | Log Nakama, debug API web, log chiến đấu Tháp trên client | Console có rotation, file client | Được phép mất |

## 4. Danh mục cần log và cách log

### 4.1 Ledger tài nguyên (tầng A, bảng mới resource\_ledger)

Ghi mỗi khi có thay đổi vàng, gem, vật phẩm: mua hero, thưởng trận, mail, quà, hoàn tiền, admin chỉnh tay.

| Cột | Ý nghĩa |
| --- | --- |
| ledger\_id | bigserial, định danh dòng/thứ tự chọn batch; không dùng làm watermark commit |
| operation\_id | mã thao tác (ví dụ match\_id + loại thưởng), một thao tác có thể có nhiều dòng ledger; khóa unique là (operation\_id, entry\_no, op\_date), xem mục 4.1b |
| user\_id, ts | Người chơi, thời điểm |
| source | match, shop, mail, admin, iap... |
| asset\_type, asset\_id | Loại tài nguyên, mã vật phẩm |
| delta, balance\_after | Thay đổi và số dư sau |
| ref\_id | match\_id, order\_id... |
| rule\_version | Phiên bản rule lúc ghi |

Quy tắc:

- Chỉ nguyên tử khi dòng ledger và thay đổi số dư nằm trong cùng một transaction Postgres. Điều kiện này phải được kiểm tra theo từng đường ghi hiện có (xem mục 4.1a).
- Mỗi thao tác một dòng cho mỗi loại tài nguyên, không ghi theo tick hay theo từng hit.
- Partition theo tuần, giữ nóng 30-60 ngày, xuất Parquet rồi drop partition cũ. Ước tính khoảng 300 byte/dòng gồm index, 10 triệu dòng/tháng khoảng 3 GB.

### 4.1a Mô hình operation và điều kiện nguyên tử

- Một thao tác (mua hero, thưởng trận, mail) có thể đổi nhiều tài nguyên, nên operation\_id không thể unique trên bảng ledger. Dùng bảng resource\_operation (operation\_id là khóa chính, user\_id, source, ref\_id, ts) và bảng resource\_ledger có nhiều dòng cho mỗi operation, khóa unique (operation\_id, entry\_no, op\_date). Cơ chế idempotency đầy đủ nằm ở mục 4.1b.
- Nguyên tử chỉ đúng khi dòng ledger và thay đổi số dư nằm trong cùng một transaction Postgres. Một lệnh INSERT riêng chạy sau khi cập nhật Nakama Storage không cùng transaction: nếu bước giữa lỗi thì số dư đổi mà không có dòng ledger, hoặc ngược lại.
- Việc bắt buộc trước khi code: rà từng RPC đổi tài nguyên (resource\_rpc.ts và các module liên quan) để biết số dư đang nằm ở đâu và được ghi bằng API nào. Sau đó chọn một trong ba hướng: (1) số dư ở wallet của Nakama, ghi bằng walletUpdate hoặc multiUpdate (cập nhật nguyên tử trong Nakama, wallet\_ledger có sẵn, đính kèm operation\_id vào metadata); (2) số dư đang ở Storage object thì chuyển phần số dư sang bảng SQL riêng và cập nhật cùng ledger trong một transaction; (3) giữ Storage và ghi ledger kiểu outbox kèm đối soát định kỳ (số dư Storage so với tổng ledger). Hướng 3 không đạt bảo đảm tầng A: giữa bước cập nhật Storage và bước ghi outbox vẫn có khoảng lỗi làm mất ledger, và đối soát không khôi phục được đầy đủ nguồn lẫn thứ tự giao dịch. Chỉ dùng làm bước chuyển tiếp, không coi là tầng A.
- Cần xác nhận với phiên bản Nakama đang dùng: runtime nào cho phép mở transaction chung với truy vấn SQL tùy chỉnh, và API ghi nào là nguyên tử.

### 4.1b Idempotency của thao tác và partition

- Mọi thao tác cấp hoặc trừ tài sản chạy trong một transaction gồm bốn bước: (a) claim resource\_operation bằng INSERT ... ON CONFLICT DO NOTHING, lưu kèm request\_hash; (b) cập nhật tài sản; (c) chèn toàn bộ entries; (d) đặt operation completed và lưu kết quả.
- Retry cùng operation\_id và cùng request\_hash thì trả kết quả đã lưu, không cấp lại. Cùng operation\_id nhưng khác request\_hash thì từ chối (OPERATION\_CONFLICT) và ghi cảnh báo.
- resource\_operation không partition, giữ vai trò chống replay toàn cục, và được giữ lâu hơn nhiều so với partition nóng của ledger (thời hạn bao phủ mọi đường replay; trước khi xóa phải chặn vĩnh viễn tái chấp nhận ref/operation hoặc giữ tombstone, không mặc định 12 tháng là đủ). Không xóa operation khi drop partition ledger, nếu không một retry muộn sẽ cấp thưởng lại.
- Ràng buộc unique trên bảng partition phải chứa cột khóa partition (xem [tài liệu partitioning của PostgreSQL](https://www.postgresql.org/docs/17/ddl-partitioning.html)). Vì vậy resource\_ledger partition theo op\_date, là ngày của operation cố định lúc claim (không phải thời điểm ghi dòng), và khóa unique là (operation\_id, entry\_no, op\_date). Khóa này chỉ là lớp bảo vệ phụ; quyền chống trùng toàn cục nằm ở resource\_operation.

### 4.2 Match log (tầng B)

Một dòng cho mỗi trận kết thúc bình thường, kể cả trận bị từ chối. Trận dở dang không ghi (chỉ tăng bộ đếm Redis).

Các field: event\_id, match\_id, user\_id, ts\_end, mode, duration\_s, result, chỉ số kết quả, verdict (accepted, rejected, flagged), reason\_codes (mảng), reason\_detail (JSON nhỏ, chỉ khi không accepted), rule\_version, wave\_summary (chi tiết ở mục 5.6).

### 4.3 Audit quản trị (bằng chứng tầng A, projection tầng B)

Thay đổi server, reset, sửa linh căn/pháp bảo, enemy catalog, xuất dữ liệu người chơi, retry thanh toán.

- Postgres giữ một dòng nhỏ: actor, action, target, ts, payload\_hash, s3\_key. Giữ vĩnh viễn.
- before\_data, after\_data, bundle import đẩy lên S3 (JSON nén), tham chiếu bằng s3\_key. Ưu tiên lưu diff thay vì toàn bộ.

Audit cần bằng chứng không đi qua Redis best-effort, vì mất event sẽ để lại s3\_key không có object. Ghi payload vào bảng audit\_payload\_outbox (status pending) trong cùng transaction với thay đổi cần audit. Worker đẩy payload lên S3, kiểm tra checksum, rồi cập nhật status uploaded kèm s3\_key. Metadata chỉ trỏ tới s3\_key sau khi object đã được xác minh.

### 4.4 Thanh toán, quảng cáo, consent (tầng A)

Giữ nguyên trong Postgres làm nguồn sự thật, thêm retention: snapshot và lần thử đồng bộ đã hoàn tất quá N tháng thì xuất Parquet rồi xóa. Giao dịch thanh toán và consent là bằng chứng, giữ lâu hoặc không xóa.

### 4.5 Support events (tầng B)

Ticket/support events gốc vẫn lưu Postgres; Redis chỉ mang bản sao tra cứu. Ticket đã đóng quá N tháng chỉ xóa sau export trực tiếp từ Postgres bằng manifest, xác minh danh tính sự kiện/checksum như mục 6.4. Không dùng bản sao Redis best-effort làm căn cứ xóa. Ticket đang mở giữ nguyên; chốt N và hold trước cleanup.

### 4.6 Log vận hành và debug (tầng C)

- Log Nakama: giữ rotation 10 MB x 3 file. Quy ước: mọi lỗi RPC phải có log, thao tác thành công thông thường không cần log vì đã có ledger.
- Debug API web: chỉ bật khi cần, giữ cơ chế redaction.
- Log chiến đấu Tháp: mặc định tắt. Khi bật thì thêm quota tổng dung lượng và số file, dọn file cũ, ngừng thu thập chi tiết khi hết ngân sách (hiện chỉ cắt dòng ghi, các xử lý vẫn chạy). Không dùng làm bằng chứng vì nằm trên client.

### 4.7 Bộ đếm Redis (không lưu chi tiết)

| Bộ đếm | Dùng để |
| --- | --- |
| aborted:{user}:{date} | Phát hiện thoát giữa trận liên tục để né kiểm tra; server tăng khi quét phiên hết hạn (match\_session ở trạng thái started quá expires\_at), không dựa vào client tự báo |
| rejected:{user}:{date} | Chặn dò ngưỡng, chuyển sang flagged khi vượt mức |
| matches:{user}:{hour} | Rate limit số trận/giờ |

## 5. Sanity check theo wave, tối ưu để không lag

### 5.1 Nguyên tắc

- Không kiểm tra từng lần gây sát thương. Client chỉ cộng dồn bộ đếm số nguyên, server kiểm tra một lần theo wave hoặc theo trận bằng so sánh với giới hạn tính sẵn. Chi phí kiểm tra là vài chục phép tính, không đáng kể.
- Server cố định bản chụp trạng thái đầu trận (cấp, skill đã mở, trang bị) và chỉ chấp nhận tiến triển trong trận (lên cấp, chọn skill hoặc buff) khi server xác nhận hợp lệ theo mục 5.4a. Người chơi không thể đổi cấp, skill hay trang bị ngoài các đường đó.
- Kiểm tra theo giới hạn trên (envelope), không mô phỏng lại trận. Đây là kiểm tra lỏng nhưng rẻ, đủ chặn gian lận lộ liễu.
- Gian lận tinh vi (nằm trong envelope) bắt bằng thống kê offline trên Parquet bằng DuckDB (mục 5.5).

### 5.2 Bắt đầu trận: server cấp phiên

RPC start\_match: server tạo match\_id, ghi vào bảng Postgres match\_session (nguồn bền vững, Redis chỉ là cache đọc nhanh) một bản chụp gồm: cấp nhân vật, cấp và cooldown từng skill đã mở, tổng chỉ số từ trang bị, phiên bản enemy catalog, bảng wave của mode, mốc thời gian server. Kèm một khóa phiên ngẫu nhiên để ký báo cáo.

### 5.2a Vòng đời phiên trận và settlement

- Bảng match\_session: match\_id, user\_id, status (started, settling, settled, expired), snapshot, rule\_version, started\_at, expires\_at. Snapshot dùng để cấp thưởng là dữ liệu tầng A, không được coi là dữ liệu được phép mất như match log.
- Redis mất phiên thì đọc lại từ Postgres. Không có phiên ở cả hai nơi thì từ chối an toàn, không cấp thưởng.
- Settlement chỉ do một request thực hiện: UPDATE match\_session SET status = 'settling' WHERE match\_id = ? AND user\_id = ? AND status = 'started'. Request nào cập nhật được một dòng thì chạy tiếp kiểm tra, cấp thưởng với operation\_id = match\_id + loại thưởng, ghi ledger rồi đặt settled, tất cả theo quy tắc mục 4.1b. Hai request kết thúc đồng thời: một request thắng, request kia nhận kết quả đã lưu hoặc trạng thái đang xử lý.
- Claim settling, verdict, operation/ledger và kết quả settled phải commit trong cùng một transaction ngắn; không gọi Redis/S3 bên trong. Crash trước commit phải rollback về started, không để settling mắc kẹt. Rejected cũng settled với verdict không thưởng. Lưu report_hash; retry khác báo cáo bị từ chối, retry giống trả kết quả cũ. Kiểm tra ownership/scope/expires_at bằng thời gian DB ngay lúc claim; expiry tranh chấp cùng row lock/điều kiện.
- Job quét đặt expired cho phiên còn started quá expires\_at và tăng bộ đếm aborted phía server.
- Trần thưởng và rule dùng snapshot và rule\_version của trận, không dùng chỉ số hiện tại của user lúc settlement.

### 5.3 Trong trận: client chỉ cộng dồn

- Dùng mảng số nguyên cố định (PackedInt64Array hoặc biến int), cập nhật bằng phép cộng khi có sự kiện. Không tạo Dictionary, không serialize JSON, không ghi file trong luồng gameplay.
- Mỗi wave giữ bộ đếm: kills, enemies\_spawned, dmg\_total, dmg\_max\_hit, casts theo skill\_id, gold\_gain, hp\_lost, leaks, t\_start, t\_end (đo bằng thời gian game).
- Cuối wave: đóng gói thành một bản ghi nhỏ (khoảng 100-200 byte), tính hash nối với hash wave trước (hash chain), chưa gửi.
- Trận dài: gửi checkpoint mỗi N wave (ví dụ 10) để giới hạn bộ nhớ và cho phép server từ chối sớm. Mặc định gửi một lần khi kết thúc.
- Lưu ý trung thực: client là môi trường không tin cậy. Hash chain và chữ ký chỉ làm tăng độ khó, không ngăn được kẻ gian tự tính hash. Phần chặn thật sự là kiểm tra envelope phía server.

### 5.4 Cuối trận: server kiểm tra (một lần, O(số wave x số skill))

| Nhóm | Kiểm tra | reason\_code |
| --- | --- | --- |
| Thời gian | Tổng thời gian wave không thấp hơn mức tối thiểu khả thi; khớp với thời gian server giữa start\_match và lúc nhận báo cáo (sai số cho phép) | TIME\_TOO\_SHORT, TIME\_MISMATCH |
| Sinh/giết quái | kills không vượt số quái wave đó theo bảng wave | KILLS\_EXCEED\_SPAWN |
| Sát thương | dmg\_max\_hit không vượt mức tối đa tính từ chỉ số bản chụp (kể cả crit); dmg\_total không vượt DPS\_tối\_đa x thời gian x hệ số dung sai | DMG\_MAX\_HIT, DMG\_TOTAL |
| Sát thương quá thấp | dmg\_total không thể thấp hơn tổng HP quái đã giết (kiểm tra hai chiều) | DMG\_TOO\_LOW |
| Skill | casts của skill không vượt thời gian / cooldown + 1; skill phải đã mở trong bản chụp hoặc được mở bởi một lựa chọn trong trận mà server đã xác nhận | SKILL\_CD\_VIOLATION, SKILL\_LOCKED |
| Tài nguyên | gold\_gain của wave không vượt tổng bounty quái đã giết x hệ số thưởng tối đa; thưởng cuối trận không vượt trần theo cấp và mode (tính theo bản chụp và rule\_version của trận, không dùng chỉ số hiện tại lúc settlement) | GOLD\_SPIKE, REWARD\_CAP |
| Toàn vẹn | Hash chain đúng, wave liên tục, cấp đầu trận khớp bản chụp, tiến triển trong trận hợp lệ | HASH\_CHAIN\_BROKEN, STATS\_MISMATCH |
| Tần suất | Số trận/giờ, thời lượng tối thiểu của trận | RATE\_LIMIT |

Kết quả:

- accepted: cộng thưởng, ghi ledger, ghi match log gọn (không detail).
- rejected: không cộng gì, ghi match log kèm reason\_codes và reason\_detail gồm giá trị đo được và ngưỡng đã dùng, tăng bộ đếm rejected.
- flagged: vượt ngưỡng mềm hoặc bộ đếm rejected quá mức, vẫn có thể cộng thưởng tùy chính sách, vào danh sách xem xét thủ công.

### 5.4a Điều kiện để envelope khớp gameplay thực tế

Envelope chỉ đúng khi mỗi giới hạn được tính theo đúng cơ chế của game. Với từng cơ chế dưới đây, designer cung cấp quy tắc tính cận trên, và test được viết từ build thật.

| Cơ chế | Cách tính giới hạn | Rủi ro nếu bỏ sót |
| --- | --- | --- |
| Lên cấp, chọn skill hoặc buff trong trận | Bản chụp đầu trận không đủ. Client báo lựa chọn ở mỗi lần lên cấp, server kiểm hợp lệ theo cây lựa chọn của mode và tính cận trên theo tập buff tích lũy tối đa tại wave đó | Từ chối nhầm người chơi có build mạnh hợp lệ |
| Giảm cooldown | Dùng cooldown nhỏ nhất sau khi áp buff tối đa và trần giảm cooldown của game | Báo SKILL\_CD\_VIOLATION sai |
| Sát thương diện rộng (AoE) | Một lần cast có thể trúng nhiều quái: cận trên nhân với số quái tối đa cùng lúc trong phạm vi, không vượt số quái đang sống | DMG\_TOTAL vượt giới hạn dù hợp lệ |
| Sát thương theo thời gian (DoT) | Tính cộng dồn qua các wave vì DoT có thể gây sát thương sang wave kế; kiểm tra tích lũy cả trận, không chỉ từng wave | Sát thương lệch giữa các wave |
| Hồi máu, lá chắn, hút máu | Cận trên hồi theo chỉ số và thời gian; không dùng hp\_lost làm điều kiện từ chối | Từ chối nhầm trận phòng thủ tốt |
| Kết liễu, thực thi theo %HP, quái triệu hồi hoặc chia nhỏ | Số kill cho phép gồm cả quái phụ tối đa; DMG\_TOO\_LOW được nới hoặc tắt cho các cơ chế bỏ qua HP | KILLS\_EXCEED\_SPAWN và DMG\_TOO\_LOW sai |

Quy trình bắt buộc:

1. Mỗi rule có tài liệu cơ chế và rule\_version.
2. Test bằng nhiều trận hợp lệ ghi lại từ build thật, gồm cả các build cực đoan.
3. Chạy chế độ chỉ ghi nhận cho đến khi tỷ lệ từ chối nhầm trên trận hợp lệ gần bằng 0.
4. Mỗi lần đổi cân bằng game phải cập nhật rule cùng lúc.

### 5.5 Lớp thống kê offline (bắt gian lận tinh vi)

Job hằng ngày dùng DuckDB trên Parquet match log: tính phân vị p95, p99 của dmg\_total, gold\_gain, thời gian wave theo nhóm (cấp, mode, phiên bản). Người chơi vượt p99.9 nhiều ngày liên tiếp đưa vào danh sách xem xét. Kết quả cũng dùng để chỉnh lại hệ số dung sai của lớp envelope, tránh từ chối nhầm người chơi thật.

### 5.6 Ghi chi tiết wave theo nhu cầu

- Trận accepted: chỉ ghi tổng hợp cả trận (tổng sát thương, tổng vàng, số wave, max hit). Không ghi mảng wave để tiết kiệm dung lượng.
- Trận rejected hoặc flagged: ghi đầy đủ mảng wave\_summary (khoảng 20 wave x 30-50 byte) làm bằng chứng.
- Lấy mẫu 1-5% trận accepted ghi kèm mảng wave để làm dữ liệu hiệu chỉnh cho mục 5.5.
- Người dùng trong watchlist: bật chế độ deep log, client gửi thêm mốc thời gian theo wave ở các trận kế tiếp.

### 5.7 Chống dò ngưỡng

Thông báo từ chối cho client chỉ nói chung chung, không trả reason\_code hay ngưỡng. Vượt số lần rejected trong ngày thì chuyển flagged. Ngưỡng có dung sai ngẫu nhiên nhỏ để khó dò chính xác.

## 6. Flow chuẩn: Nakama, Redis Stream, Worker, Parquet S3, DuckDB

### 6.1 Nakama phát event

- Envelope chung: event\_id (UUID v7 hoặc v4), type, schema\_version, user\_id, ts, match\_id, operation\_id, payload gọn.
- Gửi sau khi transaction Postgres commit thành công, để không ghi log cho thao tác đã rollback.
- XADD vào stream theo loại (log:match, log:audit, log:support), có MAXLEN xấp xỉ đủ đệm vài giờ để Redis không phình khi worker chết.
- Không được làm API lỗi hay chậm: bọc timeout ngắn, lỗi Redis thì bỏ qua và tăng metric log\_dropped. Với dữ liệu tiền, nguồn sự thật là ledger Postgres nên mất event Redis không mất dữ liệu tiền.

### 6.2 Redis

- Dùng instance riêng cho log, hoặc nếu dùng chung thì đặt noeviction và bật AOF (appendfsync everysec). Không dùng chính sách allkeys-lru cho instance có Stream.
- AOF everysec thường có cửa sổ mất dữ liệu khoảng 1 giây khi crash, không phải giới hạn cứng cho mọi sự cố host/đĩa/khôi phục: chấp nhận được với match log, không chấp nhận với ledger (vì vậy ledger không đi qua Redis).

### 6.3 Worker Redis Stream → Parquet

1. Đọc bằng consumer group (XREADGROUP), giới hạn số message và tổng byte mỗi batch. Khởi đầu với một worker, tăng theo consumer lag đo thực tế.
2. Gom batch theo 1-5 phút hoặc 64-128 MB, tùy ngưỡng nào đến trước. Đây là byte đầu vào; tính thêm RAM cho serialize/compress.
3. Kiểm tra schema. Event lỗi được ghi vào dead-letter có event_id, stream ID và mã lỗi đã redaction trước khi XACK bản gốc. Nếu chưa ghi được dead-letter thì chưa ACK; có quota, cảnh báo và quy trình replay riêng. Dead-letter trên Redis vẫn có giới hạn mất dữ liệu của tầng B.
4. Tạo manifest bất biến: batch_id, stream/group, danh sách stream ID và event_id chính xác, hash payload đầu vào, row_count, schema_version, object_key, file_sha256, trạng thái planned/uploaded/verified/acked, lease_owner, lease_until. Lưu manifest cùng spool đầu vào trên volume bền vững của worker trước khi upload; không thêm INSERT Postgres cho từng match log. Mỗi batch chỉ chứa một type/schema và một partition ngày/giờ UTC.
5. Sắp xếp theo user_id, ghi Parquet ZSTD. Object có tên part-{batch_id}.parquet, không suy định danh batch từ ID đầu/cuối. Retry dùng lại batch, spool/file và object_key. Nếu tái mã hóa ra byte khác thì dùng object_key mới chứa checksum; không ghi đè object đã verified.
6. Upload, xác minh checksum file, row_count và tập event_id đối chiếu manifest. Chỉ sau verified mới XACK đúng các stream ID trong manifest rồi đặt acked. XACK lặp lại sau crash phải an toàn. Lưu manifest JSON đi kèm trên S3 để tra cứu và phục hồi.
7. Khi khởi động lại, tiếp tục manifest dở dang trước; dùng XAUTOCLAIM cho message pending quá thời gian lease. Gia hạn lease khi xử lý và dùng fencing/version để ngăn worker cũ hoàn tất batch sau khi mất quyền. Message đã thuộc manifest phục hồi không được tự ghép sang batch khác.
8. Manifest giảm trùng nhưng không thay thế dedup: mất spool hoặc reclaim cạnh tranh vẫn có thể sinh batch chồng nội dung. event_id phải ổn định khi phát lại cùng sự kiện. Dedup khi gộp và truy vấn; cùng event_id khác payload_hash phải cảnh báo/quarantine. Spool/manifest có quota và chỉ dọn sau ACK cùng thời gian phục hồi đã cấu hình.

Phạm vi đảm bảo tầng B: đầu vào best-effort; Redis lỗi có thể làm bỏ event, MAXLEN có thể trim message chưa xử lý. At-least-once chỉ áp dụng trong phạm vi message/spool còn phục hồi được, không phải toàn luồng. Đặt MAXLEN theo số event ít nhất 6 giờ tải đỉnh đo thực tế, cảnh báo lag vượt 30 phút. Theo dõi attempted/enqueued/dropped, pending bị trim, archived_unique và dead-letter; chỉ so log_dropped với số worker xử lý không đủ đo mọi nguồn mất dữ liệu. Tiền, tài sản và audit bằng chứng thuộc tầng A.

### 6.4 Xuất ledger từ Postgres (outbox đọc đuôi)

- Bảng resource\_ledger có cột export\_batch\_id và exported\_at (NULL là chưa xuất), cùng chỉ số một phần WHERE exported\_at IS NULL. Không dùng watermark theo ledger\_id: bigserial cấp số lúc INSERT chứ không theo thứ tự commit, nên transaction kéo dài commit muộn có thể rơi phía sau watermark và bị bỏ sót.
- Bảng resource\_export\_batch (manifest): batch\_id, danh sách ledger\_id cố định (hoặc hash của danh sách đã sắp xếp), row\_count, s3\_key, sha256 của file, status (planned, uploaded, verified, marked).
- Worker chọn lô bằng WHERE exported\_at IS NULL AND export\_batch\_id IS NULL ORDER BY ledger\_id LIMIT N FOR UPDATE SKIP LOCKED. Trong cùng transaction nó tạo dòng manifest planned và gán export\_batch\_id cho đúng các dòng đã chọn. Từ đây thành phần lô là cố định.
- Upload Parquet với tên object theo batch\_id, không theo ID đầu và cuối: hai lô khác nhau có thể trùng ID đầu và cuối nhưng khác dòng ở giữa. Xác minh bằng checksum, số dòng và tập (operation\_id, entry\_no) đọc lại từ file, rồi trong một transaction đặt exported\_at cho đúng các dòng của batch\_id và status marked.
- Worker chết giữa chừng thì tiếp tục chính batch\_id đó, không tạo lô chồng lên. Dùng lease/fencing. Commit claim trước upload, không giữ transaction/row lock khi gọi S3. Retry dùng file cố định; không ghi đè object verified bằng byte khác.
- Chỉ drop partition khi mọi dòng có exported\_at, mọi batch của partition ở trạng thái marked, và danh tính các entries cùng checksum đã được đối chiếu với S3. Chỉ so số dòng là không đủ. Lưu kết quả đối chiếu trước khi drop.
- Chi phí là thêm hai UPDATE cho mỗi dòng. Ở khoảng 10 triệu dòng mỗi tháng (giả định, \~4 dòng/giây) là nhỏ nhưng cần đo. Cảnh báo khi còn dòng chưa có exported\_at quá 10 phút. Phương án khác là logical decoding với checkpoint/LSN được thiết kế riêng; không coi xmin là ledger_id hoặc watermark commit.

### 6.5 Bố cục S3

```
logs/type=match|economy|audit|support/dt=YYYY-MM-DD/hr=HH/part-*.parquet
logs/type=.../dt=YYYY-MM-DD/compact-{revision}-part-*.parquet (sau khi gộp)
audit-payloads/YYYY/MM/{hash}.json.zst
backup-pg/...  (bucket hoặc prefix riêng, IAM và lifecycle riêng)
```

### 6.6 Job gộp file (hằng đêm)

Gộp theo type/schema/ngày UTC thành một hoặc nhiều file 64-256 MB. Dedup event theo event_id, ledger theo (operation_id, entry_no); cùng khóa khác payload phải quarantine/cảnh báo. Sắp xếp theo user_id.

Mỗi lần gộp có manifest bất biến liệt kê input object/checksum, output object/checksum, số dòng unique và hash tập khóa. Đọc lại output đối chiếu trước khi publish manifest active. Query đọc đúng object trong manifest active, tránh cả file giờ lẫn file ngày. Giữ input qua grace period cho truy vấn đang chạy rồi mới xóa đúng input đã liệt kê. Retry/late arrival tạo revision mới, không ghi đè day.parquet đang dùng. Không dọn object còn được manifest active tham chiếu. Chuỗi manifest giữ ánh xạ resource_export_batch → output mới để xác minh trước drop partition.

### 6.7 Tra cứu bằng DuckDB

```sql
-- Resolver truyền danh sách object từ manifest active trong khoảng ngày đã chọn.
SELECT *
FROM read_parquet($active_object_paths, hive_partitioning=true)
WHERE user_id = 'U123'
ORDER BY ts_end DESC;
```

- Luôn chỉ rõ khoảng dt để tận dụng partition, tránh quét cả bucket.
- Bọc thành script nhỏ: nhập user\_id và khoảng ngày, resolver lấy object từ manifest active; kết quả dedup theo khóa từng dataset. $active_object_paths trong ví dụ là tham số danh sách đường dẫn do resolver truyền, không phải cú pháp glob.
- Với khoảng vài phút gần nhất (chưa kịp lên S3), đọc trực tiếp Redis Stream.
- Ước tính một khoảng vài ngày mất vài giây đến vài chục giây. Quét nhiều tháng sẽ chậm và tốn egress S3, nên hạn chế.

## 7. Cache 30 giao dịch gần nhất cho mỗi user

### 7.1 Mục đích và phạm vi

Trả lời nhanh cho CS và màn hình lịch sử gần đây. Đây là bộ nhớ đệm để xem nhanh, không phải nguồn sự thật. Chứng cứ chính thức về tiền lấy từ resource\_ledger trong Postgres.

### 7.2 Cấu trúc

- Key: recent:{user\_id}, kiểu List.
- Mỗi mục là một chuỗi JSON gọn khoảng 100-200 byte: event\_id, ts, type, asset, delta, balance\_after, verdict, reason\_code, ref\_id.
- Chỉ đưa vào: kết thúc trận, thay đổi tài nguyên, thanh toán. Không đưa log hành vi.

### 7.3 Ghi bằng một Lua script (nguyên tử trên cùng instance)

```lua
-- KEYS[1] = stream key, KEYS[2] = recent:{user}
-- ARGV[1] = entry JSON gọn cho cache
-- ARGV[2] = MAXLEN xấp xỉ của stream
-- ARGV[3] = TTL của cache (giây)
-- ARGV[4..] = các cặp field, value cho XADD
local fields = {}
for i = 4, #ARGV do
  fields[#fields + 1] = ARGV[i]
end
redis.call('XADD', KEYS[1], 'MAXLEN', '~', ARGV[2], '*', unpack(fields))
redis.call('LPUSH', KEYS[2], ARGV[1])
redis.call('LTRIM', KEYS[2], 0, 29)
redis.call('EXPIRE', KEYS[2], ARGV[3])
```

Giữ tối đa 30 phần tử nhận gần nhất nhờ LTRIM, TTL 30 ngày không hoạt động thì key tự xóa. Stream và cache phải cùng một instance Redis, không dùng Redis Cluster nhiều slot cho hai key này.

### 7.4 Đọc

LRANGE recent:{user\_id} 0 29. Nếu key không còn thì báo không có dữ liệu gần đây và gợi ý chạy DuckDB, không tự động fallback để tránh quét S3 ngoài ý muốn.

Thứ tự trong cache là thứ tự nhận (LPUSH), không phải thứ tự thời gian sự kiện, và có thể có bản trùng khi retry (cùng event\_id). Công cụ CS phải dedup theo event\_id và sắp xếp theo ts trước khi hiển thị. Cần thứ tự và danh sách chính xác thì lấy từ ledger Postgres.

### 7.5 Ước tính RAM

Khoảng 5-6 KB mỗi user. 50.000 user hoạt động gần đây khoảng 250-300 MB, 200.000 user khoảng 1-1,2 GB. TTL giúp chỉ giữ user đang chơi.

### 7.6 Lưu ý

- Cache có thể thiếu hoặc lệch khi Redis lỗi hoặc event bị bỏ. Công cụ CS cần ghi rõ: 30 giao dịch gần nhất, có thể thiếu.
- Với tiền, truy vấn trực tiếp resource\_ledger theo user\_id (có index) 30 dòng gần nhất, nhanh và chính xác hơn. Cache Redis chủ yếu có giá trị cho match log.
- Gửi vào cache sau khi commit Postgres.

### 7.7 Flow tra cứu của CS

```
CS nhập user_id
  Xem nhanh        --> Redis recent:{user_id}
  Liên quan tiền   --> Postgres resource_ledger
  Xem sâu / ngày   --> DuckDB trên Parquet (user_id + dt)
```

## 8. Retention tổng hợp

| Dữ liệu | Postgres | S3 |
| --- | --- | --- |
| Ledger tài nguyên | 30-60 ngày | Parquet 2 năm trở lên |
| Payment, consent | Giữ lâu | Backup và Parquet |
| Audit quản trị (metadata) | Vĩnh viễn | Payload đầy đủ |
| Support events | Sau khi đóng N tháng | Parquet |
| Phiên trận | match_session đến hết cửa sổ retry/điều tra; giữ settlement receipt/tombstone chống replay khi cần | Snapshot/kết quả theo retention riêng |
| Match log | Không (trừ phiên/kết quả settlement tối thiểu) | Parquet 2 năm, cache Redis 30 mục |
| Log console | Rotation 10 MB x 3 | Không |
| Backup Postgres | WAL archiving (PITR) | Prefix riêng |

S3 lifecycle: chuyển sang lớp lạnh sau 90 ngày (nếu nhà cung cấp hỗ trợ), xóa theo chính sách. Cảnh báo khi dung lượng S3 vượt 70% quota.

## 9. Ước tính dung lượng (giả định, cần đo lại)

Sau khi bỏ sanity log riêng và không ghi trận dở dang:

- 1000 CCU liên tục: khoảng 58 GB dữ liệu thô/tháng, khoảng 7-12 GB Parquet nén/tháng. Thực tế CCU dao động nên thường thấp hơn.
- 500 CCU: khoảng 3-6 GB Parquet/tháng.
- Ở cận trên 1000 CCU liên tục: 7-12 GB x 24 tháng = 168-288 GB chỉ riêng log Parquet, chưa gồm ledger, payload audit, support, file chưa gộp và backup Postgres, nên 200 GB chưa bảo đảm đủ 2 năm. Nên chọn 300-400 GB hoặc rút retention Parquet của log hành vi xuống 12-18 tháng. Ở mức thực tế (trung bình khoảng 60% đỉnh, 4-8 GB/tháng) thì khoảng 100-190 GB. Với 500 CCU: 3-6 GB x 24 tháng = 72-144 GB, nên 100 GB có thể sát. Cần đo dung lượng Parquet thực tế của một ngày để chốt.
- Phần thêm của ledger và wave\_summary cho trận rejected/flagged nhỏ so với tổng.

## 10. Giám sát và cảnh báo

- Độ dài Redis Stream và độ trễ consumer group (tăng liên tục là worker có vấn đề).
- log\_dropped, số batch upload lỗi, số event vào dead-letter.
- Dung lượng S3 theo ngày, kích thước trung bình file Parquet, số file nhỏ chưa gộp.
- Postgres: dung lượng đĩa, WAL, tốc độ tăng resource\_ledger, p95/p99 API có ghi ledger.
- Tỷ lệ verdict rejected và flagged theo ngày (tăng đột biến có thể là rule sai hoặc đợt gian lận).
- Dung lượng thư mục log Tháp trên client khi bật debug.

## 11. Thứ tự triển khai

**Việc tiếp theo (21/12/2026)** — [Hàng đợi 10.5](LOG_SANITY_QUERY_IMPLEMENTATION_CHECKLIST.md#105-hàng-đợi-công-việc-tiếp-theo) · [Kế hoạch đo và tối ưu receipt, WAL, index và S3](C277_LOG_MINIMIZATION_PLAN.md#c277-20261221).

1. Đo bảng/index/WAL, tốc độ tăng dữ liệu, p95/p99 API và event rate tải đỉnh. Lập danh sách mọi RPC/worker đổi tài sản, phân loại A/B/C, chốt retention và phạm vi retry.
2. Chốt transaction adapter theo runtime/phiên bản Nakama thực tế. Tạo resource_operation không partition (request_hash, kết quả, trạng thái, scope user/server/generation), resource_ledger partition theo op_date và index. Kiểm thử rollback, retry đồng thời, cùng ID khác payload và retry sau archive. Metadata operation_id trong wallet không tự tạo unique constraint; phải chứng minh chống replay của adapter.
3. Gắn operation/ledger vào tất cả đường đổi tài sản: tiền, shop, mail, thưởng trận, gift code, refund, admin. Thiết lập opening balance/cutover và đối soát trước khi tuyên bố truy vết đầy đủ. Đường Storage/outbox rời rạc chưa đạt tầng A.
4. Tạo match_session bền vững, index ownership/status/expires_at, snapshot/rule/content version bất biến, report_hash và kết quả settlement. Triển khai start_match idempotent, giới hạn phiên active, expiry và cache rebuild. Kiểm thử settlement nguyên tử với operation/ledger, crash, retry khác báo cáo, request đồng thời, mất Redis và race với expiry.
5. Triển khai bộ đếm client, tiến triển hợp lệ, checkpoint và envelope theo mode. Chốt định nghĩa damage/kills, pause/resume/time_scale và thưởng server tự tính. Chạy shadow mode 1-2 tuần hoặc đến khi đủ mẫu; verdict quan sát không thay đổi cơ chế cấp thưởng hiện hành.
6. Triển khai Redis Stream, worker/spool/manifest (6.3), resource_export_batch (6.4), S3, compaction manifest và script DuckDB. Test upload lỗi, crash từng bước, reclaim, batch trùng, commit muộn, file hỏng, late arrival. Chưa bật drop partition/cleanup nguồn.
7. Thêm cache tối đa 30 mục nhận gần nhất, bộ đếm matches/rejected/aborted có TTL. Retry không được tăng bộ đếm nhiều lần theo thiết kế; nếu không thể bảo đảm xuyên Postgres/Redis thì công bố là gần đúng, không dùng riêng bộ đếm này làm căn cứ từ chối cứng.
8. Tách audit payload bằng outbox bền vững; export tài chính/support trực tiếp từ Postgres. Chỉ bật retention sau xác minh archive/compaction, thử truy vấn/phục hồi và chốt hold. Giữ operation/tombstone đủ thời hạn chống replay.
9. Thêm quota log Tháp, dừng thu thập chi tiết khi hết ngân sách; xác minh rotation container và debug API mặc định tắt trên môi trường triển khai.
10. Chạy thống kê offline/watchlist, đo false positive theo mode/build/rule_version. Bật reject từng rule sau nghiệm thu, có kill switch về shadow mode và cảnh báo hiệu suất/dung lượng.

Gate nghiệm thu: tài sản không đổi thiếu operation/ledger hoặc cấp trùng trong các thử nghiệm lỗi; archive/compaction khớp danh tính và checksum; chưa xác minh thì không xóa nguồn; công cụ tra cứu phân biệt rõ cache/best-effort với bằng chứng bền vững.

## 12. Rủi ro và việc cần xác nhận

- Kiểm tra envelope là lỏng: gian lận nằm trong giới hạn sẽ lọt, cần lớp thống kê offline bù lại. Ngưỡng quá chặt sẽ từ chối nhầm người chơi thật, vì vậy phải có giai đoạn chạy thử chỉ ghi nhận.
- Client mà bị hack thì mọi bộ đếm đều có thể bị giả. Hướng cứng hơn (mô phỏng lại trận phía server) tốn nhiều tài nguyên, chỉ nên cân nhắc cho mode giá trị cao.
- Redis mất dữ liệu khi crash: chấp nhận với match log, không dùng cho dữ liệu tiền.
- Cần xác nhận cấu hình thực tế của container (rotation, logrotate) đã áp dụng đúng như trong repository.
- Nakama open-source chạy nhiều node cần chú ý presence và match theo node.
- Cần kiểm tra điều khoản nhà cung cấp S3 về phí egress và số request.

## 13. Changelog

- 1.2 (2026-12-10): kế hoạch tinh gọn theo từng dataset tại [C277_LOG_MINIMIZATION_PLAN.md](C277_LOG_MINIMIZATION_PLAN.md). Tách yêu cầu Điều 48/54/56 khỏi chính sách 730 ngày của dự án; không cắt bằng chứng nghiệp vụ chỉ để giảm dung lượng. Archive phiên v2 bổ sung hash/yêu cầu/kết quả trước khi xét dọn nguồn.
- 1.1 (2026-11-13): hoàn thiện manifest Redis export, lộ trình operation/match_session, settlement nguyên tử, archive support/audit và compaction. Thiết kế mục tiêu; chưa chứng nhận code/hạ tầng đã triển khai.


---

## Bổ sung Kiến trúc Lưu trữ `match_session` & Hydrate Kết toán V4 (`snapshot_version = 4`, 2026-12-24)

Tham chiếu chi tiết: [CONTENT_RELEASE_SNAPSHOT_V4.md](CONTENT_RELEASE_SNAPSHOT_V4.md) · Migration: `401_content_release_v4_schema.sql`.

- **Kho Content Release bất biến (`log_economy.content_release*`)**: thay vì nhân bản `wave_pack` + `hero_static` + `combat_rules` + `reward_static` theo tích Đề-các `stage × difficulty × hero` vào `campaign_wave_pack_catalog` (18 MB) và `snapshot_pack_catalog` (17 MB), toàn bộ dữ liệu tĩnh được deduplicate theo `blob_sha256` vào `content_release_blob`, ánh xạ qua `content_release_entity`, và lát cắt ải lưu gọn (chỉ `stage_doc` không nhúng `species`/`skill_atlas`) tại `content_release_stage`. Trigger `reject_content_release_mutation()` chặn mọi `UPDATE`/`DELETE` (`IMMUTABLE_CONTENT_RELEASE`) đảm bảo bằng chứng NĐ 147.
- **Lưu trữ `match_session` (`snapshot_version = 4`)**: chỉ lưu compact JSON `~1.7 KB` gồm `release_id`, `stage_id`, `difficulty_id`, `seed`, `stage_sha256`, `source_versions`, `player_ref`, `summary` qua `log_economy.start_profile_session_v4(...)` (bỏ qua `match_pack_storage_guard` tách pack).
- **Đọc progression/checkpoint không hydrate**: `log_economy.read_match_progression` và `read_match_checkpoint` trả thẳng `session.snapshot` (`~1.9 KB`) + `combat_leveling` (không gọi `hydrate_match_snapshot`), loại bỏ vĩnh viễn lỗi vượt trần `328 KiB` khi resume (`stage_6_10`).
- **Luồng hydrate kết toán v4**: `economyMatchSettlementBegin` bỏ qua `hydrate_match_snapshot` trong SQL với `snapshot_version = 4`, dùng `economyCampaignHydrateV4ForSettlement(nk, rawSnap)` (VM cache theo `(release_id, stage_id, difficulty_id, hero_id, talisman_id)`) để dựng đủ ngữ cảnh kết toán và sanity counters. Giữ nguyên nhánh `v2`/`v3` cho dữ liệu lịch sử; công tắc rollback tức thì `MATCH_SNAPSHOT_V4_ENABLED=false`.
