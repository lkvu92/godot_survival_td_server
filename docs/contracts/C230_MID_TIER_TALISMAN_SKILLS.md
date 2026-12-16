# C230 — Pháp Bảo Trung phẩm: 31 tầng và effect gameplay

Version: 1.3.1 | Status: ACTIVE | Updated: 2026-12-16

## Scope và nguồn chuẩn

Triển khai ID 16–25 theo hình thực tế và kế hoạch `client/docs/reports/mid_tier_talismans/plan.md`. 31 ảnh = 31 loại layer: ID 16 có 4 (một overlay tĩnh 256px); ID 17–25 có 3 sheet 1200×1200 / 400px mỗi frame. Không bỏ tầng, không cộng damage theo số tầng hoặc frame. Giữ hệ catalog: water/wood/water/fire/earth/metal/wood/water/fire/earth. ID 22 đổi tên skill thành Thần Mộc Long Hộ theo hình rồng/khiên/hồi phục.

## Thứ tự triển khai và mô tả

Contract và `description`, `description_rows` top-level/từng level trong seed phải cập nhật trước runtime. Mô tả trang bị `talismans.skill` và `items.attributes.skill_description` đồng bộ. Tham số/nội dung dưới đây thay các mô tả cũ của Trung phẩm trong C015; C137 giữ nhận diện ID 16 và các skill phẩm cao.

| ID  | Damage L1–L5         | Effect và timing                                                                                                |
| --- | -------------------- | --------------------------------------------------------------------------------------------------------------- |
| 16  | 140/170/200/230/260% | Ice: kiếm 30%, băng trồi 70% (`r=100–140px`), đóng băng 2.5–3.8s; CD 30–26s.                                    |
| 17  | 160/190/220/250/280% | Trảm xuyên (`width 44–60px`), một hit/target; deep_wound 50–70% trong 4–6s.                                     |
| 18  | 190/225/260/295/330% | Cột `phase_ratios[0]` (2/3) + flash (1/6) + điện trường 3 tick (`r=110–150px`); paralyze 35–55% trong 0.5–0.9s. |
| 19  | 240/270/300/330/360% | Vòng lửa `r=140–180px` theo hero, áp burn 4–6s (8–12 tick 0.5s); toàn budget là burn, không direct AOE.         |
| 20  | 0                    | Chuông hình thành 0.12s: damage_reduction 45–65% + control_immune 4–5.6s.                                       |
| 21  | 130/155/180/205/230% | Tối đa 3–5 target (`r=160–220px`); `direct_ratio` 45% + `poison_ratio` 55% trong 4 tick 1s.                     |
| 22  | 0                    | Tại 0.3s: shield 15–27% Max HP, regen 2–3.6% Max HP/s trong 3–5s.                                               |
| 23  | 190/225/260/295/330% | 7 kiếm, cách 0.12s, trọng số `shot_weights` (`1..7`); `speed` 900–1060px/s, `width` 20–28px.                    |
| 24  | 100/120/140/160/180% | Tối đa 3–5 target (`r=100–140px`); root 1.2–2.0s + silence 2.0–3.2s.                                            |
| 25  | 190/225/260/295/330% | Ấn 60% tại 0.38s + vòng quét 40% (`r=140–180px`); stun 0.6–1.0s + knockback 60–92px.                            |

Cooldown ID 16–25 đồng bộ 30/29/28/27/26s (kích hoạt Tầng 1–5 theo cấp trang bị 1/6/11/16/21). `SkillManager.try_cast()` validate qua `MidTierTalismanCast.valid_config()` cho 9 behavior Trung phẩm và `MidTierTalismanCast` đọc `phase_ratios`, `direct_ratio`, `shot_weights` trực tiếp từ `cast_config`. Mọi phần damage tính theo chỉ số chiến đấu cuối (qua `SkillValueService.get_talisman_stat_amount`). Chance effect qua EffectService đúng một lần, kháng/immunity/boss duration giữ luật chung.

## Schema và API

- `skills`: `skill_type: layered_talisman`, `cast_config: {behavior,range,duration,damage_pct,layers:{semantic_id:{frames,pivot,scale,start_at,duration,cycle,loop,hold,layer}},effect_bindings:[{id,phase,layer,chance,duration,...}]}`. Level override chỉ damage/cooldown, shallow merge không được làm mất layer.
- `MidTierTalismanCast` kế thừa helper cast/ledger của LayeredTalismanCast, validate riêng chín behavior. SkillManager chọn qua behavior/config; không hardcode ID. Buff self 20/22 không cần enemy; offensive thiếu target bị từ chối.
- TalismanLayer lấy tâm từ frame thật; phiên bản source pixel cũ có thể khai báo `coordinate_size: 256` để giữ hình phẩm cao. Các layer Trung phẩm dùng source pixel 400; overlay 256 giữ 256. Status layer theo đúng source scope/target generation.
- StatusEffectController hỗ trợ `scope_key` cho contribution độc lập: cùng caster/skill/status refresh, khác nguồn giữ riêng; `has`, `get_remaining`, `get_parameter`, UI snapshot vẫn canonical. DOT scoped do status_ticked xử lý đúng một lần, không đi vào timer DOT legacy của Enemy. Cleanse/remove/clear/pool reset phải xóa scope tương ứng. Damage type/element đi cùng tick để không đổi ngũ hành.
- Player scoped shield có capacity riêng; tiêu hao độc lập với item/legacy shield, recast cùng scope không cộng capacity. Regen dùng tick status hiện có; reduction dùng combat chung. Status UI gộp một icon/canonical effect, không nhân stack damage.
- Enemy root chặn di chuyển nhưng không basic attack; silence chặn/ngắt boss skill chứ không basic; control_immune chặn hard control; paralyze canonical stun. Scoped burn/poison shader/icon tồn tại đúng status.

## Authority / RPC / offline

Không đổi RPC hoặc payload C015. Snapshot server đầu trận quyết định trang bị, level, lượt và durability. 3 lượt active/trận theo config, không đưa vào pool card. C121 online-only: thiếu/invalid config chặn cast, không local gameplay fallback. Source JSON là seed; không tự publish production. Client có runtime mới trước khi publish behavior mới.

## Verification / gates

31 file phải có mapping và frame đúng. Test mỗi chiêu đủ tầng, damage/effect timing, chance 0/1, immunity/resistance, boss policy, long frame, cleanse, pooled target, caster death, interrupt/pause/scene reset; DOT cùng/khác nguồn Hero không đè nhau; shield vỡ/hết hạn; tổng 7 kiếm; ring sweep; root/silence/basic distinction. Kiểm tra mô tả năm level, giữ element ba catalog, hồi quy 14 skill Hạ phẩm và sáu cast C137. Chạy static client/server và parser; không coi test logic là playtest art trên thiết bị.

## Mid-tier cast tuning (v1.2.0)

- #16 uses three pulses at the original cast point with 0.3s spacing. Damage shares are 20/30/50%, with the existing 30/70% sword/spike split per pulse. Pulse size and hit radii are 1x, 1.3x, and 1.69x of base.
- #17 launches three slashes spaced 0.1s apart: straight, left, and right (90/45/135 degrees with forward at 90). Each slash carries one third of the total damage and hits each target in its lane once.
- #18 uses two equal strikes spaced 1s apart. Each telegraph samples the initially selected target's current position. Each field stays at its own strike point and runs all three ticks.
- #16-18 gain 20% total damage across all five tiers. #19 gains 20% layer scale and radius with a +10px vertical offset shared by the VFX and burn area. #22 gains 20% layer scale.
- The authenticated skill snapshot supplies optional cast-config pulse, volley, strike, and aura-offset fields. Older rows retain single-phase behavior and their existing tuning. No RPC schema or offline fallback change.

## Changelog

| Version | Date       | Change                                                                                                                                                                                                                         |
| ------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1.3.1   | 2026-12-16 | C311.1 Visual Polish: `#17` 2 waves × 5 nether slashes; `#18` redesigned `main_violet_lightning_pillar_effect.png` (`cycle: 0.48s, hold: false`) + 5–6 multi-point strikes & chain; `#19` `r=310–406px` + outward fire shockwaves; `#21` 8–14 wraiths + venom detonations; `#24` 3 redesigned fiery rope/chain/coil sheets (`r=300–388px`); `#25` 2 seismic shockwave rings + stamped golden seal. |
| 1.3.0   | 2026-12-16 | C311 Full Talisman Overhaul: allow optional shared `bonus_layers` alongside 3 base layers, `shot_count >= 7` on `#23`, `damage_scaling` (`DEF%`/`MaxHP%` + Boss cap), Option A element alignments (`#18, #21, #23, #24`), expanded radii/targets, and shockwave/impact VFX. See [C311_TALISMAN_OVERHAUL.md](C311_TALISMAN_OVERHAUL.md). |
| 1.2.0 | 2026-12-02 | Tuned #16-19 and #22 across all five tiers. |
| 1.1.0   | 2026-11-19 | Tăng tiến 5 tầng cho toàn bộ Trung phẩm (#16–#25 gồm cả #20/#22); `try_cast` hỗ trợ validation 9 behavior Trung phẩm; đọc `phase_ratios`/`direct_ratio`/`shot_weights` từ config; Dual-Description & `Lv.1/6/11/16/21` unlock. |
| 1.0.0   | 2026-10-27 | Docs và mô tả trước runtime; 31 tầng Trung phẩm, effect thật và scope DOT/shield.                                                                                                                                              |

## Kết quả triển khai

2026-10-27: source/seed JSON và 31 tầng đã triển khai, mô tả trước code. Runtime Trung phẩm, Hạ phẩm, C137 và static/data tests riêng đều PASS. Đã render fixture OpenGL. Chưa publish DB; backend suite tổng dừng ở lỗi stamina gói ngày 200/330 ngoài phạm vi. Giữ IN_PROGRESS cho nghiệm thu phát hành. Báo cáo: client/docs/reports/mid_tier_talismans/IMPLEMENTATION.md.

## User verification - 2026-11-04

The user confirmed real gameplay checks PASS for C015/C230 (mid-tier IDs 16-25) and C227. Record USER_VERIFIED_PASS; practical playtesting is no longer an outstanding task for these items.

Rerun results: test_mid_tier_talisman_config.cjs, test_campaign_spawn_formation.cjs and test_arc6_catalog.cjs PASS. The historical Arc 6 failure did not reproduce. Full static suites and deployed DB revisions were not reverified; this confirmation does not assert production publication. Contract IN_PROGRESS remains pending those technical gates.
