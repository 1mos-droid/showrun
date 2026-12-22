import type { ReactElement, ReactNode } from "react";
import { AudioLevelMeter } from "@/components/ui/audio-level-meter";
import {
	MicrophoneIcon,
	MicrophoneSlashIcon,
	SpeakerHighIcon,
	SpeakerXIcon,
} from "@/components/ui/icons";
import { useScopedT } from "@/contexts/I18nContext";
import { useAudioLevelMeter } from "@/hooks/useAudioLevelMeter";
import type { HudMenuItem } from "@/lib/hudMenu";
import { HudMenu } from "./HudMenu";
import { useLaunchPopoverCoordinator } from "./LaunchPopoverCoordinator";
import type { DeviceOption } from "./launchPopoverTypes";

const POPOVER_ID = "mic";
const SYSTEM_AUDIO_ID = "system-audio";
const MIC_OFF_ID = "mic-off";
const MIC_DEVICE_PREFIX = "mic:";

export function MicPopover({
	trigger,
	disabled,
	systemAudioEnabled,
	onToggleSystemAudio,
	microphoneEnabled,
	onDisableMicrophone,
	devices,
	microphoneDeviceId,
	selectedDeviceId,
	onSelectDevice,
}: {
	trigger: ReactElement;
	disabled?: boolean;
	systemAudioEnabled: boolean;
	onToggleSystemAudio: () => void;
	microphoneEnabled: boolean;
	onDisableMicrophone: () => void;
	devices: DeviceOption[];
	microphoneDeviceId?: string;
	selectedDeviceId?: string;
	onSelectDevice: (deviceId: string) => void;
}) {
	const t = useScopedT("launch");
	const { isOpen, requestOpen, requestClose } = useLaunchPopoverCoordinator();
	const open = isOpen(POPOVER_ID);
	const activeSources = [
		microphoneEnabled ? t("recording.microphone") : null,
		systemAudioEnabled ? t("recording.systemAudio") : null,
	].filter((source): source is string => source !== null);
	const tooltip = t("recording.settingValue", "{{setting}}: {{value}}", {
		setting: t("recording.audioSettings", "Audio settings"),
		value: activeSources.length > 0 ? activeSources.join(", ") : t("recording.off"),
	});
	const describeSource = (setting: string, enabled: boolean) =>
		t("recording.settingValue", "{{setting}}: {{value}}", {
			setting,
			value: t(enabled ? "recording.on" : "recording.off"),
		});
	const description = [
		describeSource(t("recording.microphone"), microphoneEnabled),
		describeSource(t("recording.systemAudio"), systemAudioEnabled),
	].join(". ");

	const activeDeviceId = microphoneDeviceId ?? selectedDeviceId;
	const items: HudMenuItem[] = [
		{
			kind: "check",
			id: SYSTEM_AUDIO_ID,
			label: t("recording.systemAudio"),
			checked: systemAudioEnabled,
		},
		{ kind: "separator" },
		{ kind: "heading", label: t("recording.microphone") },
		microphoneEnabled
			? { kind: "action", id: MIC_OFF_ID, label: t("recording.turnOffMicrophone") }
			: { kind: "heading", label: t("recording.selectMicToEnable") },
		...devices.map(
			(device): HudMenuItem => ({
				kind: "check",
				id: `${MIC_DEVICE_PREFIX}${device.deviceId}`,
				label: device.label,
				checked:
					microphoneEnabled &&
					(microphoneDeviceId === device.deviceId ||
						selectedDeviceId === device.deviceId),
			}),
		),
		...(devices.length === 0
			? [{ kind: "heading", label: t("recording.noMicrophonesFound") } as HudMenuItem]
			: []),
	];
	const icons: Record<string, ReactNode> = {
		[SYSTEM_AUDIO_ID]: systemAudioEnabled ? (
			<SpeakerHighIcon size={16} />
		) : (
			<SpeakerXIcon size={16} />
		),
		[MIC_OFF_ID]: <MicrophoneSlashIcon size={16} />,
		...Object.fromEntries(
			devices.map((device) => [
				`${MIC_DEVICE_PREFIX}${device.deviceId}`,
				<MicrophoneIcon key={device.deviceId} size={16} />,
			]),
		),
	};

	return (
		<HudMenu
			open={open}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) {
					requestClose(POPOVER_ID);
					return;
				}
				if (disabled) {
					return;
				}
				requestOpen(POPOVER_ID);
			}}
			trigger={trigger}
			items={items}
			icons={icons}
			// Devices load when the menu opens; show the menu once they arrive.
			ready={devices.length > 0}
			disabled={disabled}
			onSelect={(id) => {
				if (id === SYSTEM_AUDIO_ID) {
					onToggleSystemAudio();
				} else if (id === MIC_OFF_ID) {
					onDisableMicrophone();
				} else if (id.startsWith(MIC_DEVICE_PREFIX)) {
					const deviceId = id.slice(MIC_DEVICE_PREFIX.length);
					if (devices.some((device) => device.deviceId === deviceId)) {
						onSelectDevice(deviceId);
					}
				}
			}}
			align="start"
			label={t("recording.audioSettings", "Audio settings")}
			tooltip={tooltip}
			description={description}
			companion={
				microphoneEnabled ? (
					<MicLevelCompanion
						label={t("recording.microphone")}
						deviceId={activeDeviceId === "default" ? undefined : activeDeviceId}
					/>
				) : null
			}
		/>
	);
}

/** Live level of the selected microphone, shown beside the native menu. */
function MicLevelCompanion({ label, deviceId }: { label: string; deviceId?: string }) {
	const { level } = useAudioLevelMeter({ enabled: true, deviceId });
	return (
		<>
			<span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--launch-label)]">
				{label}
			</span>
			<AudioLevelMeter level={level} className="w-28" />
		</>
	);
}
