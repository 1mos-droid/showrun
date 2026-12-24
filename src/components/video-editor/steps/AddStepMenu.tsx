import { Dropdown, Header } from "@heroui/react";
import { Button } from "@/components/ui/button";
import { SlidingDropdownMenu } from "@/components/ui/dropdown-menu";
import { Plus } from "@/components/ui/icons";
import { useI18n } from "@/contexts/I18nContext";
import type { AgentStepAction } from "@/shared/agentSteps";
import { nameAction, STEP_ICONS } from "./stepNames";

const ANYWHERE = ["click", "move", "drag", "type"] as const;
/** What Showrun can do in an app, and in a browser of its own. */
const IN_APPS = [...ANYWHERE, "keys", "scroll", "wait", "focus_window", "chapter"] as const;
const ON_PAGES = [...ANYWHERE, "scroll", "wait", "navigate", "chapter"] as const;

type Props = {
	isWeb: boolean;
	/** Which step the new one comes after. */
	after: string | null;
	disabled: boolean;
	onAdd(action: AgentStepAction): void;
};

export function AddStepMenu({ isWeb, after, disabled, onAdd }: Props) {
	const { t } = useI18n();
	const label = t("steps.add", "Add a step");
	const actions: readonly AgentStepAction[] = isWeb ? ON_PAGES : IN_APPS;
	return (
		<Dropdown>
			<Button
				isIconOnly
				size="sm"
				variant="ghost"
				aria-label={label}
				title={label}
				disabled={disabled}
			>
				<Plus />
			</Button>
			<Dropdown.Popover placement="bottom end" offset={6} className="max-w-72">
				<SlidingDropdownMenu aria-label={label}>
					<Dropdown.Section>
						<Header className="line-clamp-2">
							{after
								? t("steps.after", "After: {{step}}", { step: after })
								: t("steps.atStart", "At the start")}
						</Header>
						{actions.map((action) => {
							const Icon = STEP_ICONS[action];
							const name = nameAction(action, t);
							return (
								<Dropdown.Item
									key={action}
									id={action}
									textValue={name}
									onAction={() => onAdd(action)}
								>
									<Icon className="size-4 shrink-0 text-muted-foreground" />
									<span>{name}</span>
								</Dropdown.Item>
							);
						})}
					</Dropdown.Section>
				</SlidingDropdownMenu>
			</Dropdown.Popover>
		</Dropdown>
	);
}
