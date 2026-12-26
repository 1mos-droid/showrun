import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cameraSetup, findCamera, isWatched } from "./cameraDevice";

describe.runIf(process.platform === "linux")("the camera of this computer", () => {
	let root: string;
	const write = async (file: string, text: string) => {
		await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
		await fs.writeFile(path.join(root, file), text);
	};
	/** A device of the module, unless it says nothing about who may open it. */
	async function add(
		number: number,
		name: string,
		{ format = "", state = "output", isOther = false } = {},
	) {
		const folder = `sys/devices/virtual/video4linux/video${number}`;
		await write(`${folder}/name`, `${name}\n`);
		if (!isOther) {
			await write(`${folder}/max_openers`, "10\n");
			await write(`${folder}/format`, format);
			// The oldest ones in use don't have this.
			if (state) await write(`${folder}/state`, `${state}\n`);
		}
		await write(`dev/video${number}`, "");
	}
	const useCaps = (flags: string) =>
		write("sys/module/v4l2loopback/parameters/exclusive_caps", `${flags}\n`);
	const find = async (isForCalls: boolean) => (await findCamera({ isForCalls }, root))?.name;

	beforeEach(async () => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "showrun-camera-"));
	});
	afterEach(() => fs.rm(root, { recursive: true, force: true }));

	it("is none without the module", async () => {
		expect(await findCamera({ isForCalls: false }, root)).toBeNull();
		await add(0, "vivid", { isOther: true });
		expect(await find(false)).toBeUndefined();
	});

	it("is Showrun's own, if there is one", async () => {
		await useCaps("Y,Y,Y,N,N,N,N,N");
		await add(0, "vivid", { isOther: true });
		await add(2, "OBS Virtual Camera");
		expect(await find(true)).toBe("OBS Virtual Camera");
		await add(10, "Showrun Camera");
		expect(await findCamera({ isForCalls: true }, root)).toEqual({
			path: path.join(root, "dev/video10"),
			name: "Showrun Camera",
			isBusy: false,
			size: null,
		});
	});

	it.each([
		{ format: "YU12:1280x720@30\n", state: "capture" },
		{ format: "YU12:1280x720@30\n", state: "" },
	])("is rather one that no other program feeds", async (fed) => {
		await useCaps("Y,Y,Y");
		await add(1, "Showrun Camera", fed);
		expect(await findCamera({ isForCalls: true }, root)).toMatchObject({ isBusy: true });
		// Someone who only watches gives it a format too.
		await add(2, "Another", { format: "YU12:1280x720@30\n" });
		expect(await find(true)).toBe("Another");
	});

	it("keeps its size as long as a call watches it", async () => {
		await useCaps("Y");
		await add(1, "Showrun Camera", { format: "YU12:1280x720@300000/10000\n" });
		expect(await findCamera({ isForCalls: false }, root)).toMatchObject({
			isBusy: false,
			size: { width: 1280, height: 720 },
		});
	});

	it("is watched when another program has it open", async () => {
		const open = async (pid: number, file: string) => {
			await fs.mkdir(path.join(root, `proc/${pid}/fd`), { recursive: true });
			await fs.symlink(file, path.join(root, `proc/${pid}/fd/7`));
		};
		await open(20, "/dev/video10");
		await open(30, "/dev/video1");
		await write("proc/uptime", "1");
		expect(await isWatched("/dev/video10", 20, root)).toBe(false);
		expect(await isWatched("/dev/video10", undefined, root)).toBe(true);
		await open(40, "/dev/video10");
		expect(await isWatched("/dev/video10", 20, root)).toBe(true);
	});

	it("is one that calls can find, unless it is for OBS", async () => {
		await useCaps("N,Y");
		await add(9, "Showrun Camera");
		expect(await find(true)).toBeUndefined();
		expect(await find(false)).toBe("Showrun Camera");
		await add(10, "The second");
		expect(await find(true)).toBe("The second");
	});

	it("is set up the way that this Linux does it", async () => {
		await write("etc/os-release", 'NAME="CachyOS"\nID=cachyos\nID_LIKE=arch\n');
		expect(await cameraSetup(root, "6.12.4-1-lts")).toBe(
			[
				"sudo pacman -S --needed v4l2loopback-dkms linux-lts-headers",
				`echo 'options v4l2loopback exclusive_caps=1 card_label="Showrun Camera"' | sudo tee /etc/modprobe.d/showrun-camera.conf`,
				"echo v4l2loopback | sudo tee /etc/modules-load.d/showrun-camera.conf",
				"sudo modprobe v4l2loopback",
			].join("\n"),
		);
		expect(await cameraSetup(root, "6.12.4-arch1-1")).toContain(
			"v4l2loopback-dkms linux-headers\n",
		);
		await write("etc/os-release", 'ID=pop\nID_LIKE="ubuntu debian"\n');
		expect(await cameraSetup(root)).toContain("sudo apt install v4l2loopback-dkms");
		await write("etc/os-release", "ID=fedora\n");
		expect(await cameraSetup(root)).toContain("sudo dnf install v4l2loopback");
	});

	it("only needs other settings when the module is there", async () => {
		await useCaps("N");
		const commands = await cameraSetup(root);
		expect(commands).not.toMatch(/install|pacman/);
		expect(commands.split("\n").slice(-2)).toEqual([
			"sudo modprobe -r v4l2loopback",
			"sudo modprobe v4l2loopback",
		]);
	});
});
