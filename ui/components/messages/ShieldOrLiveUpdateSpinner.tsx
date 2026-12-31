import { ActivityIndicator, View } from "react-native";
import { ShieldIcon } from "../icons/ShieldIcon";
import { useChatListLiveUpdateStalled } from "../../telegram/useChatListLiveUpdateStalled";

type Props = {
  powerColor: string;
  spinnerColor: string;
  width?: number;
  height?: number;
};

/** Shield while chat-list live updates are healthy; spinner when they stall. */
export function ShieldOrLiveUpdateSpinner({
  powerColor,
  spinnerColor,
  width = 20,
  height = 22,
}: Props) {
  const stalled = useChatListLiveUpdateStalled();
  if (stalled) {
    return (
      <View
        style={{
          width,
          height,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <ActivityIndicator size="small" color={spinnerColor} />
      </View>
    );
  }
  return <ShieldIcon powerColor={powerColor} width={width} height={height} />;
}
