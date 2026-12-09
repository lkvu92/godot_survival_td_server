function createLeaderboards(nk: nkruntime.Nakama, logger: nkruntime.Logger) {
    const createBoard = (id: string, authoritative: boolean, operator: nkruntime.Operator, reset: string, metadata: any = {}) => {
        try {
            nk.leaderboardCreate(id, authoritative, "desc" as nkruntime.SortOrder, operator, reset, metadata);
        } catch (_error) {
            // An existing board must not prevent other boards or profile sync from initializing.
        }
    };
    try {
        createBoard("enlightenment", true, "set" as nkruntime.Operator, "");
        // Số wave cao nhất (giữ best score, server-authoritative)
        createBoard("best_wave", true, "best" as nkruntime.Operator, "");

        // Tổng enemy killed cao nhất (giữ best, server-authoritative)
        createBoard("most_kills", true, "best" as nkruntime.Operator, "");

        // Số lần thắng stage (tích lũy, server-authoritative)
        createBoard("total_wins", true, "incr" as nkruntime.Operator, "");

        // Bảng Tu Vi (Cảnh giới / Cấp độ tu vi người chơi, vĩnh viễn)
        createBoard("cultivation_realm", false, "best" as nkruntime.Operator, "");

        // Bảng Lịch Duyệt (Số ải chiến dịch cao nhất vượt qua, vĩnh viễn)
        createBoard("campaign_stage", false, "best" as nkruntime.Operator, "");


        // Bảng Chiến Lực (Tổng điểm lực chiến, reset hàng tuần)
        createBoard("combat_power_v2", true, "set" as nkruntime.Operator, "0 0 * * 1", {power_version:2});

        // Tự động đồng bộ toàn bộ tài khoản người chơi thực tế trong DB vào Bảng Xếp Hạng
        if (typeof syncAllStoredProfilesToLeaderboards === "function") {
            syncAllStoredProfilesToLeaderboards(nk, logger);
        }

        logger.info("Leaderboards created and initialized with real database users.");
    } catch (e: any) {
        // Already exists — OK
        logger.info("Leaderboard initialization did not create new boards");
    }
}
