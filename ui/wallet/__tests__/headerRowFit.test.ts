import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  compactNavStickAfterPx,
  fitHeaderActionIconSize,
  fitHeaderAmountFontSize,
  headerChosenNameWidthPx,
  measureHeaderIdentityClusterPx,
  pickHeaderDisplayName,
  shouldStickCompactFirstHeaderRow,
  shouldUseHeaderIdentityOverflow,
} from "../headerRowFit";
import { formatHeaderWalletBalanceLabel } from "../formatHeaderWalletBalanceLabel";
import {
  fitHeaderAddressTailLength,
  walletAddressHeaderSnippet,
} from "../walletAddressFormat";

describe("walletAddressHeaderSnippet", () => {
  it("shows two dots and the last five characters by default", () => {
    assert.equal(walletAddressHeaderSnippet("UQBY1YxxxxgM-NF8"), "..M-NF8");
    assert.equal(walletAddressHeaderSnippet("ABCD"), "ABCD");
    assert.equal(walletAddressHeaderSnippet(""), "…");
  });

  it("never goes below four address characters", () => {
    assert.equal(walletAddressHeaderSnippet("UQBY1YxxxxgM-NF8", 4), "..-NF8");
    assert.equal(walletAddressHeaderSnippet("UQBY1YxxxxgM-NF8", 2), "..-NF8");
    assert.equal(walletAddressHeaderSnippet("UQBY1YxxxxgM-NF8", 1), "..-NF8");
  });
});

describe("fitHeaderAddressTailLength", () => {
  it("prefers five characters when the identity slot is wide enough", () => {
    assert.equal(
      fitHeaderAddressTailLength({
        identitySlotPx: 200,
        monoCharWidthPx: 9,
        explorerChromePx: 28,
        nameFloorPx: 20,
      }),
      5,
    );
  });

  it("steps down to four when space is tight", () => {
    assert.equal(
      fitHeaderAddressTailLength({
        identitySlotPx: 100,
        monoCharWidthPx: 9,
        explorerChromePx: 28,
        nameFloorPx: 20,
      }),
      4,
    );
  });
});

describe("formatHeaderWalletBalanceLabel", () => {
  it("keeps integer digits and up to two decimals", () => {
    assert.equal(formatHeaderWalletBalanceLabel(0, "en"), "0$");
    assert.equal(formatHeaderWalletBalanceLabel(1, "en"), "1$");
    assert.equal(formatHeaderWalletBalanceLabel(1.5, "en"), "1.5$");
    assert.equal(formatHeaderWalletBalanceLabel(1.56, "en"), "1.56$");
    assert.equal(formatHeaderWalletBalanceLabel(10.49, "en"), "10.49$");
    assert.equal(formatHeaderWalletBalanceLabel(1234.56, "en"), "1,234.56$");
    assert.equal(formatHeaderWalletBalanceLabel(1_234_567.89, "en"), "1,234,567.89$");
  });
});

describe("pickHeaderDisplayName", () => {
  it("keeps the full name when it fits and floors to one letter when tight", () => {
    assert.equal(
      pickHeaderDisplayName({
        fullName: "Ada Lovelace",
        firstName: "Ada",
        availablePx: 200,
        fullNameWidthPx: 120,
        firstNameWidthPx: 40,
        firstLetterWidthPx: 12,
      }),
      "Ada Lovelace",
    );
    assert.equal(
      pickHeaderDisplayName({
        fullName: "Ada Lovelace",
        firstName: "Ada",
        availablePx: 80,
        fullNameWidthPx: 120,
        firstNameWidthPx: 40,
        firstLetterWidthPx: 12,
      }),
      "Ada",
    );
    assert.equal(
      pickHeaderDisplayName({
        fullName: "Ada Lovelace",
        firstName: "Ada",
        availablePx: 10,
        fullNameWidthPx: 120,
        firstNameWidthPx: 40,
        firstLetterWidthPx: 12,
      }),
      "A",
    );
    assert.equal(
      pickHeaderDisplayName({
        fullName: "Ada Lovelace",
        firstName: "Ada",
        availablePx: 0,
        fullNameWidthPx: 0,
        firstNameWidthPx: 0,
        slotReady: false,
        previous: "Ada",
      }),
      "Ada",
    );
  });
});

describe("fitHeaderAmountFontSize", () => {
  it("keeps 30px when the amount fits and scales down when it does not", () => {
    assert.equal(fitHeaderAmountFontSize(80, 120), 30);
    assert.equal(fitHeaderAmountFontSize(120, 80), 20);
    assert.equal(fitHeaderAmountFontSize(120, 60), 15);
  });
});

describe("fitHeaderActionIconSize", () => {
  it("keeps the max size when the cluster fits and scales when the slot is tighter", () => {
    assert.deepEqual(fitHeaderActionIconSize(200), { sizePx: 22, gapPx: 10 });
    const tight = fitHeaderActionIconSize(90);
    assert.equal(tight.sizePx < 22, true);
    assert.equal(tight.sizePx >= 12, true);
    assert.equal(5 * tight.sizePx + 4 * tight.gapPx <= 90, true);
  });
});

describe("headerChosenNameWidthPx", () => {
  it("maps the chosen label to the matching measured width", () => {
    assert.equal(
      headerChosenNameWidthPx({
        chosen: "Ada Lovelace",
        fullName: "Ada Lovelace",
        firstName: "Ada",
        fullNameWidthPx: 120,
        firstNameWidthPx: 40,
        firstLetterWidthPx: 12,
      }),
      120,
    );
    assert.equal(
      headerChosenNameWidthPx({
        chosen: "Ada",
        fullName: "Ada Lovelace",
        firstName: "Ada",
        fullNameWidthPx: 120,
        firstNameWidthPx: 40,
        firstLetterWidthPx: 12,
      }),
      40,
    );
    assert.equal(
      headerChosenNameWidthPx({
        chosen: "A",
        fullName: "Ada Lovelace",
        firstName: "Ada",
        fullNameWidthPx: 120,
        firstNameWidthPx: 40,
        firstLetterWidthPx: 12,
      }),
      12,
    );
  });
});

describe("measureHeaderIdentityClusterPx", () => {
  it("sums truncated address, explorer, gap, and name widths", () => {
    assert.equal(
      measureHeaderIdentityClusterPx({
        addressChromePx: 50,
        explorerChromePx: 28,
        nameWidthPx: 40,
        nameGapPx: 8,
      }),
      126,
    );
    assert.equal(
      measureHeaderIdentityClusterPx({
        addressChromePx: 50,
        explorerChromePx: 28,
        nameWidthPx: 0,
        nameGapPx: 8,
      }),
      78,
    );
  });
});

describe("shouldUseHeaderIdentityOverflow", () => {
  it("collapses to the more chip when the minimized cluster overflows", () => {
    assert.equal(
      shouldUseHeaderIdentityOverflow({
        identitySlotPx: 120,
        minClusterPx: 100,
        overflowChipPx: 30,
      }),
      false,
    );
    assert.equal(
      shouldUseHeaderIdentityOverflow({
        identitySlotPx: 80,
        minClusterPx: 100,
        overflowChipPx: 30,
      }),
      true,
    );
  });

  it("keeps identity on a wide fair-side slot when gated by the min cluster only", () => {
    // ~900px viewport: fair right share ≈ 270. Stretched onLayout once reported
    // “Seva” as ~197px (amount sibling width); the gate must use the min floor.
    const minClusterPx = measureHeaderIdentityClusterPx({
      addressChromePx: "..XXXX".length * 9,
      explorerChromePx: 28,
      nameWidthPx: 12,
      nameGapPx: 8,
    });
    assert.equal(
      shouldUseHeaderIdentityOverflow({
        identitySlotPx: 270,
        minClusterPx,
        overflowChipPx: 30,
        collapseSlackPx: 0,
      }),
      false,
    );
    // Amount-sibling stretch (~197px for “Seva”) + early buffer tips past the slot.
    const stretchedNameClusterPx =
      measureHeaderIdentityClusterPx({
        addressChromePx: "..XXXX".length * 9,
        explorerChromePx: 28,
        nameWidthPx: 197,
        nameGapPx: 8,
      }) + 16;
    assert.ok(stretchedNameClusterPx > 270);
    assert.equal(
      shouldUseHeaderIdentityOverflow({
        identitySlotPx: 270,
        minClusterPx: stretchedNameClusterPx,
        overflowChipPx: 30,
      }),
      true,
    );
  });

  it("keeps identity when the slot is only slightly under the min cluster", () => {
    assert.equal(
      shouldUseHeaderIdentityOverflow({
        identitySlotPx: 95,
        minClusterPx: 100,
        overflowChipPx: 30,
        collapseSlackPx: 12,
      }),
      false,
    );
    assert.equal(
      shouldUseHeaderIdentityOverflow({
        identitySlotPx: 80,
        minClusterPx: 100,
        overflowChipPx: 30,
        collapseSlackPx: 12,
      }),
      true,
    );
  });

  it("collapses with zero slack when the min cluster exceeds the slot", () => {
    assert.equal(
      shouldUseHeaderIdentityOverflow({
        identitySlotPx: 99,
        minClusterPx: 100,
        overflowChipPx: 30,
        collapseSlackPx: 0,
      }),
      true,
    );
    assert.equal(
      shouldUseHeaderIdentityOverflow({
        identitySlotPx: 100,
        minClusterPx: 100,
        overflowChipPx: 30,
        collapseSlackPx: 0,
      }),
      false,
    );
  });
});

describe("shouldStickCompactFirstHeaderRow", () => {
  it("pins only when the top inset is a camera-sized band", () => {
    assert.equal(shouldStickCompactFirstHeaderRow(0), false);
    assert.equal(shouldStickCompactFirstHeaderRow(22), false);
    assert.equal(shouldStickCompactFirstHeaderRow(40), true);
    assert.equal(shouldStickCompactFirstHeaderRow(59), true);
  });
});

describe("compactNavStickAfterPx", () => {
  it("locks Feed/Messages after the first row when that row is not pinned", () => {
    assert.equal(
      compactNavStickAfterPx({
        stickFirstRow: false,
        firstRowHeightPx: 50,
        collapsibleHeightPx: 80,
      }),
      130,
    );
    assert.equal(
      compactNavStickAfterPx({
        stickFirstRow: true,
        firstRowHeightPx: 50,
        collapsibleHeightPx: 80,
      }),
      80,
    );
  });
});
