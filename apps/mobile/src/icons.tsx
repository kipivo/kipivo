import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react-native";

export type MobileIconData = IconSvgElement;

export function MobileIcon({
  icon,
  size = 20,
  color,
  strokeWidth = 1.75,
}: {
  icon: MobileIconData;
  size?: number;
  color: string;
  strokeWidth?: number;
}) {
  return (
    <HugeiconsIcon
      icon={icon}
      size={size}
      color={color}
      strokeWidth={strokeWidth}
      accessible={false}
    />
  );
}
