import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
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
import Svg, { Circle, Path, Rect as SvgRect } from "react-native-svg";

import { useAppStrings } from "../../../locales/AppStringsContext";
import type { AppStringKey } from "../../../locales/appStrings";
import { FONT_UI_SANS_REGULAR, WEB_UI_SANS_STACK } from "../../fonts";
import { useWebHorizontalStripGestures } from "../../hooks/useWebHorizontalStripGestures";
import {
  scrollIndicatorThumbSpanAndOffset,
  snapScrollIndicatorCoordPx,
} from "../../scrollIndicatorPx";
import { layout, useColors, type ThemeColors } from "../../theme";
import { ScrollIndicatorDragHandle } from "../ScrollIndicatorDragHandle";
import {
  CHAT_LIST_FOLDER_ORDER,
  useMessagesChatListFolders,
  type ChatListFolderId,
} from "../../messages/MessagesChatListFoldersContext";
import { MESSAGE_FONT_SIZE_PX, MESSAGE_LINE_HEIGHT_PX } from "./messageListLayout";

const STRIP_HEIGHT_PX = 40;
const ITEM_GAP_PX = 16;
const ICON_SIZE_PX = 16;
const LABEL_FONT_SIZE = 15;
const LABEL_LINE_HEIGHT = 18;
const UNDERLINE_HEIGHT_PX = 2;
const BADGE_HEIGHT_PX = MESSAGE_LINE_HEIGHT_PX;
const SCROLL_EPS = 2;
const OVERFLOW_LOCK_PX = SCROLL_EPS;
const OVERFLOW_CLEAR_MARGIN_PX = 8;
const SIDE_INSET_PX = layout.contentSideInsetPx;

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

function pickWebFolderStripScrollEl(root: Element | null): HTMLElement | null {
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
  candidates.sort((a, b) => a.scrollWidth - b.scrollWidth);
  return candidates[0] ?? null;
}

function FolderIcon({
  id,
  color,
}: {
  id: ChatListFolderId;
  color: string;
}): ReactNode {
  const s = ICON_SIZE_PX;
  switch (id) {
    case "work":
      return (
        <Svg width={s} height={s} viewBox="0 0 16 16">
          <Circle cx={8} cy={8} r={7} stroke={color} strokeWidth={1.25} fill="none" />
          <Path
            d="M5.4 11V5.2h1.55c1.55 0 2.45.82 2.45 2.05 0 1.28-.95 2.1-2.5 2.1H6.75V11H5.4zm1.35-5.55v2.85h.22c.88 0 1.4-.48 1.4-1.4 0-.9-.5-1.45-1.38-1.45H6.75z"
            fill={color}
          />
        </Svg>
      );
    case "all":
      return (
        <Svg width={s} height={s} viewBox="0 0 16 16">
          <Path
            d="M2.5 3.5h7.2c.55 0 1 .45 1 1v4.2c0 .55-.45 1-1 1H5.2L3 12.2V9.7H2.5c-.55 0-1-.45-1-1V4.5c0-.55.45-1 1-1z"
            fill={color}
          />
          <Path
            d="M6.8 2h6.2c.55 0 1 .45 1 1v4c0 .55-.45 1-1 1h-.4v1.7L10.8 8H9"
            stroke={color}
            strokeWidth={1.15}
            fill="none"
          />
        </Svg>
      );
    case "unread":
      return (
        <Svg width={s} height={s} viewBox="0 0 16 16">
          <Path
            d="M8 2.5c1.35 0 2.45 1 2.6 2.3.9.3 1.55 1.15 1.55 2.15v.2c.65.35 1.1 1.05 1.1 1.85 0 1.15-.95 2.1-2.15 2.1H4.9c-1.2 0-2.15-.95-2.15-2.1 0-.8.45-1.5 1.1-1.85v-.2c0-1 .65-1.85 1.55-2.15C5.55 3.5 6.65 2.5 8 2.5z"
            stroke={color}
            strokeWidth={1.2}
            fill="none"
          />
          <Circle cx={5.7} cy={8.1} r={0.75} fill={color} />
          <Circle cx={8} cy={8.1} r={0.75} fill={color} />
          <Circle cx={10.3} cy={8.1} r={0.75} fill={color} />
        </Svg>
      );
    case "voice":
      return (
        <Svg width={s} height={s} viewBox="0 0 16 16">
          <Path
            d="M8 2.5c1.1 0 2 .9 2 2v3c0 1.1-.9 2-2 2s-2-.9-2-2v-3c0-1.1.9-2 2-2z"
            fill={color}
          />
          <Path
            d="M4.2 7.2v.6c0 2 1.6 3.6 3.6 3.8V13.5H6.2v1h3.6v-1H8.2v-1.9c2-.2 3.6-1.8 3.6-3.8v-.6H10.6v.6c0 1.45-1.15 2.6-2.6 2.6S5.4 9.25 5.4 7.8v-.6H4.2z"
            fill={color}
          />
        </Svg>
      );
    case "bots":
      return (
        <Svg width={s} height={s} viewBox="0 0 16 16">
          <SvgRect x={3} y={4.5} width={10} height={8} rx={2} stroke={color} strokeWidth={1.2} fill="none" />
          <Path d="M8 2.5v2" stroke={color} strokeWidth={1.4} strokeLinecap="round" />
          <Circle cx={5.8} cy={8} r={1} fill={color} />
          <Circle cx={10.2} cy={8} r={1} fill={color} />
        </Svg>
      );
    case "channels":
    default:
      return (
        <Svg width={s} height={s} viewBox="0 0 16 16">
          <Path
            d="M3 4.5h10v1.2H3V4.5zm0 3h10v1.2H3V7.5zm0 3h7v1.2H3V10.5z"
            fill={color}
          />
        </Svg>
      );
  }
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

const FOLDER_TITLE_KEY: Record<ChatListFolderId, AppStringKey> = {
  work: "messages.folders.work",
  all: "messages.folders.all",
  unread: "messages.folders.unread",
  voice: "messages.folders.voice",
  bots: "messages.folders.bots",
  channels: "messages.folders.channels",
};

type Props = {
  /** Unread counts for folder badges (omit → no badge). */
  badgeByFolderId?: Partial<Record<ChatListFolderId, number>>;
};

/**
 * Telegram-style chat folders above the search row.
 * Top hairline hosts the horizontal scroll thumb when the strip overflows.
 */
export function MessageChatListFoldersStrip({ badgeByFolderId }: Props) {
  const colors = useColors();
  const { t } = useAppStrings();
  const { selectedFolderId, setSelectedFolderId } = useMessagesChatListFolders();
  const scrollRef = useRef<ScrollView>(null);
  const rootRef = useRef<View>(null);
  const suppressPressRef = useRef(false);
  const overflowStickyRef = useRef(false);
  const lineT = hairlineThicknessPx();

  const [viewportW, setViewportW] = useState(0);
  const [contentW, setContentW] = useState(0);
  const [scrollX, setScrollX] = useState(0);
  const [intrinsicRowW, setIntrinsicRowW] = useState(0);

  const onRootLayout = useCallback((e: LayoutChangeEvent) => {
    const next = Math.ceil(e.nativeEvent.layout.width);
    setViewportW((current) => (current === next ? current : next));
  }, []);

  const onContentSizeChange = useCallback((w: number) => {
    const next = Math.ceil(w);
    setContentW((current) => (current === next ? current : next));
  }, []);

  const onIntrinsicRowLayout = useCallback((e: LayoutChangeEvent) => {
    const next = Math.ceil(e.nativeEvent.layout.width);
    setIntrinsicRowW((current) => (current === next ? current : next));
  }, []);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const x = e.nativeEvent.contentOffset.x;
    setScrollX(x);
  }, []);

  const stripContentW = Math.max(contentW, intrinsicRowW);
  const overflowPx = stripContentW - viewportW;
  if (overflowPx > OVERFLOW_LOCK_PX) {
    overflowStickyRef.current = true;
  } else if (overflowPx < -OVERFLOW_CLEAR_MARGIN_PX) {
    overflowStickyRef.current = false;
  }
  const overflows = overflowStickyRef.current || overflowPx > SCROLL_EPS;
  const scrollEnabled = overflows;
  const scrollRange = Math.max(0, stripContentW - viewportW);
  const scrollTrackWidth = Math.max(0, viewportW);
  const { thumbSpan, thumbOffset } = scrollIndicatorThumbSpanAndOffset(
    scrollTrackWidth,
    scrollRange,
    scrollX,
  );
  const thumbSnapW = Math.max(1, snapToPixelGrid(thumbSpan));
  const thumbSnapLeft = snapToPixelGrid(thumbOffset);
  const showScrollThumb = overflows && thumbSpan > 0 && scrollTrackWidth > 0;

  const scrollToX = useCallback(
    (x: number) => {
      const clamped = Math.max(0, Math.min(scrollRange, x));
      scrollRef.current?.scrollTo({ x: clamped, animated: false });
      setScrollX(clamped);
    },
    [scrollRange],
  );

  useWebHorizontalStripGestures({
    rootRef,
    overflows: scrollEnabled,
    pickScrollEl: (root) => pickWebFolderStripScrollEl(root),
    onScrollX: setScrollX,
    suppressPressRef,
  });

  const topRuleStyle = useMemo((): ViewStyle => {
    return {
      position: "absolute",
      left: 0,
      right: 0,
      top: 0,
      height: lineT,
      backgroundColor: colors.highlight,
      zIndex: 3,
    };
  }, [colors.highlight, lineT]);

  const thumbFillStyle = useMemo((): ViewStyle | null => {
    if (!showScrollThumb) return null;
    return {
      width: thumbSnapW,
      height: lineT,
      backgroundColor: colors.scrollIndicator,
    };
  }, [showScrollThumb, thumbSnapW, lineT, colors.scrollIndicator]);

  return (
    <View
      ref={rootRef}
      onLayout={onRootLayout}
      style={{
        width: "100%",
        height: STRIP_HEIGHT_PX,
        backgroundColor: colors.background,
        position: "relative",
        ...(Platform.OS === "web"
          ? ({
              cursor: scrollEnabled ? "grab" : "default",
              touchAction: scrollEnabled ? "pan-x" : "auto",
            } as object)
          : null),
      }}
    >
      <View pointerEvents="box-none" collapsable={false} style={topRuleStyle}>
        {thumbFillStyle ? (
          <ScrollIndicatorDragHandle
            axis="horizontal"
            trackSpan={scrollTrackWidth}
            thumbSpan={thumbSnapW}
            thumbOffset={thumbSnapLeft}
            scrollRange={scrollRange}
            onScrollTo={scrollToX}
            crossAxisVisualSpan={lineT}
          >
            <View pointerEvents="none" collapsable={false} style={thumbFillStyle} />
          </ScrollIndicatorDragHandle>
        ) : null}
      </View>

      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        scrollEnabled={scrollEnabled}
        style={{
          width: "100%",
          height: STRIP_HEIGHT_PX,
          marginTop: 0,
        }}
        contentContainerStyle={{
          paddingHorizontal: SIDE_INSET_PX,
          alignItems: "center",
          minHeight: STRIP_HEIGHT_PX,
        }}
        onScroll={onScroll}
        scrollEventThrottle={16}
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
          {CHAT_LIST_FOLDER_ORDER.map((folderId, index) => {
            const active = folderId === selectedFolderId;
            const tint = active ? colors.primary : colors.secondary;
            const title = t(FOLDER_TITLE_KEY[folderId]);
            const badgeCount = badgeByFolderId?.[folderId];
            const badgeLabel =
              typeof badgeCount === "number" && badgeCount > 0
                ? badgeCount > 999
                  ? "999+"
                  : String(badgeCount)
                : "";
            return (
              <Pressable
                key={folderId}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={badgeLabel ? `${title}, ${badgeLabel}` : title}
                onPress={() => {
                  if (suppressPressRef.current) return;
                  setSelectedFolderId(folderId);
                }}
                style={{
                  marginRight: index < CHAT_LIST_FOLDER_ORDER.length - 1 ? ITEM_GAP_PX : 0,
                  flexDirection: "row",
                  alignItems: "center",
                  height: STRIP_HEIGHT_PX,
                  paddingBottom: UNDERLINE_HEIGHT_PX,
                  borderBottomWidth: active ? UNDERLINE_HEIGHT_PX : 0,
                  borderBottomColor: active ? colors.primary : "transparent",
                }}
              >
                <View style={{ marginRight: 6 }}>
                  <FolderIcon id={folderId} color={tint} />
                </View>
                <Text
                  numberOfLines={1}
                  style={{
                    fontFamily: Platform.OS === "web" ? WEB_UI_SANS_STACK : FONT_UI_SANS_REGULAR,
                    fontSize: LABEL_FONT_SIZE,
                    lineHeight: LABEL_LINE_HEIGHT,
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
    </View>
  );
}
