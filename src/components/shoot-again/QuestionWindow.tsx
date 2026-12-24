import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/contexts/I18nContext";
import {
	describePlace,
	describeProblem,
	type ShootAnswer,
	type ShootQuestion,
	type ShootStatus,
} from "@/shared/shootAgain";
import { describeStep, type Words } from "@/shared/stepWords";
import { LastTakePicture } from "./LastTakePicture";
import styles from "./QuestionWindow.module.css";
import { useShootStatus } from "./useShootStatus";

/** How long someone has to put the mouse on a button. */
const POINT_SECONDS = 3;

/** What an answer is called, which depends on what went wrong. */
function nameOf(answer: ShootAnswer["do"], kind: ShootQuestion["kind"], t: Words): string {
	switch (answer) {
		case "again":
			if (kind === "mouse") return t("shootAgain.goOn", "Go on");
			if (kind === "failed") return t("shootAgain.tryAgain", "Try again");
			return t("shootAgain.lookAgain", "Look again");
		case "same place":
			if (kind === "start") return t("shootAgain.startAnyway", "Start anyway");
			if (kind === "missing") return t("shootAgain.oldPlace", "Use the old place");
			return t("shootAgain.goOnAnyway", "Go on anyway");
		case "label":
			return t("shootAgain.otherName", "Other name…");
		case "point":
			return t("shootAgain.pointAtIt", "Point at it");
		case "skip":
			return kind === "outside"
				? t("shootAgain.didIt", "I did it, go on")
				: t("shootAgain.skipStep", "Skip step");
		case "stop":
			return t("shootAgain.stop", "Stop");
	}
}

/** What the button says now, typed by the person. */
function NewName({ onName, onBack }: { onName(name: string): void; onBack(): void }) {
	const { t } = useI18n();
	const [name, setName] = useState("");
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (name.trim()) onName(name.trim());
	};
	return (
		<form className="flex flex-col gap-2" onSubmit={submit}>
			<Label htmlFor="new-name">{t("shootAgain.newName", "What does it say now?")}</Label>
			<Input
				id="new-name"
				autoFocus
				value={name}
				onChange={(event) => setName(event.target.value)}
				onKeyDown={(event) => event.key === "Escape" && onBack()}
			/>
			<div className={styles.actions}>
				<Button variant="secondary" onPress={onBack}>
					{t("shootAgain.back", "Back")}
				</Button>
				<Button type="submit" disabled={!name.trim()}>
					{t("shootAgain.useIt", "Use it")}
				</Button>
			</div>
		</form>
	);
}

/** Counts down while the person puts the mouse on the button. */
function Pointing({ onTime, onBack }: { onTime(): void; onBack(): void }) {
	const { t } = useI18n();
	const [seconds, setSeconds] = useState(POINT_SECONDS);
	const end = useRef(onTime);
	end.current = onTime;
	useEffect(() => {
		if (seconds === 0) return end.current();
		const timer = window.setTimeout(() => setSeconds(seconds - 1), 1000);
		return () => window.clearTimeout(timer);
	}, [seconds]);
	return (
		<div className="flex items-center gap-3">
			<span className={styles.countdown} role="timer">
				{seconds}
			</span>
			<p className="flex-1 text-[13px] leading-snug">
				{t("shootAgain.pointNow", "Put the mouse on it and keep it there.")}
			</p>
			<Button size="sm" variant="secondary" onPress={onBack}>
				{t("shootAgain.back", "Back")}
			</Button>
		</div>
	);
}

function Question({ status, question }: { status: ShootStatus; question: ShootQuestion }) {
	const { t } = useI18n();
	const [mode, setMode] = useState<"answers" | "naming" | "pointing">("answers");
	const [isSent, setSent] = useState(false);
	const [notice, setNotice] = useState("");
	const { id, kind, step, picture, answers } = question;
	const maybe = "maybe" in question ? question.maybe : undefined;

	async function send(answer: ShootAnswer) {
		setSent(true);
		setNotice("");
		try {
			await window.electronAPI.shootAgain?.answer(id, answer);
		} catch (error) {
			setNotice(error instanceof Error ? error.message : String(error));
			setSent(false);
		}
	}

	async function sendPoint() {
		setMode("answers");
		const at = await window.electronAPI.shootAgain?.pointer().catch(() => null);
		if (at) await send({ do: "point", at });
		else setNotice(t("shootAgain.pointOutside", "That is outside the recorded part."));
	}

	function choose(answer: ShootAnswer["do"]) {
		setNotice("");
		if (answer === "label") setMode("naming");
		else if (answer === "point") setMode("pointing");
		else void send({ do: answer });
	}

	const [first, ...others] = answers.filter((answer) => answer !== "stop");
	const button = (answer: ShootAnswer["do"], variant: "default" | "secondary" | "ghost") => (
		<Button
			key={answer}
			variant={variant}
			size={variant === "ghost" ? "sm" : "default"}
			disabled={isSent}
			onPress={() => choose(answer)}
		>
			{nameOf(answer, kind, t)}
		</Button>
	);

	return (
		<div className={styles.card} role="alertdialog" aria-labelledby="problem">
			<div className={styles.header}>
				<span className={styles.place}>
					{status.step
						? describePlace(status.step, t)
						: t("shootAgain.beforeStart", "Before the recording starts")}
				</span>
				<Button
					size="sm"
					variant="destructive-soft"
					disabled={isSent}
					onPress={() => void send({ do: "stop" })}
				>
					{nameOf("stop", kind, t)}
				</Button>
			</div>
			<p id="problem" className={styles.problem}>
				{describeProblem(question, t)}
			</p>
			{picture && (
				<figure className="flex flex-col gap-1.5">
					<LastTakePicture
						url={picture.url}
						at={picture.at}
						box={step.box}
						alt={describeStep(step, t)}
					/>
					<figcaption className="text-[11px] text-muted-foreground">
						{t("shootAgain.lastTake", "In the last take")}
					</figcaption>
				</figure>
			)}
			{notice && (
				<p role="status" className="text-xs text-warning">
					{notice}
				</p>
			)}
			{mode === "naming" ? (
				<NewName
					onName={(label) => void send({ do: "label", label })}
					onBack={() => setMode("answers")}
				/>
			) : mode === "pointing" ? (
				<Pointing onTime={() => void sendPoint()} onBack={() => setMode("answers")} />
			) : (
				<>
					<div className={styles.actions}>
						{maybe && (
							<Button
								disabled={isSent}
								onPress={() => void send({ do: "label", label: maybe })}
							>
								<span className="truncate">
									{t("shootAgain.useName", "Use “{{name}}”", { name: maybe })}
								</span>
							</Button>
						)}
						{first && button(first, maybe ? "secondary" : "default")}
					</div>
					{others.length > 0 && (
						<div className={styles.others}>
							{others.map((answer) => button(answer, "ghost"))}
						</div>
					)}
				</>
			)}
		</div>
	);
}

/** The small window that asks what to do when a step can't be done. */
export function QuestionWindow() {
	const status = useShootStatus();
	const question = status?.question;
	const frame = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!frame.current) return;
		const observer = new ResizeObserver(([{ target }]) => {
			const { height } = target.getBoundingClientRect();
			if (height > 0) window.electronAPI?.shootAgain?.setQuestionHeight(Math.ceil(height));
		});
		observer.observe(frame.current);
		return () => observer.disconnect();
	}, []);
	return (
		<div className={`dark ${styles.window}`} data-theme="dark">
			<div ref={frame} className={question && styles.frame}>
				{status && question && (
					<Question key={question.id} status={status} question={question} />
				)}
			</div>
		</div>
	);
}
