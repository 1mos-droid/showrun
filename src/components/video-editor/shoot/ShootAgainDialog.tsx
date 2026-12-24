import { ProgressBar } from "@heroui/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { AppWindowIcon, FilmSlate, MonitorIcon } from "@/components/ui/icons";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/contexts/I18nContext";
import type {
	RecordingChoice,
	ShootPlan,
	ShootRequest,
	ShootSources,
	ShootStatus,
} from "@/shared/shootAgain";
import type { Words } from "@/shared/stepWords";
import { INSTALL_HINT } from "../dashboard/DesktopControlCard";
import { useDesktopControl } from "../dashboard/useDesktopControl";
import type { ShootAgainControls } from "./useShootAgain";

/** How often it looks for the app's window while that isn't open. */
const LOOK_MS = 2000;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const keyOf = (choice: RecordingChoice) =>
	"window" in choice
		? `window:${choice.window}`
		: `${choice.area ? "part" : "screen"}:${choice.screen}`;

/** What the last take needs, looked up again as the desktop changes. */
function useShootPlan() {
	const [plan, setPlan] = useState<ShootPlan>();
	const [problem, setProblem] = useState("");
	const load = useCallback(async () => {
		try {
			setPlan(await window.electronAPI.shootAgain?.describe());
			setProblem("");
		} catch (error) {
			setProblem(messageOf(error));
		}
	}, []);
	useEffect(() => {
		void load();
		// Someone comes back after opening the app.
		window.addEventListener("focus", load);
		return () => window.removeEventListener("focus", load);
	}, [load]);
	const { sources } = plan ?? {};
	const isMissing = sources !== undefined && !sources.match;
	useEffect(() => {
		if (!isMissing) return;
		const timer = window.setInterval(load, LOOK_MS);
		return () => window.clearInterval(timer);
	}, [isMissing, load]);
	return { plan, problem, load };
}

/** A switch with what it does next to it. */
function SwitchRow({
	label,
	about,
	checked,
	disabled,
	onChange,
}: {
	label: string;
	about: string;
	checked: boolean;
	disabled?: boolean;
	onChange(isOn: boolean): void;
}) {
	return (
		<div className="flex items-start gap-3">
			<div className="flex flex-1 flex-col gap-1">
				<span className="text-sm font-medium">{label}</span>
				<span className="text-xs leading-relaxed text-muted-foreground">{about}</span>
			</div>
			<Switch
				aria-label={label}
				checked={checked}
				disabled={disabled}
				onCheckedChange={onChange}
			/>
		</div>
	);
}

type Source = { key: string; label: string; choice: RecordingChoice };

function sourcesOf({ screens, windows, match }: ShootSources, t: Words): Source[] {
	const all: Source[] = [
		...windows.map(({ address, title, app }) => ({
			key: keyOf({ window: address }),
			label: title || app,
			choice: { window: address },
		})),
		...screens.map(({ name }) => ({
			key: keyOf({ screen: name }),
			label: t("shootAgain.screen", "Screen {{name}}", { name }),
			choice: { screen: name },
		})),
	];
	if (match && "screen" in match && match.area) {
		const { screen: name } = match;
		const label = t("shootAgain.partOfScreen", "The same part of screen {{name}}", { name });
		all.unshift({ key: keyOf(match), label, choice: match });
	}
	return all;
}

/** What to record. The last take's own window or screen unless someone says otherwise. */
function SourcePicker({
	plan: { target },
	sources,
	choice = sources.match,
	onChoose,
}: {
	plan: ShootPlan;
	sources: ShootSources;
	choice?: RecordingChoice;
	onChoose(choice: RecordingChoice): void;
}) {
	const { t } = useI18n();
	const label = t("shootAgain.whatToRecord", "What to record");
	if (sources.bySystem)
		return (
			<p className="text-[13px] leading-relaxed text-muted-foreground">
				{t(
					"shootAgain.systemAsks",
					"When the recording starts, your system asks what to record. Choose the same as last time.",
				)}
			</p>
		);
	const all = sourcesOf(sources, t);
	return (
		<div className="flex flex-col gap-1.5">
			<Label>{label}</Label>
			<Select
				aria-label={label}
				value={choice ? keyOf(choice) : ""}
				onValueChange={(key) => {
					const chosen = all.find((source) => source.key === key);
					if (chosen) onChoose(chosen.choice);
				}}
			>
				<SelectTrigger>
					<SelectValue
						placeholder={t("shootAgain.choose", "Choose a window or screen")}
					/>
				</SelectTrigger>
				<SelectContent>
					{all.map(({ key, label: name, choice: source }) => (
						<SelectItem key={key} value={key} textValue={name}>
							{"window" in source ? (
								<AppWindowIcon className="size-4 shrink-0" />
							) : (
								<MonitorIcon className="size-4 shrink-0" />
							)}
							<span className="truncate">{name}</span>
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{!choice && target?.kind === "window" && (
				<p role="status" className="text-xs text-warning-soft-foreground">
					{t(
						"shootAgain.windowMissing",
						"“{{title}}” isn't open. Open it, or choose something else.",
						{ title: target.title },
					)}
				</p>
			)}
		</div>
	);
}

/** Lets Showrun use the mouse and keyboard, where that isn't on yet. */
function ControlSwitch({
	control: { state, isBusy, change },
	onOn,
}: {
	control: ReturnType<typeof useDesktopControl>;
	onOn(): void;
}) {
	const { t } = useI18n();
	const [problem, setProblem] = useState("");
	if (!state) return null;
	const { supported, enabled, running, desktop } = state;
	const reason = problem || (enabled && !running && state.error);
	const label = t("shootAgain.allowControl", "Let Showrun use the mouse and keyboard");
	async function turn(isOn: boolean) {
		const result = await change(isOn);
		const failure = t("shootAgain.controlFailed", "That couldn't be turned on.");
		setProblem(result ? (result.error ?? "") : failure);
		if (result?.running) onOn();
	}
	return (
		<div className="flex flex-col gap-2 rounded-xl border border-separator p-3">
			<SwitchRow
				label={label}
				about={
					supported
						? t(
								"shootAgain.allowControlAbout",
								"It needs them for the steps. Agents that you connected can use them too, until you turn this off under Settings, Agents.",
							)
						: t(
								"shootAgain.noControl",
								"Showrun can't use the mouse and keyboard on this system yet.",
							)
				}
				checked={enabled && supported}
				disabled={isBusy || !supported || running}
				onChange={(isOn) => void turn(isOn)}
			/>
			{enabled && desktop === "macos" && (
				<p className="text-xs leading-relaxed text-muted-foreground">
					{t(
						"shootAgain.macAsks",
						"macOS asks once. Allow Showrun under System Settings, Privacy & Security, Accessibility.",
					)}
				</p>
			)}
			{reason && (
				<p role="alert" className="text-xs text-danger">
					{reason}
				</p>
			)}
		</div>
	);
}

/** Text that was typed but never saved. */
function PrivateTexts({
	plan: { privateTexts },
	texts,
	onChange,
}: {
	plan: ShootPlan;
	texts: Record<string, string>;
	onChange(texts: Record<string, string>): void;
}) {
	const { t } = useI18n();
	const id = useId();
	if (!privateTexts.length) return null;
	return (
		<fieldset className="flex flex-col gap-2">
			<legend className="mb-1 text-sm font-medium">
				{t("shootAgain.privateText", "Private text")}
			</legend>
			{privateTexts.map(({ id: step, index, field }) => (
				<div key={step} className="flex items-center gap-3">
					<Label
						htmlFor={`${id}${step}`}
						className="w-32 shrink-0 truncate text-[13px] text-muted-foreground"
					>
						{field ?? t("shootAgain.stepNumber", "Step {{index}}", { index })}
					</Label>
					<Input
						id={`${id}${step}`}
						type="password"
						autoComplete="off"
						className="min-w-0 flex-1"
						value={texts[step] ?? ""}
						onChange={({ target }) => onChange({ ...texts, [step]: target.value })}
					/>
				</div>
			))}
			<p className="text-xs leading-relaxed text-muted-foreground">
				{t(
					"shootAgain.privateTextAbout",
					"Showrun never saves it, so it needs it again. Leave a field empty to skip that step.",
				)}
			</p>
		</fieldset>
	);
}

/** What to know and to choose before it begins. */
function Preparation({ onStart }: { onStart(request: Request): Promise<unknown> }) {
	const { t } = useI18n();
	const { plan, problem, load } = useShootPlan();
	const control = useDesktopControl();
	const [choice, setChoice] = useState<RecordingChoice>();
	const [texts, setTexts] = useState<Record<string, string>>({});
	const [newLabels, setNewLabels] = useState(false);
	const [isStarting, setStarting] = useState(false);
	const [failure, setFailure] = useState("");
	const { target, sources } = plan ?? {};
	const page = target?.kind === "web" ? target.url : undefined;
	const isOnDesktop = plan !== undefined && page === undefined;
	const { enabled, missing = [] } = control.state ?? {};
	const programs = missing.map((program) => INSTALL_HINT[program] ?? program).join(", ");
	const canStart =
		page !== undefined || Boolean(sources && (choice ?? sources.match) && !programs);
	const message = failure || problem;

	async function start() {
		setStarting(true);
		setFailure("");
		try {
			await onStart({
				texts: Object.fromEntries(Object.entries(texts).filter(([, text]) => text)),
				...(newLabels ? { newLabels } : {}),
				...(choice ? { record: choice } : {}),
			});
		} catch (error) {
			setFailure(messageOf(error));
			setStarting(false);
		}
	}

	return (
		<>
			<div className="flex flex-col gap-5">
				{page !== undefined && (
					<p className="text-[13px] leading-relaxed">
						{t(
							"shootAgain.webPage",
							"Showrun records {{page}} in a browser of its own. You can keep working meanwhile.",
							{ page },
						)}
					</p>
				)}
				{isOnDesktop &&
					(sources ? (
						<SourcePicker
							plan={plan}
							sources={sources}
							choice={choice}
							onChoose={setChoice}
						/>
					) : (
						<ControlSwitch control={control} onOn={() => void load()} />
					))}
				{enabled && programs && page === undefined && (
					<p className="text-xs text-warning-soft-foreground">
						{t("shootAgain.install", "Install this first: {{programs}}", { programs })}
					</p>
				)}
				{isOnDesktop && (
					<SwitchRow
						label={t("shootAgain.newLabels", "My app is in another language now")}
						about={t(
							"shootAgain.newLabelsAbout",
							"Buttons may say something else, as long as they are where they were.",
						)}
						checked={newLabels}
						onChange={setNewLabels}
					/>
				)}
				{plan && <PrivateTexts plan={plan} texts={texts} onChange={setTexts} />}
				{isOnDesktop && (
					<p className="text-xs leading-relaxed text-muted-foreground">
						{t(
							"shootAgain.usesMouse",
							"Showrun uses your mouse and keyboard while it records. Stop on the recording bar ends it at once.",
						)}
					</p>
				)}
				{message && (
					<p role="alert" className="text-[13px] text-danger">
						{message}
					</p>
				)}
			</div>
			<DialogFooter>
				<Button slot="close" variant="ghost">
					{t("common.actions.cancel", "Cancel")}
				</Button>
				<Button disabled={!canStart || isStarting} onPress={() => void start()}>
					<FilmSlate weight="fill" />
					{t("shootAgain.title", "Shoot again")}
				</Button>
			</DialogFooter>
		</>
	);
}

type Request = Omit<ShootRequest, "projectPath">;

/** How far it is, while the editor is still there. */
function Progress({ status: { phase, progress } }: { status: ShootStatus }) {
	const { t } = useI18n();
	const label =
		phase === "reading"
			? t("shootAgain.reading", "Reading the last take…")
			: phase === "saving"
				? t("shootAgain.saving", "Moving your edits to the new take…")
				: t("shootAgain.recording", "Recording the steps…");
	const box = useRef<HTMLDivElement>(null);
	// The button that had the focus is gone, and Escape needs it in the dialog.
	useEffect(() => box.current?.focus(), []);
	return (
		<>
			<div ref={box} tabIndex={-1} className="outline-none">
				<ProgressBar
					value={(progress ?? 0) * 100}
					isIndeterminate={progress === undefined}
					className="gap-2"
				>
					<Label className="text-[13px]">{label}</Label>
					<ProgressBar.Track>
						<ProgressBar.Fill />
					</ProgressBar.Track>
				</ProgressBar>
			</div>
			<DialogFooter>
				<Button variant="secondary" onPress={stopShooting}>
					{phase === "reading"
						? t("common.actions.cancel", "Cancel")
						: t("shootAgain.stop", "Stop")}
				</Button>
			</DialogFooter>
		</>
	);
}

const stopShooting = () => void window.electronAPI.shootAgain?.stop();

/** Asks what is needed to shoot the open demo again, and starts it. */
export function ShootAgainDialog({ shoot }: { shoot: ShootAgainControls }) {
	const { t } = useI18n();
	const { status, isWorking, isOpen, close } = shoot;
	return (
		<Dialog
			open={isOpen}
			onOpenChange={(open) => {
				if (open) return;
				// A web page goes on behind the editor. The rest is about to need the desktop.
				if (isWorking && !status?.inBrowser) stopShooting();
				close();
			}}
		>
			<DialogContent className="max-w-[460px]">
				<DialogHeader>
					<DialogTitle>{t("shootAgain.title", "Shoot again")}</DialogTitle>
					<DialogDescription className="text-[13px] leading-relaxed text-muted-foreground">
						{t(
							"shootAgain.about",
							"Showrun does the same steps in your app and records them. Your edits move to the new video, and this project stays as it is.",
						)}
					</DialogDescription>
				</DialogHeader>
				{isWorking && status ? (
					<Progress status={status} />
				) : (
					<Preparation
						onStart={async (request) => window.electronAPI.shootAgain?.start(request)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}
