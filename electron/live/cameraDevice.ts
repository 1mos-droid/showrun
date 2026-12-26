import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Linux has a module, v4l2loopback, that makes cameras which a program can feed.
// Showrun looks for one and says how to get it, but never installs or loads it.

export const CAMERA_NAME = "Showrun Camera";
const MODULE = "v4l2loopback";

export type CameraDevice = {
	/** Such as /dev/video10. */
	path: string;
	/** What it is called in calls and in OBS. */
	name: string;
	/** Another program seems to feed it already. */
	isBusy: boolean;
	/** The only size it takes for now, because a call still watches it. */
	size: { width: number; height: number } | null;
};

const read = (file: string) =>
	fs.readFile(file, "utf8").then(
		(text) => text.trim(),
		() => null,
	);

/** The size in something like "YU12:1280x720@30". */
function sizeIn(format: string | null) {
	const [, width, height] = /:(\d+)x(\d+)@/.exec(format ?? "") ?? [];
	return width ? { width: Number(width), height: Number(height) } : null;
}

/** The cameras of the module, with what matters about them. */
async function listDevices(root: string) {
	const folder = path.join(root, "sys/devices/virtual/video4linux");
	const names = (await fs.readdir(folder).catch(() => [])).filter((name) =>
		/^video\d+$/.test(name),
	);
	names.sort((one, other) => Number(one.slice(5)) - Number(other.slice(5)));
	const flags = await read(path.join(root, "sys/module", MODULE, "parameters/exclusive_caps"));
	const devices = await Promise.all(
		names.map(async (name) => {
			const about = (what: string) => read(path.join(folder, name, what));
			// Only this module says how many programs may open a camera.
			if ((await about("max_openers")) === null) return null;
			const state = await about("state");
			const format = await about("format");
			return {
				path: path.join(root, "dev", name),
				name: (await about("name")) || name,
				// "output" is one that waits for a program to feed it. Older ones
				// only have a format once a program does.
				isBusy: state === null ? Boolean(format) : state !== "output",
				size: sizeIn(format),
			};
		}),
	);
	return devices
		.filter((device) => device !== null)
		.map((device, index) => ({
			...device,
			// Browsers and most calls look away from a camera that can also be fed.
			isForCalls: /^(Y|1)$/.test(flags?.split(",")[index] ?? ""),
		}));
}

/** The camera to feed, or null when there is none that would do. */
export async function findCamera(
	{ isForCalls }: { isForCalls: boolean },
	root = "/",
): Promise<CameraDevice | null> {
	const devices: CameraDevice[] = [];
	for (const { isForCalls: isSeen, ...device } of await listDevices(root)) {
		if (isForCalls && !isSeen) continue;
		if (
			await fs.access(device.path, constants.W_OK).then(
				() => true,
				() => false,
			)
		)
			devices.push(device);
	}
	const free = devices.filter(({ isBusy }) => !isBusy);
	// One that only seems busy is still worth a try. FFmpeg says so if it is.
	const some = free.length > 0 ? free : devices;
	return some.find(({ name }) => name === CAMERA_NAME) ?? some[0] ?? null;
}

/**
 * Whether another program has the camera open, such as a browser with a call.
 * Programs of other people can't be seen, but those have no call here either.
 */
export async function isWatched(device: string, feederPid: number | undefined, root = "/") {
	const folder = path.join(root, "proc");
	const pids = (await fs.readdir(folder).catch(() => [])).filter(
		(name) => /^\d+$/.test(name) && Number(name) !== feederPid,
	);
	const have = await Promise.all(
		pids.map(async (pid) => {
			const open = path.join(folder, pid, "fd");
			const links = await fs.readdir(open).catch(() => []);
			const files = await Promise.all(
				links.map((link) => fs.readlink(path.join(open, link)).catch(() => null)),
			);
			return files.includes(device);
		}),
	);
	return have.includes(true);
}

/** The headers belong to one kernel, and Arch has several. */
function archHeaders(release: string) {
	const kind = /-(lts|zen|hardened|rt|cachyos)\b/.exec(release)?.[1];
	return kind ? `linux-${kind}-headers` : "linux-headers";
}

/** What someone has to run once to have the camera, also after the next start. */
export async function cameraSetup(root = "/", release = os.release()): Promise<string> {
	const about = (await read(path.join(root, "etc/os-release"))) ?? "";
	const kinds = [...about.matchAll(/^ID(?:_LIKE)?="?([^"\n]*)"?$/gm)].flatMap(([, names]) =>
		names.split(/\s+/),
	);
	const install = kinds.includes("arch")
		? `sudo pacman -S --needed v4l2loopback-dkms ${archHeaders(release)}`
		: kinds.includes("debian") || kinds.includes("ubuntu")
			? "sudo apt install v4l2loopback-dkms"
			: kinds.includes("fedora")
				? "sudo dnf install v4l2loopback  # from RPM Fusion"
				: `# Install ${MODULE} with your system's own tool.`;
	const isLoaded =
		(await fs.stat(path.join(root, "sys/module", MODULE)).catch(() => null)) !== null;
	return [
		...(isLoaded ? [] : [install]),
		`echo 'options ${MODULE} exclusive_caps=1 card_label="${CAMERA_NAME}"' | sudo tee /etc/modprobe.d/showrun-camera.conf`,
		`echo ${MODULE} | sudo tee /etc/modules-load.d/showrun-camera.conf`,
		// Its settings only count when it is loaded.
		...(isLoaded ? [`sudo modprobe -r ${MODULE}`] : []),
		`sudo modprobe ${MODULE}`,
	].join("\n");
}
