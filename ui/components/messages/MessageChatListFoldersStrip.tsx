import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  NativeScrollEvent,
  NativeSyntheticEvent,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type ViewStyle,
} from "react-native";
import Svg, {
  Defs,
  LinearGradient as SvgLinearGradient,
  Path,
  Rect as SvgRect,
  Stop,
} from "react-native-svg";

import { telegramChatFolderIconEmoji } from "../../../shared/telegramChatFolderIcons";
import { useAppStrings } from "../../../locales/AppStringsContext";
import {
  FONT_UI_SANS_REGULAR,
  FONT_UI_SANS_SEMIBOLD,
  WEB_UI_SANS_STACK,
} from "../../fonts";
import { useWebHorizontalStripGestures } from "../../hooks/useWebHorizontalStripGestures";
import { useMessagesChatListFolders } from "../../messages/MessagesChatListFoldersContext";
import { requestOpenMessengerSettings } from "../../messages/openMessengerSettings";
import { MessageChatInlineTgsEmoji } from "./MessageChatInlineTgsEmoji";
import { SettingsIcon } from "../icons/SettingsIcon";

function FoldersStripPlusIcon({ color, size }: { color: string; size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
      <Path
        d="M8 3v10M3 8h10"
        stroke={color}
        strokeWidth={1.75}
        strokeLinecap="round"
      />
    </Svg>
  );
}
import {
  scrollIndicatorThumbSpanAndOffset,
  snapScrollIndicatorCoordPx,
} from "../../scrollIndicatorPx";
import { layout, useColors, type ThemeColors } from "../../theme";
import { ScrollIndicatorDragHandle } from "../ScrollIndicatorDragHandle";
import { SmartGradientDivider } from "../smart/SmartGradientDivider";
import { CHOOSE_CURRENCY_TABLE_ROW_HEIGHT_PX } from "../swap/chooseCurrencyTableConstants";
import { MESSAGE_FONT_SIZE_PX, MESSAGE_LINE_HEIGHT_PX } from "./messageListLayout";

/** Same row height as the Choose Currency legend (`# Currency / balance / rate…`). */
const STRIP_HEIGHT_PX = CHOOSE_CURRENCY_TABLE_ROW_HEIGHT_PX;
const ITEM_GAP_PX = 16;
const ICON_SIZE_PX = 16;
const LABEL_FONT_SIZE = 15;
const LABEL_LINE_HEIGHT = 18;
const BADGE_HEIGHT_PX = MESSAGE_LINE_HEIGHT_PX;
const SCROLL_EPS = 2;
const OVERFLOW_LOCK_PX = SCROLL_EPS;
const OVERFLOW_CLEAR_MARGIN_PX = 8;
const SIDE_INSET_PX = layout.contentSideInsetPx;
const SIDE_INSET_TOTAL_PX = SIDE_INSET_PX * 2;
const FADE_W_PX = layout.authenticatedHome.leftNavStripRightFadeWidthPx;

function hairlineThicknessPx(): number {
  if (Platform.OS === "web") {
    if (typeof window !== "undefined" && window.devicePixelRatio > 0) {
      return 1 / window.devicePixelRatio;
    }
    return 1;
  }
  return PixelRatio.roundToNearestPixel(1 / PixelRatio.get());
}

function snapToPixelGrid(n: number): number {
  return snapScrollIndicatorCoordPx(n);
}

/**
 * RN-web: prefer the tightest overflow:auto node under the strip (same idea as
 * {@link AuthenticatedHomeLeftNavStrip}).
 */
function pickWebFolderStripScrollEl(
  root: Element | null,
  viewportWidthPx: number,
): HTMLElement | null {
  if (!root || typeof window === "undefined") return null;
  const candidates: HTMLElement[] = [];
  const collect = (el: Element) => {
    const h = el as HTMLElement;
    if (h.scrollWidth - h.clientWidth > 2 && h.clientWidth > 0) {
      candidates.push(h);
    }
    for (let i = 0; i < el.children.length; i++) {
      collect(el.children[i]!);
    }
  };
  collect(root);
  if (candidates.length === 0) return null;
  const viewport = Math.max(0, Math.round(viewportWidthPx));
  const matching =
    viewport > 0
      ? candidates.filter((el) => Math.abs(el.clientWidth - viewport) <= 2)
      : candidates;
  const pool = matching.length > 0 ? matching : candidates;
  pool.sort((a, b) => a.scrollWidth - b.scrollWidth);
  return pool[0] ?? null;
}

function FolderIcon({
  kind,
  iconName,
  customEmojiId,
  color,
}: {
  kind: "all" | "folder" | "edit" | "add";
  iconName?: string | null;
  customEmojiId?: string | null;
  color: string;
}): ReactNode {
  if (kind === "edit") {
    return <SettingsIcon color={color} size={ICON_SIZE_PX} />;
  }
  if (kind === "add") {
    return <FoldersStripPlusIcon color={color} size={ICON_SIZE_PX} />;
  }
  const emoji =
    kind === "all"
      ? telegramChatFolderIconEmoji("All")
      : telegramChatFolderIconEmoji(iconName);
  const customId = customEmojiId?.trim() || "";
  if (customId) {
    return (
      <MessageChatInlineTgsEmoji
        customEmojiId={customId}
        sizePx={ICON_SIZE_PX}
        fallbackText={emoji}
        preferStatic
      />
    );
  }
  return (
    <Text
      style={{
        fontSize: ICON_SIZE_PX - 1,
        lineHeight: ICON_SIZE_PX,
        width: ICON_SIZE_PX,
        height: ICON_SIZE_PX,
        textAlign: "center",
        includeFontPadding: false,
      }}
    >
      {emoji}
    </Text>
  );
}

function FolderBadge({
  label,
  colors,
}: {
  label: string;
  colors: ThemeColors;
}) {
  return (
    <View
      style={{
        height: BADGE_HEIGHT_PX,
        minWidth: BADGE_HEIGHT_PX,
        paddingHorizontal: 6,
        borderRadius: BADGE_HEIGHT_PX / 2,
        backgroundColor: colors.undercover,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        marginLeft: 6,
      }}
    >
      <Text
        numberOfLines={1}
        style={{
          fontFamily: Platform.OS === "web" ? WEB_UI_SANS_STACK : FONT_UI_SANS_REGULAR,
          fontSize: MESSAGE_FONT_SIZE_PX,
          lineHeight: MESSAGE_LINE_HEIGHT_PX,
          color: colors.primary,
          includeFontPadding: false,
        }}
      >
        {label}
      </Text>
    </View>
  );
}

type Props = {
  /** Unread counts for folder badges keyed by `"all"` or numeric folder id. */
  badgeByFolderId?: Partial<Record<string, number>>;
  /**
   * Hairline + horizontal scroller track. Default `bottom` matches the Choose
   * Currency legend: rule sits under the 40px row (not inside it).
   */
  rulePlacement?: "top" | "bottom";
};

/**
 * Telegram-style chat folders under the Feed/Messages strip.
 * Divider matches {@link SmartGradientDivider} under the currency legend
 * (hairline height, side insets, gradient opacity). Horizontal scroll thumb
 * stays inside those insets.
 */
export function MessageChatListFoldersStrip({
  badgeByFolderId,
  rulePlacement = "bottom",
}: Props) {
  const colors = useColors();
  const { t } = useAppStrings();
  const { stripItems, selectedFolderId, setSelectedFolderId } = useMessagesChatListFolders();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const stripGesturesRef = useRef<View>(null);
  const suppressPressRef = useRef(false);
  const overflowStickyRef = useRef(false);
  const maxScrollXSeenRef = useRef(0);
  const lineT = hairlineThicknessPx();
  const fadeIdLeft = useId().replace(/[^a-zA-Z0-9_-]/g, "_");
  const fadeIdRight = useId().replace(/[^a-zA-Z0-9_-]/g, "_");

  const [layoutW, setLayoutW] = useState(0);
  const [outerW, setOuterW] = useState(0);
  const [contentW, setContentW] = useState(0);
  const [intrinsicRowW, setIntrinsicRowW] = useState(0);
  const [domHScrollSpanPx, setDomHScrollSpanPx] = useState(0);
  const [scrollX, setScrollX] = useState(0);

  const onOuterLayout = useCallback((e: LayoutChangeEvent) => {
    const next = Math.round(e.nativeEvent.layout.width);
    setOuterW((current) => (current === next ? current : next));
  }, []);

  const onScrollViewLayout = useCallback((e: LayoutChangeEvent) => {
    const next = Math.round(e.nativeEvent.layout.width);
    setLayoutW((current) => (current === next ? current : next));
  }, []);

  const onContentSizeChange = useCallback((w: number) => {
    const next = Math.ceil(w);
    setContentW((current) => (current === next ? current : next));
  }, []);

  const onIntrinsicRowLayout = useCallback((e: LayoutChangeEvent) => {
    const next = Math.ceil(e.nativeEvent.layout.width);
    setIntrinsicRowW((current) => (current === next ? current : next));
  }, []);

  const syncHorizontalScrollFromNativeEvent = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const ne = e.nativeEvent;
      let x = ne.contentOffset.x;
      if (Platform.OS === "web" && typeof document !== "undefined") {
        const root =
          document.getElementById("msg-folders-strip-hscroll") ??
          document.querySelector('[data-testid="msg-folders-strip-hscroll"]') ??
          document.querySelector(".msg-folders-strip-hscroll");
        const scrollEl = pickWebFolderStripScrollEl(root, layoutW);
        if (scrollEl && typeof scrollEl.scrollLeft === "number") {
          x = Math.round(scrollEl.scrollLeft);
          const sw = Math.round(scrollEl.scrollWidth);
          if (sw > 0) {
            setDomHScrollSpanPx((prev) => (prev === sw ? prev : sw));
          }
        }
      }
      if (x > maxScrollXSeenRef.current) {
        maxScrollXSeenRef.current = x;
      }
      setScrollX(x);
    },
    [layoutW],
  );

  const scrollViewportW = layoutW > 0 ? layoutW : outerW > 0 ? outerW : 0;
  const stripContentWidthPx =
    intrinsicRowW > 0 ? SIDE_INSET_TOTAL_PX + intrinsicRowW : contentW;

  if (scrollViewportW > 0) {
    const overBy = stripContentWidthPx - scrollViewportW;
    if (stripContentWidthPx < scrollViewportW - OVERFLOW_CLEAR_MARGIN_PX) {
      overflowStickyRef.current = false;
      if (maxScrollXSeenRef.current > 0) {
        maxScrollXSeenRef.current = 0;
      }
    } else if (overBy > OVERFLOW_LOCK_PX) {
      overflowStickyRef.current = true;
    }
  }

  const fits =
    scrollViewportW > 0 &&
    stripContentWidthPx <= scrollViewportW + SCROLL_EPS &&
    !overflowStickyRef.current;

  const intrinsicScrollCapPx =
    intrinsicRowW > 0 ? SIDE_INSET_TOTAL_PX + intrinsicRowW : 0;
  const cappedContentW =
    contentW > 0 && intrinsicScrollCapPx > 0
      ? Math.min(contentW, Math.max(intrinsicScrollCapPx, stripContentWidthPx))
      : contentW;
  const cappedDomHScrollSpanPx =
    domHScrollSpanPx > 0 && intrinsicScrollCapPx > 0
      ? Math.min(domHScrollSpanPx, Math.max(intrinsicScrollCapPx, stripContentWidthPx))
      : domHScrollSpanPx;
  const rawMeasuredScrollSpanPx = Math.max(
    cappedContentW > 0 ? cappedContentW : 0,
    stripContentWidthPx,
    cappedDomHScrollSpanPx > 0 ? cappedDomHScrollSpanPx : 0,
  );
  const theoryMaxScrollOffsetPx = Math.max(0, rawMeasuredScrollSpanPx - scrollViewportW);
  const clampedMaxSeenScrollX = Math.min(maxScrollXSeenRef.current, theoryMaxScrollOffsetPx);
  const scrollSpanInferredFromObservedOffsetPx =
    scrollViewportW > 0 ? scrollViewportW + clampedMaxSeenScrollX : 0;
  const scrollContentSpanPx =
    !fits && scrollViewportW > 0
      ? Math.max(rawMeasuredScrollSpanPx, scrollSpanInferredFromObservedOffsetPx)
      : 0;

  const scrollRange = Math.max(0, scrollContentSpanPx - scrollViewportW);
  const fullStripWidth = Math.max(
    0,
    outerW > 0 && layoutW > 0
      ? Math.max(outerW, layoutW)
      : outerW > 0
        ? outerW
        : scrollViewportW,
  );
  /** Thumb travels only on the padded legend rule, not into the side insets. */
  const scrollTrackWidth = Math.max(0, fullStripWidth - SIDE_INSET_TOTAL_PX);
  const showScrollbar =
    !fits && scrollRange > 0 && scrollViewportW > 0 && scrollTrackWidth > 0;
  const scrollEnabled = !fits && scrollRange > 0;

  const scrollContentContainerStyle = useMemo(
    (): ViewStyle => ({
      paddingHorizontal: SIDE_INSET_PX,
      flexGrow: fits ? 1 : 0,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: fits ? "center" : "flex-start",
      minWidth: fits && scrollViewportW > 0 ? scrollViewportW : undefined,
      minHeight: STRIP_HEIGHT_PX,
    }),
    [fits, scrollViewportW],
  );

  const pickStripScrollEl = useCallback(
    (root: HTMLElement) => pickWebFolderStripScrollEl(root, layoutW),
    [layoutW],
  );
  const { grabbing } = useWebHorizontalStripGestures({
    rootRef: stripGesturesRef,
    overflows: scrollEnabled,
    pickScrollEl: pickStripScrollEl,
    onScrollX: setScrollX,
    suppressPressRef,
  });

  const { thumbSpan: thumbW, thumbOffset: thumbLeft } = scrollIndicatorThumbSpanAndOffset(
    scrollTrackWidth,
    scrollViewportW,
    scrollContentSpanPx,
    Math.max(0, Math.min(scrollX, scrollRange)),
    scrollRange,
  );
  const thumbSnapLeft = snapToPixelGrid(thumbLeft);
  const thumbSnapW = Math.max(1, snapToPixelGrid(thumbW));
  const thumbVisualH = lineT;

  const scrollToX = useCallback(
    (x: number) => {
      const clamped = Math.max(0, Math.min(x, scrollRange));
      scrollRef.current?.scrollTo({ x: clamped, animated: false });
      if (Platform.OS === "web" && typeof document !== "undefined") {
        const root =
          document.getElementById("msg-folders-strip-hscroll") ??
          document.querySelector('[data-testid="msg-folders-strip-hscroll"]') ??
          document.querySelector(".msg-folders-strip-hscroll");
        const scrollEl = pickWebFolderStripScrollEl(root, layoutW);
        if (scrollEl) {
          scrollEl.scrollLeft = clamped;
        }
      }
      if (clamped > maxScrollXSeenRef.current) {
        maxScrollXSeenRef.current = clamped;
      }
      setScrollX(clamped);
    },
    [layoutW, scrollRange],
  );

  const thumbGradientId = `folders-scroll-thumb-${fadeIdLeft}`;
  const showFolderScrollThumb =
    showScrollbar && thumbW > 0 && scrollTrackWidth > 0 && thumbVisualH > 0;

  const fadeW = FADE_W_PX > 0 && scrollEnabled ? FADE_W_PX : 0;

  if (stripItems.length === 0) return null;

  const dividerRow = (
    <View
      style={{
        position: "relative",
        width: "100%",
        alignSelf: "stretch",
        height: lineT,
      }}
    >
      <SmartGradientDivider
        bleedPastContentInset={false}
        horizontalPaddingPx={SIDE_INSET_PX}
      />
      {showFolderScrollThumb ? (
        <View
          pointerEvents="box-none"
          collapsable={false}
          style={{
            position: "absolute",
            left: SIDE_INSET_PX,
            right: SIDE_INSET_PX,
            bottom: 0,
            height: thumbVisualH,
            zIndex: 1,
            overflow: "visible",
          }}
        >
          <ScrollIndicatorDragHandle
            axis="horizontal"
            trackSpan={scrollTrackWidth}
            thumbSpan={thumbSnapW}
            thumbOffset={thumbSnapLeft}
            scrollRange={scrollRange}
            onScrollTo={scrollToX}
            crossAxisVisualSpan={thumbVisualH}
          >
            {/*
              Window into a full-track white 0→100→0 opacity curve — same stops as
              SmartGradientDivider — so the thumb fades with the grey rule under it.
            */}
            <View
              pointerEvents="none"
              collapsable={false}
              style={{
                width: thumbSnapW,
                height: thumbVisualH,
                overflow: "hidden",
                ...(Platform.OS === "web"
                  ? ({ willChange: "transform" } as ViewStyle)
                  : null),
              }}
            >
              <View
                style={{
                  position: "absolute",
                  left: -thumbSnapLeft,
                  top: 0,
                  width: scrollTrackWidth,
                  height: thumbVisualH,
                }}
              >
                <Svg
                  width={scrollTrackWidth}
                  height={thumbVisualH}
                  viewBox={`0 0 ${scrollTrackWidth} ${thumbVisualH}`}
                >
                  <Defs>
                    <SvgLinearGradient id={thumbGradientId} x1="0%" y1="0" x2="100%" y2="0">
                      <Stop offset="0%" stopColor="#FFFFFF" stopOpacity={0} />
                      <Stop offset="50%" stopColor="#FFFFFF" stopOpacity={1} />
                      <Stop offset="100%" stopColor="#FFFFFF" stopOpacity={0} />
                    </SvgLinearGradient>
                  </Defs>
                  <SvgRect
                    x={0}
                    y={0}
                    width={scrollTrackWidth}
                    height={thumbVisualH}
                    fill={`url(#${thumbGradientId})`}
                  />
                </Svg>
              </View>
            </View>
          </ScrollIndicatorDragHandle>
        </View>
      ) : null}
    </View>
  );

  return (
    <View
      ref={stripGesturesRef}
      onLayout={onOuterLayout}
      style={{
        width: "100%",
        backgroundColor: colors.background,
        position: "relative",
        ...(Platform.OS === "web"
          ? ({
              cursor: grabbing ? "grabbing" : scrollEnabled ? "grab" : "default",
              touchAction: scrollEnabled ? "pan-x" : "auto",
            } as object)
          : null),
      }}
    >
      {rulePlacement === "top" ? dividerRow : null}
      <View
        style={{
          width: "100%",
          height: STRIP_HEIGHT_PX,
          position: "relative",
        }}
      >
      <ScrollView
        ref={scrollRef}
        horizontal
        nativeID="msg-folders-strip-hscroll"
        testID="msg-folders-strip-hscroll"
        {...(Platform.OS === "web"
          ? ({ className: "msg-folders-strip-hscroll" } as unknown as Record<string, string>)
          : {})}
        showsHorizontalScrollIndicator={false}
        scrollEnabled={scrollEnabled}
        style={{ width: "100%", height: STRIP_HEIGHT_PX, zIndex: 0 }}
        contentContainerStyle={scrollContentContainerStyle}
        onScroll={syncHorizontalScrollFromNativeEvent}
        scrollEventThrottle={16}
        onLayout={onScrollViewLayout}
        onContentSizeChange={onContentSizeChange}
      >
        <View
          collapsable={false}
          onLayout={onIntrinsicRowLayout}
          style={{
            flexDirection: "row",
            alignItems: "center",
            flexGrow: 0,
            flexShrink: 0,
            height: STRIP_HEIGHT_PX,
          }}
        >
          {stripItems.map((item, index) => {
            const isAction = item.kind === "edit" || item.kind === "add";
            const active = !isAction && item.id === selectedFolderId;
            const tint = active ? colors.primary : colors.secondary;
            const title =
              item.kind === "edit"
                ? t("messages.folders.editFolders")
                : item.kind === "add"
                  ? t("messages.folders.addFolders")
                  : item.title;
            const badgeKey = String(item.id);
            const badgeCount = isAction ? undefined : badgeByFolderId?.[badgeKey];
            const badgeLabel =
              typeof badgeCount === "number" && badgeCount > 0
                ? badgeCount > 999
                  ? "999+"
                  : String(badgeCount)
                : "";
            return (
              <Pressable
                key={`${item.kind}:${item.id}`}
                accessibilityRole="button"
                accessibilityState={isAction ? undefined : { selected: active }}
                accessibilityLabel={badgeLabel ? `${title}, ${badgeLabel}` : title}
                onPress={() => {
                  if (suppressPressRef.current) return;
                  if (isAction) {
                    requestOpenMessengerSettings();
                    return;
                  }
                  setSelectedFolderId(item.id);
                }}
                style={{
                  marginRight: index < stripItems.length - 1 ? ITEM_GAP_PX : 0,
                  flexDirection: "row",
                  alignItems: "center",
                  height: STRIP_HEIGHT_PX,
                }}
              >
                <View style={{ marginRight: 6 }}>
                  <FolderIcon
                    kind={item.kind}
                    iconName={item.kind === "folder" ? item.iconName : "All"}
                    customEmojiId={item.kind === "folder" ? item.customEmojiId : null}
                    color={tint}
                  />
                </View>
                <Text
                  numberOfLines={1}
                  style={{
                    fontFamily: Platform.OS === "web"
                      ? WEB_UI_SANS_STACK
                      : active
                        ? FONT_UI_SANS_SEMIBOLD
                        : FONT_UI_SANS_REGULAR,
                    fontSize: LABEL_FONT_SIZE,
                    lineHeight: LABEL_LINE_HEIGHT,
                    fontWeight: active ? "600" : "400",
                    color: tint,
                    includeFontPadding: false,
                  }}
                >
                  {title}
                </Text>
                {badgeLabel ? <FolderBadge label={badgeLabel} colors={colors} /> : null}
              </Pressable>
            );
          })}
        </View>
      </ScrollView>

      {fadeW > 0 ? (
        <>
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: fadeW,
              height: STRIP_HEIGHT_PX,
              zIndex: 2,
            }}
          >
            <Svg width={fadeW} height={STRIP_HEIGHT_PX} viewBox={`0 0 ${fadeW} ${STRIP_HEIGHT_PX}`}>
              <Defs>
                <SvgLinearGradient id={fadeIdLeft} x1="0%" y1="0" x2="100%" y2="0">
                  <Stop offset="0%" stopColor={colors.background} stopOpacity={1} />
                  <Stop offset="100%" stopColor={colors.background} stopOpacity={0} />
                </SvgLinearGradient>
              </Defs>
              <SvgRect x={0} y={0} width={fadeW} height={STRIP_HEIGHT_PX} fill={`url(#${fadeIdLeft})`} />
            </Svg>
          </View>
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              right: 0,
              top: 0,
              width: fadeW,
              height: STRIP_HEIGHT_PX,
              zIndex: 2,
            }}
          >
            <Svg width={fadeW} height={STRIP_HEIGHT_PX} viewBox={`0 0 ${fadeW} ${STRIP_HEIGHT_PX}`}>
              <Defs>
                <SvgLinearGradient id={fadeIdRight} x1="0%" y1="0" x2="100%" y2="0">
                  <Stop offset="0%" stopColor={colors.background} stopOpacity={0} />
                  <Stop offset="100%" stopColor={colors.background} stopOpacity={1} />
                </SvgLinearGradient>
              </Defs>
              <SvgRect x={0} y={0} width={fadeW} height={STRIP_HEIGHT_PX} fill={`url(#${fadeIdRight})`} />
            </Svg>
          </View>
        </>
      ) : null}
      </View>
      {rulePlacement === "bottom" ? dividerRow : null}
    </View>
  );
}
