import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import type { ScreenPoint } from "../../ipc/cursor/linuxWaylandPointer";
import type { InputDriver } from "../electronDesktop";
import type { Chord } from "../keyChord";

// Windows, through its own SendInput, from one long-running PowerShell
// helper so each action costs a line on stdin, not a new process. Nothing
// needs installing. Points arrive in physical pixels; the helper is
// per-monitor DPI aware so they land exactly.

export const WINDOWS_INPUT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ShowrunInput {
	[StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
	[StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
	[StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
	[StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
	[DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
	[DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
	[DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
	[DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
	[DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
	[DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
	[DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
	static void Send(INPUT[] inputs) {
		if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != inputs.Length)
			throw new Exception("Windows blocked the input. Is an admin window in front?");
	}
	static INPUT Mouse(uint flags, uint data) { var i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data; return i; }
	static INPUT Key(ushort vk, ushort scan, uint flags) { var i = new INPUT(); i.type = 1; i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags; return i; }
	public static void Init() { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
	public static void Move(int x, int y) { if (!SetCursorPos(x, y)) throw new Exception("Could not move the pointer"); }
	public static void Button(uint down, uint up, string action, int count) {
		for (int n = 0; n < count; n++) {
			if (action != "up") Send(new[] { Mouse(down, 0) });
			if (action != "down") Send(new[] { Mouse(up, 0) });
			if (n + 1 < count) System.Threading.Thread.Sleep(60);
		}
	}
	public static void Wheel(int dx, int dy) {
		if (dy != 0) Send(new[] { Mouse(0x0800, unchecked((uint)(-dy * 120))) });
		if (dx != 0) Send(new[] { Mouse(0x1000, unchecked((uint)(dx * 120))) });
	}
	public static void Text(string text) {
		foreach (char c in text) {
			if (c == '\r') continue;
			if (c == '\n') { Send(new[] { Key(0x0D, 0, 0), Key(0x0D, 0, 2) }); }
			else { Send(new[] { Key(0, c, 4), Key(0, c, 6) }); }
			System.Threading.Thread.Sleep(8);
		}
	}
	public static void Keys(ushort[] modifiers, ushort key, bool extended) {
		var inputs = new System.Collections.Generic.List<INPUT>();
		foreach (var m in modifiers) inputs.Add(Key(m, 0, 0));
		inputs.Add(Key(key, 0, extended ? 1u : 0u));
		inputs.Add(Key(key, 0, extended ? 3u : 2u));
		for (int i = modifiers.Length - 1; i >= 0; i--) inputs.Add(Key(modifiers[i], 0, 2));
		Send(inputs.ToArray());
	}
	public static void Focus(long handle) {
		var window = new IntPtr(handle);
		if (!IsWindow(window)) throw new Exception("That window has closed");
		if (IsIconic(window)) ShowWindow(window, 9);
		// Windows only lets the app that last had input bring a window forward;
		// a tap of Alt counts as that input.
		Send(new[] { Key(0x12, 0, 0), Key(0x12, 0, 2) });
		if (!SetForegroundWindow(window)) throw new Exception("Windows did not bring the window forward");
	}
}
'@
[ShowrunInput]::Init()
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
	try {
		$p = $line.Split(' ')
		switch ($p[0]) {
			'move' { [ShowrunInput]::Move([int]$p[1], [int]$p[2]) }
			'button' { [ShowrunInput]::Button([uint32]$p[1], [uint32]$p[2], $p[3], [int]$p[4]) }
			'wheel' { [ShowrunInput]::Wheel([int]$p[1], [int]$p[2]) }
			'text' { [ShowrunInput]::Text([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1]))) }
			'keys' {
				$mods = @()
				if ($p[1] -ne '-') { $mods = $p[1].Split(',') | ForEach-Object { [uint16]$_ } }
				[ShowrunInput]::Keys([uint16[]]$mods, [uint16]$p[2], $p[3] -eq '1')
			}
			'focus' { [ShowrunInput]::Focus([int64]$p[1]) }
			default { throw "Unknown command" }
		}
		[Console]::Out.WriteLine('ok')
	} catch {
		# PowerShell wraps the helper's own message; pass on the innermost one.
		$e = $_.Exception
		while ($null -ne $e.InnerException) { $e = $e.InnerException }
		[Console]::Out.WriteLine('err ' + ($e.Message -replace '\s+', ' '))
	}
}
`;

/** Mouse flags for down and up. */
const BUTTON_FLAGS = { left: [0x02, 0x04], right: [0x08, 0x10], middle: [0x20, 0x40] } as const;

const MODIFIER_VK = { ctrl: 0x11, shift: 0x10, alt: 0x12, super: 0x5b } as const;

/** Keys whose scan codes need the extended flag, or Windows reads them as the number pad. */
const EXTENDED = new Set([
	"insert",
	"delete",
	"home",
	"end",
	"pageup",
	"pagedown",
	"up",
	"down",
	"left",
	"right",
]);

const NAMED_VK: Record<string, number> = {
	enter: 0x0d,
	escape: 0x1b,
	tab: 0x09,
	backspace: 0x08,
	delete: 0x2e,
	insert: 0x2d,
	space: 0x20,
	up: 0x26,
	down: 0x28,
	left: 0x25,
	right: 0x27,
	home: 0x24,
	end: 0x23,
	pageup: 0x21,
	pagedown: 0x22,
	capslock: 0x14,
	print: 0x2c,
	"-": 0xbd,
	"=": 0xbb,
	"+": 0xbb,
	",": 0xbc,
	".": 0xbe,
	"/": 0xbf,
	";": 0xba,
	"'": 0xde,
	"[": 0xdb,
	"]": 0xdd,
	"\\": 0xdc,
	"`": 0xc0,
};

/** The helper's "keys" command for a chord. */
export function windowsKeysCommand(chord: Chord): string {
	let vk = NAMED_VK[chord.key];
	if (vk === undefined && /^[a-z0-9]$/.test(chord.key))
		vk = chord.key.toUpperCase().charCodeAt(0);
	if (vk === undefined && /^f\d+$/.test(chord.key)) vk = 0x6f + Number(chord.key.slice(1));
	if (vk === undefined) throw new Error(`Windows cannot press "${chord.key}"`);
	// The plus key is shift and the = key on Windows' virtual keys.
	const chordModifiers =
		chord.key === "+" && !chord.modifiers.includes("shift")
			? [...chord.modifiers, "shift" as const]
			: chord.modifiers;
	const modifiers = chordModifiers.map((modifier) => MODIFIER_VK[modifier]);
	return `keys ${modifiers.length ? modifiers.join(",") : "-"} ${vk} ${EXTENDED.has(chord.key) ? 1 : 0}`;
}

/** "window:<hwnd>:0" from the source list. */
export function windowsHandle(address: string): string {
	const match = address.match(/^window:(\d+):/);
	if (!match) throw new Error(`Bad window address "${address}"`);
	return match[1];
}

type Helper = { send(line: string): Promise<void>; close(): void };

function encodeCommand(script: string) {
	return Buffer.from(script, "utf16le").toString("base64");
}

/** Starts the PowerShell helper and answers one command per line. */
export function startWindowsHelper(
	spawnHelper: () => ChildProcessWithoutNullStreams = () =>
		spawn(
			"powershell.exe",
			[
				"-NoLogo",
				"-NoProfile",
				"-NonInteractive",
				"-ExecutionPolicy",
				"Bypass",
				"-EncodedCommand",
				encodeCommand(WINDOWS_INPUT_SCRIPT),
			],
			{ windowsHide: true },
		),
	startTimeoutMs = 30_000,
	commandTimeoutMs = 10_000,
): Helper {
	const child = spawnHelper();
	const waiting: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
	let buffer = "";
	let failed: Error | null = null;
	let ready: () => void = () => undefined;
	const started = new Promise<void>((resolve) => {
		ready = resolve;
	});
	// Compiling the helper takes a second or two; much longer means it is stuck.
	const startTimer = setTimeout(
		() => fail(new Error("The Windows input helper did not start")),
		startTimeoutMs,
	);
	startTimer.unref?.();
	const fail = (error: Error) => {
		if (failed) return;
		failed = error;
		ready();
		for (const entry of waiting.splice(0)) entry.reject(error);
	};
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => {
		buffer += chunk;
		let newline = buffer.indexOf("\n");
		while (newline >= 0) {
			const line = buffer.slice(0, newline).trim();
			buffer = buffer.slice(newline + 1);
			if (line === "ready") {
				clearTimeout(startTimer);
				ready();
			} else if (line === "ok") waiting.shift()?.resolve();
			else if (line.startsWith("err ")) waiting.shift()?.reject(new Error(line.slice(4)));
			newline = buffer.indexOf("\n");
		}
	});
	child.on("error", (error) => fail(new Error(`Could not start PowerShell: ${error.message}`)));
	// Writing to a helper that just exited throws EPIPE; treat it as stopped.
	child.stdin.on("error", () => fail(new Error("The Windows input helper stopped")));
	child.on("exit", () => {
		clearTimeout(startTimer);
		fail(new Error("The Windows input helper stopped"));
	});
	return {
		async send(line) {
			await started;
			if (failed) throw failed;
			await new Promise<void>((resolve, reject) => {
				// A stuck helper would hold every later action, so give up on it and let
				// the next action start a new one. Typing waits between keys.
				const timer = setTimeout(
					() => {
						fail(new Error("The Windows input helper stopped answering"));
						child.kill();
					},
					commandTimeoutMs + line.length * 20,
				);
				timer.unref?.();
				waiting.push({
					resolve: () => {
						clearTimeout(timer);
						resolve();
					},
					reject: (error) => {
						clearTimeout(timer);
						reject(error);
					},
				});
				child.stdin.write(`${line}\n`);
			});
		},
		close() {
			clearTimeout(startTimer);
			child.stdin.end();
			child.kill();
		},
	};
}

export function createWindowsInput(options: {
	/** Display coordinates (DIP) to physical pixels. */
	toNative(point: ScreenPoint): ScreenPoint;
	helper?: () => Helper;
	sleep?: (ms: number) => Promise<void>;
}): InputDriver {
	let helper: Helper | null = null;
	const sleep =
		options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
	const send = async (line: string) => {
		helper ??= (options.helper ?? (() => startWindowsHelper()))();
		try {
			await helper.send(line);
		} catch (error) {
			// A helper that died is started again on the next action.
			if (/stopped|did not start|Could not start/.test(String(error))) {
				helper?.close();
				helper = null;
			}
			throw error;
		}
	};
	return {
		glide: async (points, frameMs) => {
			for (const [index, point] of points.entries()) {
				const native = options.toNative(point);
				await send(`move ${Math.round(native.x)} ${Math.round(native.y)}`);
				if (index + 1 < points.length) await sleep(frameMs);
			}
		},
		button: async (button, action, count = 1) => {
			const [down, up] = BUTTON_FLAGS[button];
			await send(`button ${down} ${up} ${action} ${count}`);
		},
		scroll: async (dx, dy) => {
			await send(`wheel ${dx} ${dy}`);
		},
		type: async (text) => {
			await send(`text ${Buffer.from(text, "utf8").toString("base64")}`);
		},
		keys: async (chord) => {
			await send(windowsKeysCommand(chord));
		},
		focus: async (window) => {
			await send(`focus ${windowsHandle(window.address)}`);
		},
		close: () => {
			helper?.close();
			helper = null;
		},
	};
}
