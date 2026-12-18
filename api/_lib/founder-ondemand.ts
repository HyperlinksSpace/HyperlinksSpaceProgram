/**
 * 1-user on-demand consumption probe + monthly extrapolation (2–3h/day).
 */
export type ConsumptionProbeResult = {
  durationMs: number;
  durationMinutes: number;
  requests: number;
  bytesIn: number;
  bytesOut: number;
  errors: number;
  endpoints: Array<{ path: string; count: number; ok: number }>;
  /** Estimated Vercel on-demand $ for this probe window. */
  estimatedOnDemandUsd: number;
  /** $/active-hour from the probe. */
  onDemandUsdPerActiveHour: number;
  monthlyAtHoursPerDay: {
    h2: { activeHoursMonth: number; onDemandUsdMonth: number };
    h2_5: { activeHoursMonth: number; onDemandUsdMonth: number };
    h3: { activeHoursMonth: number; onDemandUsdMonth: number };
  };
  method: string;
};

export type OnDemandUnitCosts = {
  functionInvocationUsd: number;
  /** Per GB transferred (Fast Origin Transfer). */
  transferGbUsd: number;
  /** Rough active-CPU $ per invocation-second equivalent floor. */
  perRequestCpuUsd: number;
};

/** Defaults from Vercel Pro Fluid / transfer list prices (overridden by live FOCUS units). */
export const DEFAULT_ONDEMAND_UNIT_COSTS: OnDemandUnitCosts = {
  functionInvocationUsd: 0.6 / 1_000_000,
  transferGbUsd: 0.15,
  perRequestCpuUsd: 0.00002,
};

export function resolveOnDemandUnitCosts(live?: {
  functionInvocationUsd: number | null;
  fluidActiveCpuHourUsd: number | null;
  fastOriginTransferGbUsd: number | null;
}): OnDemandUnitCosts {
  return {
    functionInvocationUsd:
      live?.functionInvocationUsd && live.functionInvocationUsd > 0
        ? live.functionInvocationUsd
        : DEFAULT_ONDEMAND_UNIT_COSTS.functionInvocationUsd,
    transferGbUsd:
      live?.fastOriginTransferGbUsd && live.fastOriginTransferGbUsd > 0
        ? live.fastOriginTransferGbUsd
        : DEFAULT_ONDEMAND_UNIT_COSTS.transferGbUsd,
    perRequestCpuUsd: DEFAULT_ONDEMAND_UNIT_COSTS.perRequestCpuUsd,
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function estimateProbeOnDemandUsd(input: {
  requests: number;
  bytesIn: number;
  bytesOut: number;
  units: OnDemandUnitCosts;
}): number {
  const transferGb = (input.bytesIn + input.bytesOut) / (1024 * 1024 * 1024);
  return (
    input.requests * input.units.functionInvocationUsd +
    input.requests * input.units.perRequestCpuUsd +
    transferGb * input.units.transferGbUsd
  );
}

export function buildConsumptionProbeResult(input: {
  durationMs: number;
  requests: number;
  bytesIn: number;
  bytesOut: number;
  errors: number;
  endpoints: Array<{ path: string; count: number; ok: number }>;
  units: OnDemandUnitCosts;
  method: string;
}): ConsumptionProbeResult {
  const durationMs = Math.max(1, input.durationMs);
  const durationMinutes = durationMs / 60_000;
  const estimatedOnDemandUsd = estimateProbeOnDemandUsd(input);
  const hours = durationMs / 3_600_000;
  const onDemandUsdPerActiveHour = estimatedOnDemandUsd / Math.max(hours, 1e-9);

  const monthAt = (hPerDay: number) => {
    const activeHoursMonth = hPerDay * 30;
    return {
      activeHoursMonth: round2(activeHoursMonth),
      onDemandUsdMonth: round2(onDemandUsdPerActiveHour * activeHoursMonth),
    };
  };

  return {
    durationMs,
    durationMinutes: round2(durationMinutes),
    requests: input.requests,
    bytesIn: input.bytesIn,
    bytesOut: input.bytesOut,
    errors: input.errors,
    endpoints: input.endpoints,
    estimatedOnDemandUsd: round4(estimatedOnDemandUsd),
    onDemandUsdPerActiveHour: round4(onDemandUsdPerActiveHour),
    monthlyAtHoursPerDay: {
      h2: monthAt(2),
      h2_5: monthAt(2.5),
      h3: monthAt(3),
    },
    method: input.method,
  };
}

export type DailyOnDemandHourPoint = {
  hours: number;
  onDemandUsd: number;
};

export type DailyOnDemandRegression = {
  slope: number;
  intercept: number;
  n: number;
  hoursSpan: number;
};

/**
 * Probe is already a 1-user $/active-hour estimate. Optional intensity defaults to 1
 * so a sparse ping/feed window is not multiplied into unreachable usage COGS.
 */
export function resolveConnectedIntensityMultiplier(): number {
  const raw = process.env.FOUNDER_CONNECTED_INTENSITY_MULTIPLIER?.trim();
  if (!raw) return 1;
  const intensity = Number(raw);
  if (!Number.isFinite(intensity) || intensity <= 0) return 1;
  // A leftover 15× probe prior made usage COGS exceed ARPU. Daily OLS is the live rate.
  return Math.min(intensity, 1);
}

/**
 * OLS: daily Vercel on-demand $ ~ screen hours.
 * Slope is the extra $ per extra screen hour (idle days stay in the intercept).
 */
export function regressDailyOnDemandPerHour(
  points: DailyOnDemandHourPoint[],
): DailyOnDemandRegression | null {
  const pts = points.filter(
    (p) =>
      Number.isFinite(p.hours) &&
      Number.isFinite(p.onDemandUsd) &&
      p.hours >= 0 &&
      p.onDemandUsd >= 0,
  );
  if (pts.length < 7) return null;
  let minH = Infinity;
  let maxH = -Infinity;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  const n = pts.length;
  for (const p of pts) {
    minH = Math.min(minH, p.hours);
    maxH = Math.max(maxH, p.hours);
    sumX += p.hours;
    sumY += p.onDemandUsd;
    sumXX += p.hours * p.hours;
    sumXY += p.hours * p.onDemandUsd;
  }
  const hoursSpan = maxH - minH;
  if (!(hoursSpan >= 1)) return null;
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-12) return null;
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  if (!Number.isFinite(slope) || slope <= 0) return null;
  return {
    slope,
    intercept: Number.isFinite(intercept) ? Math.max(0, intercept) : 0,
    n,
    hoursSpan,
  };
}

export function pairDailyOnDemandHours(input: {
  screenDays: Array<{ day: string; activeMs: number }>;
  vercelDays: Array<{ day: string; onDemandUsd: number }>;
}): DailyOnDemandHourPoint[] {
  const hoursByDay = new Map(
    input.screenDays.map((d) => [d.day, Math.max(0, d.activeMs) / 3_600_000]),
  );
  const out: DailyOnDemandHourPoint[] = [];
  for (const v of input.vercelDays) {
    if (!v.day || !Number.isFinite(v.onDemandUsd)) continue;
    out.push({
      hours: hoursByDay.get(v.day) ?? 0,
      onDemandUsd: Math.max(0, v.onDemandUsd),
    });
  }
  return out;
}

function capMarginalRate(slope: number, probeRate: number | null, envFallback: number): number {
  const floor = probeRate && probeRate > 0 ? probeRate : envFallback;
  const cap = Math.max(floor * 8, 0.25);
  return Math.min(slope, cap);
}

/**
 * Calibrate $/active-hour from live Vercel on-demand + observed screen hours.
 * Prefers daily OLS slope (marginal extra $ per extra hour), then the probe, then env.
 * Average bill ÷ hours is diagnostic only — idle Vercel spend would inflate unit cost.
 */
export function calibrateOnDemandPerActiveHourUsd(input: {
  vercelOnDemandUsdMonth: number | null;
  screenActiveHoursMonth: number;
  /** Share of Vercel on-demand attributed to interactive screen time (rest = bots/deploys/SEO). */
  attribution?: number;
  probeUsdPerActiveHour: number | null;
  envFallback: number;
  regressionUsdPerActiveHour?: number | null;
}): { usdPerActiveHour: number; source: string } {
  const attr = input.attribution ?? 0.55;
  const intensity = resolveConnectedIntensityMultiplier();
  const probeRate =
    input.probeUsdPerActiveHour && input.probeUsdPerActiveHour > 0
      ? input.probeUsdPerActiveHour * intensity
      : null;

  if (input.regressionUsdPerActiveHour && input.regressionUsdPerActiveHour > 0) {
    return {
      usdPerActiveHour: capMarginalRate(
        input.regressionUsdPerActiveHour,
        probeRate,
        input.envFallback,
      ),
      source: "live_marginal_daily_ondemand_vs_screen_hours",
    };
  }

  if (probeRate && probeRate > 0) {
    return {
      usdPerActiveHour: probeRate,
      source: intensity === 1 ? "5min_probe" : `5min_probe×${intensity}`,
    };
  }

  if (
    input.vercelOnDemandUsdMonth &&
    input.vercelOnDemandUsdMonth > 0 &&
    input.screenActiveHoursMonth > 0.25
  ) {
    return {
      usdPerActiveHour:
        (input.vercelOnDemandUsdMonth * attr) / input.screenActiveHoursMonth,
      source: "vercel_ondemand/screen_hours",
    };
  }
  return { usdPerActiveHour: input.envFallback, source: "env_fallback" };
}
