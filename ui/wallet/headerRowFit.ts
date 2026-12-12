/** Header identity: prefer the full name, then first token. Never hide below one letter. */
export function pickHeaderDisplayName(options: {
  fullName: string | null;
  firstName: string | null;
  availablePx: number;
  fullNameWidthPx: number;
  firstNameWidthPx: number;
  /** Width of the first glyph of `firstName` (floor when space is tight). */
  firstLetterWidthPx?: number;
  /** Slot has been measured; until then keep the first name so the label does not flash. */
  slotReady?: boolean;
  previous?: string | null;
}): string | null {
  const full = options.fullName?.trim() || null;
  const first = options.firstName?.trim() || full;
  if (!full || !first) return null;
  const firstLetter = first.slice(0, 1);
  const availablePx = options.availablePx;
  const fullW = options.fullNameWidthPx;
  const firstW = options.firstNameWidthPx;
  const letterW = Math.max(0, options.firstLetterWidthPx ?? 0);
  const previous = options.previous ?? null;
  const slotReady = options.slotReady !== false && availablePx > 0;
  if (!slotReady) {
    if (previous === first || previous === full || previous === firstLetter) return previous;
    return first;
  }
  const expandSlackPx = 28;
  const keepSlackPx = 8;
  const fullFits = fullW > 0 && fullW <= availablePx + keepSlackPx;
  const fullFitsExpand = fullW > 0 && fullW <= availablePx - expandSlackPx;
  if (previous === full && (fullFits || fullW <= 0)) return full;
  if (previous === first && firstW > 0 && firstW <= availablePx + keepSlackPx) return first;
  if (previous === first && fullW > 0 && !fullFitsExpand) {
    // First name itself no longer fits — floor to one letter, never blank.
    if (firstW > availablePx + keepSlackPx) return firstLetter;
    return first;
  }
  if (fullFits) return full;
  if (firstW > 0 && firstW <= availablePx + keepSlackPx) return first;
  // Tightest floor: keep one letter of the name visible.
  if (letterW > 0 && letterW > availablePx + keepSlackPx) return firstLetter;
  return firstLetter;
}

/** True when the minimized identity cluster cannot fit the available slot. */
export function shouldUseHeaderIdentityOverflow(options: {
  identitySlotPx: number;
  minClusterPx: number;
  /** Overflow chip diameter (undercover circle). */
  overflowChipPx: number;
  /**
   * Extra room required beyond `minClusterPx` before collapsing (px). Keeps address/name
   * visible when the slot is only a hair under the estimate.
   */
  collapseSlackPx?: number;
}): boolean {
  const slot = Math.max(0, options.identitySlotPx);
  const minCluster = Math.max(0, options.minClusterPx);
  const chip = Math.max(1, options.overflowChipPx);
  const slack = Math.max(0, options.collapseSlackPx ?? 0);
  if (!(minCluster > 0)) return false;
  // Collapse only when the minimized row clearly no longer fits.
  return minCluster > slot + slack && chip > 0;
}

export const HEADER_AMOUNT_FONT_MAX_PX = 30;
export const HEADER_AMOUNT_FONT_MIN_PX = 12;

/**
 * Top system inset large enough to be a camera / Dynamic Island / punch-hole band
 * (not Telegram’s built-in close-button row alone).
 */
export const COMPACT_CAMERA_BAND_MIN_PX = 40;

/** Pin the compact wallet row only when a camera-style top inset is reserved. */
export function shouldStickCompactFirstHeaderRow(safeAreaInsetTopPx: number): boolean {
  return Math.max(0, safeAreaInsetTopPx) >= COMPACT_CAMERA_BAND_MIN_PX;
}

/**
 * Scroll distance before Feed/Messages locks. When the first row is not pinned,
 * it must scroll away with the collapsing bands first.
 */
export function compactNavStickAfterPx(options: {
  stickFirstRow: boolean;
  firstRowHeightPx: number;
  collapsibleHeightPx: number;
}): number {
  const collapsible = Math.max(0, options.collapsibleHeightPx);
  if (options.stickFirstRow) return collapsible;
  return Math.max(0, options.firstRowHeightPx) + collapsible;
}

/** Shrink amount digits to fit the slot; never clip/abbreviate the numeric string. */
export function fitHeaderAmountFontSize(
  naturalWidthPx: number,
  availableWidthPx: number,
  maxPx = HEADER_AMOUNT_FONT_MAX_PX,
  minPx = HEADER_AMOUNT_FONT_MIN_PX,
): number {
  if (!(naturalWidthPx > 0) || !(availableWidthPx > 0) || naturalWidthPx <= availableWidthPx) {
    return maxPx;
  }
  return Math.max(minPx, Math.floor((availableWidthPx / naturalWidthPx) * maxPx));
}

export const HEADER_ACTION_ICON_COUNT = 5;
export const HEADER_ACTION_ICON_MAX_PX = 22;
export const HEADER_ACTION_ICON_MIN_PX = 12;
export const HEADER_ACTION_ICON_GAP_MAX_PX = 10;
/** Horizontal air between the wide Get/Swap strip and the copy/edit/… cluster. */
export const HEADER_ACTION_MENU_CLEARANCE_PX = 20;
/**
 * Minimum gap between left header content (balance / menu edge) and the identity
 * cluster (`..` of the truncated address). Keeps truncation dots from overlaying
 * neighbors; if minimized identity still cannot fit with this gap, collapse to ⋮.
 */
export const HEADER_IDENTITY_ROW_SAFE_GAP_PX = 24;
/** Tiny slack only — do not keep identity when it would violate the safe gap. */
export const HEADER_IDENTITY_OVERFLOW_COLLAPSE_SLACK_PX = 0;
/** Collapse to ⋮ slightly before the row would visually touch the balance. */
export const HEADER_IDENTITY_OVERFLOW_EARLY_BUFFER_PX = 16;

/** Map the chosen header name label to its measured width. */
export function headerChosenNameWidthPx(options: {
  chosen: string | null;
  fullName: string | null;
  firstName: string | null;
  fullNameWidthPx: number;
  firstNameWidthPx: number;
  firstLetterWidthPx: number;
}): number {
  const chosen = options.chosen?.trim() || null;
  if (!chosen) return 0;
  const full = options.fullName?.trim() || null;
  const first = options.firstName?.trim() || null;
  if (full && chosen === full) return Math.max(0, options.fullNameWidthPx);
  if (first && chosen === first) return Math.max(0, options.firstNameWidthPx);
  if (first && chosen === first.slice(0, 1)) return Math.max(0, options.firstLetterWidthPx);
  return Math.max(0, options.firstNameWidthPx, options.firstLetterWidthPx);
}

/**
 * Identity cluster width for the ⋮ overflow gate.
 * `addressChromePx` must be the truncated header snippet width — never the full wallet address.
 */
export function measureHeaderIdentityClusterPx(options: {
  addressChromePx: number;
  explorerChromePx: number;
  nameWidthPx: number;
  nameGapPx: number;
}): number {
  const address = Math.max(0, options.addressChromePx);
  const explorer = Math.max(0, options.explorerChromePx);
  const nameW = Math.max(0, options.nameWidthPx);
  const gap = nameW > 0 ? Math.max(0, options.nameGapPx) : 0;
  return address + explorer + gap + nameW;
}

/** Shrink copy/edit/key/language/exit together so they track width instead of clipping. */
export function fitHeaderActionIconSize(
  availableWidthPx: number,
  iconCount = HEADER_ACTION_ICON_COUNT,
  maxPx = HEADER_ACTION_ICON_MAX_PX,
  minPx = HEADER_ACTION_ICON_MIN_PX,
  gapMaxPx = HEADER_ACTION_ICON_GAP_MAX_PX,
): { sizePx: number; gapPx: number } {
  const count = Math.max(1, Math.floor(iconCount));
  const gaps = Math.max(0, count - 1);
  const sizeMax = Math.max(minPx, maxPx);
  const gapMax = Math.max(0, gapMaxPx);
  const natural = count * sizeMax + gaps * gapMax;
  if (!(availableWidthPx > 0) || natural <= availableWidthPx) {
    return { sizePx: sizeMax, gapPx: gapMax };
  }
  const scale = availableWidthPx / natural;
  const sizePx = Math.max(minPx, Math.floor(sizeMax * scale));
  const used = count * sizePx;
  const gapPx =
    gaps > 0 ? Math.max(0, Math.floor((availableWidthPx - used) / gaps)) : 0;
  return { sizePx, gapPx };
}
