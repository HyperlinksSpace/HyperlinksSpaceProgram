import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeBreakeven } from "../founder-model";
import { resolveFounderCostInputs, resolveFounderTariffs } from "../founder-costs";
import {
  calibrateOnDemandPerActiveHourUsd,
  pairDailyOnDemandHours,
  regressDailyOnDemandPerHour,
} from "../founder-ondemand";

describe("regressDailyOnDemandPerHour", () => {
  it("recovers the extra $ per extra screen hour and keeps idle days", () => {
    const points = [
      { hours: 0, onDemandUsd: 0.4 },
      { hours: 0.2, onDemandUsd: 0.402 },
      { hours: 1, onDemandUsd: 0.41 },
      { hours: 2, onDemandUsd: 0.42 },
      { hours: 4, onDemandUsd: 0.44 },
      { hours: 8, onDemandUsd: 0.48 },
      { hours: 0.05, onDemandUsd: 0.4005 },
      { hours: 7.5, onDemandUsd: 0.475 },
    ];
    const fit = regressDailyOnDemandPerHour(points);
    assert.ok(fit);
    assert.ok(Math.abs(fit.slope - 0.01) < 0.002);
    assert.ok(Math.abs(fit.intercept - 0.4) < 0.02);
  });

  it("pairs billed Vercel days with screen hours, including zero-hour days", () => {
    const paired = pairDailyOnDemandHours({
      screenDays: [{ day: "2026-12-10", activeMs: 3_600_000 }],
      vercelDays: [
        { day: "2026-12-10", onDemandUsd: 0.5 },
        { day: "2026-12-11", onDemandUsd: 0.4 },
      ],
    });
    assert.equal(paired.length, 2);
    assert.equal(paired[0]?.hours, 1);
    assert.equal(paired[1]?.hours, 0);
  });
});

describe("calibrateOnDemandPerActiveHourUsd", () => {
  it("uses the daily marginal slope instead of bill ÷ hours", () => {
    const calibrated = calibrateOnDemandPerActiveHourUsd({
      vercelOnDemandUsdMonth: 12.21,
      screenActiveHoursMonth: 39,
      probeUsdPerActiveHour: 0.0088,
      envFallback: 0.08,
      regressionUsdPerActiveHour: 0.0063,
    });
    assert.equal(calibrated.source, "live_marginal_daily_ondemand_vs_screen_hours");
    assert.ok(calibrated.usdPerActiveHour < 0.02);
  });

  it("does not multiply the probe by 15 when no daily slope exists", () => {
    const calibrated = calibrateOnDemandPerActiveHourUsd({
      vercelOnDemandUsdMonth: 12.21,
      screenActiveHoursMonth: 39,
      probeUsdPerActiveHour: 0.0088,
      envFallback: 0.08,
    });
    assert.ok(calibrated.usdPerActiveHour < 0.02);
  });
});

describe("breakeven with marginal on-demand", () => {
  it("stays reachable at observed 1.53h/day when usage is ~$0.006–0.009/hour", () => {
    const tariffs = resolveFounderTariffs({
      monthUsd: 5,
      quarterTotalUsd: 13.5,
      yearTotalUsd: 48,
    });
    const costs = resolveFounderCostInputs();
    costs.variablePerActiveHourUsd = 0.0063;
    costs.infra.railwayUsdMonth = 50;
    costs.tdlibFixedUntilUsers = 25;
    const be = computeBreakeven(tariffs, costs, 1.53, { vercelFixedUsdMonth: 38 });
    assert.equal(be.reachableInfra, true);
    assert.equal(be.reachableLife, true);
    assert.ok(be.contributionUsdPerUser > 0);
    assert.ok(be.payingUsersInfraOnly != null && be.payingUsersInfraOnly > 0);
  });
});
