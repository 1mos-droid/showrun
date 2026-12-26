import { expect, type Page, test } from "@playwright/test";
import type { LiveOrder, LiveStatus } from "../../src/shared/live";
import { installDesktopBridge, installDesktopBridgeOverrides } from "./bridge";

declare global {
	interface Window {
		live: { orders: LiveOrder[]; send(changes: Partial<LiveStatus>): void };
	}
}

/** Opens a page of Showrun next to a stand-in for the main process. */
async function open(page: Page, windowType: string, first: Partial<LiveStatus> = {}) {
	await installDesktopBridge(page);
	await installDesktopBridgeOverrides(
		page,
		(changes) => {
			const listeners = new Set<(status: LiveStatus) => void>();
			let status: LiveStatus = {
				phase: "off",
				sourceName: "",
				shares: 0,
				isSourceGone: false,
				isHeld: false,
				isBlurring: false,
				onAirSinceMs: null,
				options: { savesTake: true, isForObs: false, usesCamera: false, isQuiet: true },
				offersCamera: true,
				camera: null,
				notifications: "off",
				isWholeScreen: false,
				keys: {},
				...changes,
			};
			window.live = {
				orders: [],
				send(next) {
					status = { ...status, ...next };
					for (const listener of listeners) listener(status);
				},
			};
			window.electronAPI.live = {
				...window.electronAPI.live,
				async order(order) {
					if (order.do !== "status") window.live.orders.push(order);
					return status;
				},
				onStatus(callback) {
					listeners.add(callback);
					return () => listeners.delete(callback);
				},
				// What the Live window asks.
				setup: async () => ({ drawsPointer: true, mayMissPointer: false, isCheck: false }),
				followPointer: async () => true,
				onPoints: () => () => undefined,
				report: async () => undefined,
			};
			window.electronAPI.getSelectedSource = async () =>
				({ id: "window:7:0", name: "Taskbook" }) as ProcessedDesktopSource;
		},
		first,
	);
	await page.goto(`/?windowType=${windowType}`);
}

const orders = (page: Page) => page.evaluate(() => window.live.orders.splice(0));

test("Home offers to go live, next to a new recording", async ({ page }) => {
	await open(page, "editor");
	await page.getByRole("button", { name: "Home", exact: true }).click();
	const goLive = page.getByRole("button", { name: "Go live" });
	await goLive.click();
	expect(await orders(page)).toEqual([{ do: "start" }]);
	// It stands on the caption line of the record tile, which stays a button of its own.
	const [tile, button] = await Promise.all([
		page.getByRole("button", { name: /Record new/ }).boundingBox(),
		goLive.boundingBox(),
	]);
	expect(button!.x).toBeGreaterThan(tile!.x + tile!.width / 2);
	expect(button!.x + button!.width).toBeLessThanOrEqual(tile!.x + tile!.width + 1);
});

test("the recording bar has something chosen, and then shows it", async ({ page }) => {
	await open(page, "hud-overlay");
	await expect(page.getByRole("button", { name: "Record", exact: true })).toBeVisible();
	await page.evaluate(() => {
		window.electronAPI.pickCaptureTarget = async () => ({
			success: true,
			source: { id: "window:7:0", name: "Taskbook" } as ProcessedDesktopSource,
		});
		window.live.send({ phase: "choosing" });
	});
	await expect.poll(() => orders(page)).toEqual([{ do: "share" }]);
	await page.evaluate(() => window.live.send({ phase: "opening" }));
	await expect(page.getByText("Opening the Live window…")).toBeVisible();
});

test("someone draws boxes over what nobody should read", async ({ page }) => {
	await page.addInitScript(() => {
		const source = document.createElement("canvas");
		source.width = 640;
		source.height = 360;
		const paint = source.getContext("2d")!;
		setInterval(() => {
			paint.fillStyle = "white";
			paint.fillRect(0, 0, 640, 360);
			paint.fillStyle = "black";
			for (let x = 0; x < 640; x += 16) paint.fillRect(x, 0, 8, 360);
		}, 50);
		navigator.mediaDevices.getUserMedia = async () => source.captureStream(20);
	});
	await page.setViewportSize({ width: 960, height: 540 });
	await open(page, "live", { phase: "opening" });
	await expect(page.locator("canvas")).toBeVisible();
	await page.evaluate(() => window.live.send({ phase: "ready", shares: 1, isBlurring: true }));
	const layer = page.getByTestId("blur-layer");
	await expect(layer).toBeVisible();
	await expect(page.getByText(/Drag over what nobody should see/)).toBeVisible();
	const boxes = layer.locator("> div");
	// Once the first picture is there, the layer lies exactly on it.
	await expect.poll(async () => (await layer.boundingBox())!.width).toBeGreaterThan(600);
	const { x, y, width, height } = (await layer.boundingBox())!;
	const place = (cx: number, cy: number) => [x + width * cx, y + height * cy] as const;
	/** How different the darkest and the brightest dot are around the middle of the layer. */
	const contrast = async () => {
		const clip = { x: x + width / 2 - 20, y: y + height / 2, width: 40, height: 2 };
		const png = (await page.screenshot({ clip })).toString("base64");
		return page.evaluate(async (data) => {
			const image = await createImageBitmap(
				await (await fetch(`data:image/png;base64,${data}`)).blob(),
			);
			const reader = new OffscreenCanvas(image.width, 1).getContext("2d")!;
			reader.drawImage(image, 0, 0);
			const reds = [...reader.getImageData(0, 0, image.width, 1).data].filter(
				(_, index) => index % 4 === 0,
			);
			return Math.max(...reds) - Math.min(...reds);
		}, png);
	};
	expect(await contrast()).toBeGreaterThan(150);

	await page.mouse.move(...place(0.7, 0.8));
	await page.mouse.down();
	await page.mouse.move(...place(0.3, 0.2), { steps: 4 });
	// It is there while it is drawn, and afterwards.
	for (const step of [() => undefined, () => page.mouse.up()]) {
		await step();
		await expect(boxes).toHaveCount(1);
		const box = (await boxes.boundingBox())!;
		expect((box.x - x) / width).toBeCloseTo(0.3, 1);
		expect(box.width / width).toBeCloseTo(0.4, 1);
	}
	await expect.poll(contrast).toBeLessThan(60);

	// On air, only the blur is left.
	await page.evaluate(() => window.live.send({ phase: "onAir", isBlurring: false }));
	await expect(layer).toHaveCount(0);
	expect(await contrast()).toBeLessThan(60);

	await page.evaluate(() => window.live.send({ phase: "ready", isBlurring: true }));
	await expect(boxes).toHaveCount(1);
	await page.mouse.click(...place(0.5, 0.5));
	await expect(boxes).toHaveCount(0);
	await expect.poll(contrast).toBeGreaterThan(150);
	await page.keyboard.press("Escape");
	expect(await orders(page)).toEqual([{ do: "blur", isBlurring: false }]);
});

test("without a choice, live mode ends before it began", async ({ page }) => {
	await open(page, "hud-overlay");
	await expect(page.getByRole("button", { name: "Record", exact: true })).toBeVisible();
	await page.evaluate(() => {
		window.electronAPI.pickCaptureTarget = async () => ({ success: false, canceled: true });
		window.live.send({ phase: "choosing" });
	});
	await expect.poll(() => orders(page)).toEqual([{ do: "stop" }]);
});

test("the bar goes on air, holds, says when the window is gone, and stops", async ({ page }) => {
	await open(page, "hud-overlay", { phase: "ready", sourceName: "Taskbook", shares: 1 });
	await expect(page.getByText("Taskbook").first()).toBeVisible();
	await page.getByRole("button", { name: "Go on air" }).click();
	expect(await orders(page)).toEqual([{ do: "goOnAir" }]);

	await page.evaluate(() =>
		window.live.send({ phase: "onAir", onAirSinceMs: Date.now() - 3_725_000 }),
	);
	await expect(page.getByText("On air", { exact: true })).toBeVisible();
	await expect(page.getByRole("timer")).toHaveText("1:02:05");
	await page.getByRole("button", { name: "Hold the picture" }).click();
	expect(await orders(page)).toEqual([{ do: "hold", isHeld: true }]);

	await page.evaluate(() => window.live.send({ isHeld: true, isSourceGone: true }));
	await expect(page.getByText("On hold", { exact: true })).toBeVisible();
	await expect(page.getByRole("button", { name: "Choose again" })).toBeVisible();
	await page.getByRole("button", { name: "Stop live mode" }).click();
	expect(await orders(page)).toEqual([{ do: "stop" }]);
});
