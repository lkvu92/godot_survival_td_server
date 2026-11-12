# C272 admin creep performance

Implementation, operator instructions, focused validation and pending device/deployment evidence: [client acceptance report](../../../client/docs/reports/C272_ADMIN_CREEP_PERFORMANCE.md).

Targeted local catalog installer: `node tools/install_c272_local.cjs --apply`. This requires the guarded running `survival_td_local` Docker stack and writes only the performance stage, its level/wave and Arc 0's stage list. Runtime deployment must include the new server identity gate and settlement rejection before client use. No broad seed or player mutation is required.
