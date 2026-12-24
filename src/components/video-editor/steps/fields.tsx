import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Input, TextArea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type FieldProps = {
	label: string;
	value: string;
	hint?: ReactNode;
	/** Shown in place of the hint. */
	problem?: string;
	placeholder?: string;
	disabled?: boolean;
	isLong?: boolean;
	type?: "text" | "number";
	/** Sees a key before the field does. Returns the new text when the key was for it. */
	onKey?(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): string | null;
	onSave(value: string): void;
};

/** A text that is saved once someone is done with it: on Enter, or when they go on. */
export function SavedField({
	label,
	value,
	hint,
	problem,
	placeholder,
	disabled,
	isLong,
	type = "text",
	onKey,
	onSave,
}: FieldProps) {
	const id = useId();
	const [draft, setDraft] = useState(value);
	const isGivenUp = useRef(false);
	useEffect(() => setDraft(value), [value]);
	const about = problem ?? hint;
	const field = {
		id,
		value: draft,
		placeholder,
		disabled,
		"aria-describedby": about ? `${id}-about` : undefined,
		"aria-invalid": problem ? true : undefined,
		onChange: ({ target }: { target: { value: string } }) => setDraft(target.value),
		onBlur: () => {
			if (isGivenUp.current) setDraft(value);
			else if (draft !== value) onSave(draft);
			isGivenUp.current = false;
		},
		onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
			// Someone is still putting a character together.
			if (event.nativeEvent.isComposing) return;
			const taken = onKey?.(event) ?? null;
			if (taken !== null) {
				event.preventDefault();
				event.stopPropagation();
				setDraft(taken);
				if (taken !== value) onSave(taken);
			} else if (event.key === "Enter" && !event.shiftKey) {
				event.preventDefault();
				event.currentTarget.blur();
			} else if (event.key === "Escape") {
				isGivenUp.current = true;
				event.currentTarget.blur();
			}
		},
	};
	return (
		<div className="flex min-w-0 flex-1 flex-col gap-1.5">
			<Label htmlFor={id} className="text-xs text-muted-foreground">
				{label}
			</Label>
			{isLong ? (
				<TextArea {...field} rows={2} className="w-full resize-none" />
			) : (
				<Input {...field} type={type} className="w-full" />
			)}
			{about && (
				<p
					id={`${id}-about`}
					className={`text-xs leading-relaxed ${problem ? "text-warning-soft-foreground" : "text-muted-foreground"}`}
				>
					{about}
				</p>
			)}
		</div>
	);
}
