import AppKit
import ApplicationServices
import Carbon
import Foundation

// Moves the pointer, clicks, scrolls, types and brings windows forward, one
// command per line on stdin. It says "ready" once, then answers each line with
// "ok" or "err <reason>". Everything goes through Quartz events and the
// Accessibility interface, so macOS asks for one permission only: Accessibility.
//
//   move <frame ms> <x,y> <x,y> …     follows the points, dragging while a button is down
//   button <left|right|middle> <click|down|up> <count>
//   scroll <right> <down>             in wheel notches
//   type <base64 of UTF-8 text>
//   keys <modifiers or -> <code:<key code> | char:<character>>
//   focus <window id>

// A command-line helper must never become a foreground app, or it gets a Dock icon.
NSApplication.shared.setActivationPolicy(.prohibited)

struct InputError: Error {
	let message: String
}

let source = CGEventSource(stateID: .hidSystemState)

func rest(_ milliseconds: Double) {
	Thread.sleep(forTimeInterval: milliseconds / 1000)
}

func post(_ event: CGEvent?) throws {
	guard let event = event else {
		throw InputError(message: "macOS could not make the event")
	}
	event.post(tap: .cghidEventTap)
}

// MARK: Permission

var askedForPermission = false

/// Quartz drops events without a word when the permission is missing, so say it here.
func requirePermission() throws {
	if AXIsProcessTrusted() || CGPreflightPostEventAccess() {
		return
	}
	if !askedForPermission {
		askedForPermission = true
		_ = CGRequestPostEventAccess()
	}
	throw InputError(
		message:
			"macOS needs Accessibility permission for Showrun: System Settings > Privacy & Security > Accessibility."
	)
}

// MARK: Pointer

struct MouseButton {
	let button: CGMouseButton
	let down: CGEventType
	let up: CGEventType
	let drag: CGEventType
}

let mouseButtons: [String: MouseButton] = [
	"left": MouseButton(
		button: .left, down: .leftMouseDown, up: .leftMouseUp, drag: .leftMouseDragged),
	"right": MouseButton(
		button: .right, down: .rightMouseDown, up: .rightMouseUp, drag: .rightMouseDragged),
	"middle": MouseButton(
		button: .center, down: .otherMouseDown, up: .otherMouseUp, drag: .otherMouseDragged),
]

var heldButton: MouseButton?

func pointerPosition() -> CGPoint {
	return CGEvent(source: nil)?.location ?? .zero
}

func postMouse(
	_ type: CGEventType, at point: CGPoint, button: CGMouseButton, clicks: Int64 = 0
) throws {
	let event = CGEvent(
		mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: button)
	if clicks > 0 {
		event?.setIntegerValueField(.mouseEventClickState, value: clicks)
	}
	try post(event)
}

func move(through points: [CGPoint], frame: Double) throws {
	for (index, point) in points.enumerated() {
		if index > 0 {
			rest(frame)
		}
		// A move while a button is down is a drag to macOS.
		try postMouse(
			heldButton?.drag ?? .mouseMoved, at: point, button: heldButton?.button ?? .left)
	}
	guard let last = points.last else {
		return
	}
	// A click right after this uses the position macOS reports, which lags a little.
	for _ in 0..<40 {
		let now = pointerPosition()
		if near(now.x, last.x), near(now.y, last.y) {
			return
		}
		rest(5)
	}
}

func press(_ button: MouseButton, action: String, count: Int) throws {
	let point = pointerPosition()
	switch action {
	case "down":
		try postMouse(button.down, at: point, button: button.button, clicks: 1)
		heldButton = button
	case "up":
		heldButton = nil
		try postMouse(button.up, at: point, button: button.button, clicks: 1)
	default:
		// Each click of a double click carries its number, as macOS expects.
		for click in 1...max(1, count) {
			try postMouse(button.down, at: point, button: button.button, clicks: Int64(click))
			rest(30)
			try postMouse(button.up, at: point, button: button.button, clicks: Int64(click))
			if click < count {
				rest(60)
			}
		}
	}
}

/// A wheel notch is three lines, as on Windows and Linux. Quartz counts up and left as positive.
func turnWheel(right: Int32, down: Int32) throws {
	try post(
		CGEvent(
			scrollWheelEvent2Source: source, units: .line, wheelCount: 2,
			wheel1: -down * 3, wheel2: -right * 3, wheel3: 0))
}

// MARK: Keyboard

struct Modifier {
	let code: CGKeyCode
	let flag: CGEventFlags
}

let modifiers: [String: Modifier] = [
	"ctrl": Modifier(code: CGKeyCode(kVK_Control), flag: .maskControl),
	"shift": Modifier(code: CGKeyCode(kVK_Shift), flag: .maskShift),
	"alt": Modifier(code: CGKeyCode(kVK_Option), flag: .maskAlternate),
	"super": Modifier(code: CGKeyCode(kVK_Command), flag: .maskCommand),
]

/// Real keyboards mark arrows and function keys, and some shortcuts look for it.
let arrowKeys: Set<Int> = [kVK_LeftArrow, kVK_RightArrow, kVK_DownArrow, kVK_UpArrow]
let functionKeys: Set<Int> = [
	kVK_Home, kVK_End, kVK_PageUp, kVK_PageDown, kVK_ForwardDelete, kVK_Help,
	kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10,
	kVK_F11, kVK_F12, kVK_F13, kVK_F14, kVK_F15, kVK_F16, kVK_F17, kVK_F18, kVK_F19, kVK_F20,
]

func postKey(_ code: CGKeyCode, down: Bool, flags: CGEventFlags, text: String? = nil) throws {
	let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
	var allFlags = flags
	if arrowKeys.contains(Int(code)) {
		allFlags.insert(.maskNumericPad)
		allFlags.insert(.maskSecondaryFn)
	} else if functionKeys.contains(Int(code)) {
		allFlags.insert(.maskSecondaryFn)
	}
	event?.flags = allFlags
	if let text = text {
		let units = Array(text.utf16)
		event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
	}
	try post(event)
}

func tapKey(_ code: CGKeyCode, flags: CGEventFlags, text: String? = nil) throws {
	try postKey(code, down: true, flags: flags, text: text)
	rest(4)
	try postKey(code, down: false, flags: flags, text: text)
}

struct LayoutKey {
	let code: CGKeyCode
	let flags: CGEventFlags
}

/// The first key for each character on the current keyboard layout, plain or with Shift.
/// Dead keys are left out: they wait for a second key.
func currentLayoutKeys() -> [Character: LayoutKey] {
	var keys: [Character: LayoutKey] = [:]
	guard
		let input = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
		let property = TISGetInputSourceProperty(input, kTISPropertyUnicodeKeyLayoutData)
	else {
		return keys
	}
	let data = Unmanaged<CFData>.fromOpaque(property).takeUnretainedValue() as Data
	data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> Void in
		guard let layout = raw.bindMemory(to: UCKeyboardLayout.self).baseAddress else {
			return
		}
		let states: [(flags: CGEventFlags, state: UInt32)] = [
			([], 0),
			(.maskShift, UInt32((shiftKey >> 8) & 0xff)),
		]
		for (flags, state) in states {
			for code in 0..<128 {
				var deadKeys: UInt32 = 0
				var length = 0
				var units = [UniChar](repeating: 0, count: 8)
				let status = UCKeyTranslate(
					layout, UInt16(code), UInt16(kUCKeyActionDown), state,
					UInt32(LMGetKbdType()), OptionBits(0), &deadKeys, units.count, &length, &units)
				guard status == noErr, deadKeys == 0, length > 0 else {
					continue
				}
				let text = String(decoding: units[0..<length], as: UTF16.self)
				guard text.count == 1, let character = text.first, keys[character] == nil else {
					continue
				}
				keys[character] = LayoutKey(code: CGKeyCode(code), flags: flags)
			}
		}
	}
	return keys
}

func typeText(_ text: String) throws {
	let keys = currentLayoutKeys()
	for character in text.replacingOccurrences(of: "\r\n", with: "\n") {
		switch character {
		case "\n", "\r":
			try tapKey(CGKeyCode(kVK_Return), flags: [])
		case "\t":
			try tapKey(CGKeyCode(kVK_Tab), flags: [])
		default:
			if let key = keys[character] {
				try tapKey(key.code, flags: key.flags, text: String(character))
			} else {
				// Not on this keyboard: the event carries the character itself.
				try tapKey(0, flags: [], text: String(character))
			}
		}
		rest(12)
	}
}

func pressKeys(_ names: [String], key: String) throws {
	let held = try names.map { (name: String) -> Modifier in
		guard let modifier = modifiers[name] else {
			throw InputError(message: "Unknown modifier \(name)")
		}
		return modifier
	}
	let code: CGKeyCode
	var flags: CGEventFlags = []
	if key.hasPrefix("code:"), let number = UInt16(key.dropFirst(5)) {
		code = CGKeyCode(number)
	} else if key.hasPrefix("char:"), let character = key.dropFirst(5).first {
		guard let found = currentLayoutKeys()[character] else {
			throw InputError(message: "This keyboard layout has no key for \(character)")
		}
		code = found.code
		flags = found.flags
	} else {
		throw InputError(message: "Unknown key \(key)")
	}
	// Press the modifiers as real keys: the app switcher and others watch for them.
	for modifier in held {
		flags.insert(modifier.flag)
		try postKey(modifier.code, down: true, flags: flags)
		rest(8)
	}
	try tapKey(code, flags: flags)
	rest(8)
	for modifier in held.reversed() {
		flags.remove(modifier.flag)
		try postKey(modifier.code, down: false, flags: flags)
	}
}

// MARK: Windows

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
	var value: CFTypeRef?
	guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else {
		return nil
	}
	return value
}

func frame(of window: AXUIElement) -> CGRect? {
	guard
		let position = attribute(window, kAXPositionAttribute),
		let size = attribute(window, kAXSizeAttribute),
		CFGetTypeID(position) == AXValueGetTypeID(),
		CFGetTypeID(size) == AXValueGetTypeID()
	else {
		return nil
	}
	var rect = CGRect.zero
	guard
		AXValueGetValue(position as! AXValue, .cgPoint, &rect.origin),
		AXValueGetValue(size as! AXValue, .cgSize, &rect.size)
	else {
		return nil
	}
	return rect
}

func near(_ a: CGFloat, _ b: CGFloat) -> Bool {
	return abs(a - b) <= 2
}

func focus(windowNumber: CGWindowID) throws {
	let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], windowNumber) as? [[String: Any]]
	guard
		let info = list?.first,
		let owner = info[kCGWindowOwnerPID as String] as? NSNumber
	else {
		throw InputError(message: "That window has closed")
	}
	let processIdentifier = pid_t(owner.int32Value)
	let app = AXUIElementCreateApplication(processIdentifier)
	let windows = attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
	var bounds = CGRect.zero
	if let dictionary = info[kCGWindowBounds as String] as? NSDictionary,
		let rect = CGRect(dictionaryRepresentation: dictionary as CFDictionary)
	{
		bounds = rect
	}
	// Accessibility doesn't know window numbers, so match the place on screen.
	let match = windows.first { window in
		guard let rect = frame(of: window) else {
			return false
		}
		return near(rect.minX, bounds.minX) && near(rect.minY, bounds.minY)
			&& near(rect.width, bounds.width) && near(rect.height, bounds.height)
	}
	if let window = match ?? (windows.count == 1 ? windows.first : nil) {
		AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
		AXUIElementPerformAction(window, kAXRaiseAction as CFString)
		AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
	}
	AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
	let running = NSRunningApplication(processIdentifier: processIdentifier)
	running?.activate(options: [])
	for _ in 0..<40 {
		if let front = attribute(app, kAXFrontmostAttribute) as? Bool, front {
			return
		}
		// The running app's state only updates while the run loop turns.
		RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.025))
		if running?.isActive == true {
			return
		}
	}
	throw InputError(message: "macOS did not bring the window forward")
}

// MARK: Commands

func number(_ text: String?) throws -> Double {
	guard let text = text, let value = Double(text) else {
		throw InputError(message: "Expected a number")
	}
	return value
}

func perform(_ line: String) throws {
	let words = line.split(separator: " ").map(String.init)
	guard let command = words.first else {
		throw InputError(message: "Empty command")
	}
	let arguments = Array(words.dropFirst())
	try requirePermission()
	switch command {
	case "move":
		let points = try arguments.dropFirst().map { (pair: String) -> CGPoint in
			let parts = pair.split(separator: ",").map(String.init)
			return CGPoint(x: try number(parts.first), y: try number(parts.last))
		}
		try move(through: points, frame: try number(arguments.first))
	case "button":
		guard arguments.count == 3, let button = mouseButtons[arguments[0]] else {
			throw InputError(message: "Unknown button")
		}
		try press(button, action: arguments[1], count: Int(try number(arguments[2])))
	case "scroll":
		guard arguments.count == 2 else {
			throw InputError(message: "Expected two numbers")
		}
		try turnWheel(right: Int32(try number(arguments[0])), down: Int32(try number(arguments[1])))
	case "type":
		guard let encoded = arguments.first, let data = Data(base64Encoded: encoded) else {
			throw InputError(message: "Unreadable text")
		}
		try typeText(String(decoding: data, as: UTF8.self))
	case "keys":
		guard arguments.count == 2 else {
			throw InputError(message: "Expected modifiers and a key")
		}
		let names = arguments[0] == "-" ? [] : arguments[0].split(separator: ",").map(String.init)
		try pressKeys(names, key: arguments[1])
	case "focus":
		try focus(windowNumber: CGWindowID(try number(arguments.first)))
	default:
		throw InputError(message: "Unknown command \(command)")
	}
}

func answer(_ text: String) {
	print(text)
	fflush(stdout)
}

answer("ready")
while let line = readLine() {
	do {
		try perform(line)
		answer("ok")
	} catch let error as InputError {
		answer("err \(error.message)")
	} catch {
		answer("err \(error.localizedDescription)")
	}
}
