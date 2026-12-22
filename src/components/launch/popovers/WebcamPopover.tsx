import type { ReactElement, ReactNode } from "react";
import {
	Eye,
	EyeSlash as EyeOff,
	VideoCamera as Video,
	VideoCameraSlash as VideoOff,
} from "@/components/ui/icons";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import type { HudMenuItem } from "@/lib/hudMenu";
import type { WebcamShape } from "../../video-editor/types";
import { getWebcamClipPath } from "../../video-editor/webcamOverlay";
import { WebcamUnavailable } from "../WebcamUnavailable";
import { HudMenu } from "./HudMenu";
import { useLaunchPopoverCoordinator } from "./LaunchPopoverCoordinator";
import type { DeviceOption } from "./launchPopoverTypes";

const POPOVER_ID = "webcam";
const WEBCAM_OFF_ID = "webcam-off";
const FLOATING_PREVIEW_ID = "floating-preview";
const CAMERA_SETTINGS_ID = "camera-settings";
const CAMERA_DEVICE_PREFIX = "camera:";

export function WebcamPopover({
	trigger,
	disabled,
	cameraPermission,
	webcamEnabled,
	onDisableWebcam,
	canToggleFloatingPreview,
	showFloatingWebcamPreview,
	onToggleFloatingPreview,
	showWebcamControls,
	previewError,
	roundness,
	shape,
	setWebcamPreviewNode,
	videoDevices,
	webcamDeviceId,
	selectedVideoDeviceId,
	onSelectVideoDevice,
}: {
	trigger: ReactElement;
	disabled?: boolean;
	cameraPermission: string;
	webcamEnabled: boolean;
	onDisableWebcam: () => void;
	canToggleFloatingPreview: boolean;
	showFloatingWebcamPreview: boolean;
	onToggleFloatingPreview: () => void;
	showWebcamControls: boolean;
	previewError: string | null;
	roundness: number;
	shape?: WebcamShape;
	setWebcamPreviewNode: (node: HTMLVideoElement | null) => void;
	videoDevices: DeviceOption[];
	webcamDeviceId?: string;
	selectedVideoDeviceId?: string;
	onSelectVideoDevice: (deviceId: string) => void;
}) {
	const t = useScopedT("launch");
	const { t: appT } = useI18n();
	const { isOpen, requestOpen, requestClose } = useLaunchPopoverCoordinator();
	const open = isOpen(POPOVER_ID);
	const cameraAllowed = cameraPermission === "granted";
	const cameraState = t(webcamEnabled ? "recording.on" : "recording.off");
	const tooltip = t("recording.settingValue", "{{setting}}: {{value}}", {
		setting: t("recording.cameraSettings", "Camera settings"),
		value: cameraState,
	});

	const isSelectedDevice = (deviceId: string) =>
		webcamEnabled && (webcamDeviceId === deviceId || selectedVideoDeviceId === deviceId);
	const items: HudMenuItem[] = [{ kind: "heading", label: t("recording.webcam") }];
	if (webcamEnabled) {
		items.push({ kind: "action", id: WEBCAM_OFF_ID, label: t("recording.turnOffWebcam") });
		if (canToggleFloatingPreview) {
			items.push({
				kind: "check",
				id: FLOATING_PREVIEW_ID,
				label: t("recording.showFloatingWebcamPreview"),
				checked: showFloatingWebcamPreview,
			});
		}
	}
	if (cameraAllowed && !webcamEnabled) {
		items.push({ kind: "heading", label: t("recording.selectWebcamToEnable") });
	}
	if (cameraAllowed) {
		if (items.length > 1) items.push({ kind: "separator" });
		for (const device of videoDevices) {
			items.push({
				kind: "check",
				id: `${CAMERA_DEVICE_PREFIX}${device.deviceId}`,
				label: device.label,
				checked: isSelectedDevice(device.deviceId),
			});
		}
		if (videoDevices.length === 0) {
			items.push({ kind: "heading", label: t("recording.noWebcamsFound") });
		}
	}
	if (cameraPermission === "checking") {
		items.push({ kind: "heading", label: appT("settings.permissions.checking") });
	}
	if (!cameraAllowed && cameraPermission !== "checking") {
		items.push({
			kind: "action",
			id: CAMERA_SETTINGS_ID,
			label: appT("settings.permissions.openSystemSettings"),
		});
	}
	const icons: Record<string, ReactNode> = {
		[WEBCAM_OFF_ID]: <VideoOff size={16} />,
		[FLOATING_PREVIEW_ID]: showFloatingWebcamPreview ? <EyeOff size={16} /> : <Eye size={16} />,
		[CAMERA_SETTINGS_ID]: <VideoOff size={16} />,
		...Object.fromEntries(
			videoDevices.map((device) => [
				`${CAMERA_DEVICE_PREFIX}${device.deviceId}`,
				isSelectedDevice(device.deviceId) ? (
					<Video key={device.deviceId} size={16} />
				) : (
					<VideoOff key={device.deviceId} size={16} />
				),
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
			// Permission and the camera list load when the menu opens.
			ready={cameraPermission !== "checking" && (!cameraAllowed || videoDevices.length > 0)}
			disabled={disabled}
			onSelect={(id) => {
				if (id === WEBCAM_OFF_ID) {
					onDisableWebcam();
				} else if (id === FLOATING_PREVIEW_ID) {
					onToggleFloatingPreview();
				} else if (id === CAMERA_SETTINGS_ID) {
					void window.electronAPI.openMediaPermissionPreferences("camera");
				} else if (id.startsWith(CAMERA_DEVICE_PREFIX)) {
					const deviceId = id.slice(CAMERA_DEVICE_PREFIX.length);
					if (videoDevices.some((device) => device.deviceId === deviceId)) {
						onSelectVideoDevice(deviceId);
					}
				}
			}}
			align="center"
			label={t("recording.cameraSettings", "Camera settings")}
			tooltip={tooltip}
			description={cameraState}
			companion={
				showWebcamControls ? (
					previewError ? (
						<WebcamUnavailable error={previewError} />
					) : (
						<div className="relative h-20 w-20">
							<video
								ref={setWebcamPreviewNode}
								className="h-full w-full object-cover bg-[var(--launch-hover)]"
								muted
								playsInline
								style={{
									transform: "scaleX(-1)",
									clipPath: getWebcamClipPath(roundness, 80, 80, shape),
								}}
							/>
						</div>
					)
				) : null
			}
		/>
	);
}
