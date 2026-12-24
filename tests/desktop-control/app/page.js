const { ipcRenderer } = require("electron");

const settings = JSON.parse(new URLSearchParams(location.search).get("settings") || "{}");
const get = (id) => document.getElementById(id);
const log = (entry) => ipcRenderer.send("log", entry);

if (settings.theme) document.documentElement.dataset.theme = settings.theme;
if (settings.addLabel) get("add").textContent = settings.addLabel;
if (settings.addPlace === "side") get("side-slot").append(get("add"));

const names = [
	"Kitchen plan",
	"Reading list",
	"Garden",
	"Trip to Lisbon",
	"Budget",
	"Photo archive",
	"Bike repair",
	"Winter coats",
	"Piano lessons",
	"Tax papers",
	"Birthday ideas",
	"Attic",
	"Old laptop",
	"Letters",
	"Paint the door",
	"Tomato seeds",
];

function addRow(name, first) {
	const row = document.createElement("li");
	row.append(name, Object.assign(document.createElement("small"), { textContent: "Open" }));
	get("list")[first ? "prepend" : "append"](row);
	get("status").textContent = `${get("list").children.length} projects`;
	return row;
}
for (const name of names) addRow(name);

/** Where things are on the screen, in the units the desktop's display uses. */
function layout() {
	const bounds = ipcRenderer.sendSync("content-bounds");
	const elements = {};
	for (const element of document.querySelectorAll("[id], li")) {
		const box = element.getBoundingClientRect();
		if (!box.width || !box.height) continue;
		const id = element.id || `row-${[...element.parentElement.children].indexOf(element)}`;
		elements[id] = {
			x: bounds.x + box.x,
			y: bounds.y + box.y,
			width: box.width,
			height: box.height,
			text: element.children.length ? undefined : element.textContent.trim(),
		};
	}
	log({ type: "layout", bounds, elements });
}
let pending = 0;
function layoutSoon() {
	clearTimeout(pending);
	pending = setTimeout(layout, 60);
}
ipcRenderer.on("layout", layoutSoon);
new MutationObserver(layoutSoon).observe(document.body, {
	subtree: true,
	childList: true,
	attributes: true,
	characterData: true,
});

const nameOf = (target) =>
	target.closest?.("[id]")?.id ?? target.closest?.("li")?.firstChild.textContent ?? "";
for (const type of [
	"mousemove",
	"mousedown",
	"mouseup",
	"click",
	"auxclick",
	"dblclick",
	"contextmenu",
	"wheel",
])
	addEventListener(
		type,
		(event) => {
			log({
				type,
				x: event.screenX,
				y: event.screenY,
				button: event.button,
				buttons: event.buttons,
				count: event.detail,
				on: nameOf(event.target),
				...(type === "wheel" ? { dx: event.deltaX, dy: event.deltaY } : {}),
			});
		},
		{ capture: true, passive: true },
	);
addEventListener(
	"keydown",
	(event) =>
		log({
			type: "keydown",
			key: event.key,
			ctrl: event.ctrlKey,
			shift: event.shiftKey,
			alt: event.altKey,
			meta: event.metaKey,
			on: nameOf(event.target),
		}),
	true,
);
addEventListener("input", (event) =>
	log({ type: "input", on: event.target.id, value: event.target.value }),
);
get("list").addEventListener("scroll", () => {
	log({ type: "scroll", top: get("list").scrollTop });
	layoutSoon();
});

function openDialog() {
	get("name").value = "";
	setTimeout(() => {
		get("dialog").showModal();
		get("name").focus();
		log({ type: "opened" });
	}, settings.slowMs ?? 0);
}
function create() {
	const name = get("name").value.trim();
	if (!name) return;
	get("dialog").close();
	setTimeout(() => {
		addRow(name, true);
		get("list").scrollTop = 0;
		log({ type: "created", name });
	}, settings.slowMs ?? 0);
}
get("add").addEventListener("click", openDialog);
get("cancel").addEventListener("click", () => get("dialog").close());
get("create").addEventListener("click", create);
get("name").addEventListener("keydown", (event) => {
	if (event.key === "Enter") create();
});
get("size").addEventListener("input", () => {
	const space = 14 + Number(get("size").value) / 5;
	for (const row of get("list").children) row.style.paddingBlock = `${space}px`;
});
get("search").addEventListener("input", () => {
	const wanted = get("search").value.trim().toLowerCase();
	for (const row of get("list").children)
		row.hidden = !row.firstChild.textContent.toLowerCase().includes(wanted);
	for (const row of get("list").children) row.style.display = row.hidden ? "none" : "";
});
get("list").addEventListener("contextmenu", (event) => {
	Object.assign(get("menu").style, {
		display: "block",
		left: `${event.clientX}px`,
		top: `${event.clientY}px`,
	});
});
addEventListener("mousedown", (event) => {
	if (event.target !== get("menu")) get("menu").style.display = "none";
});
