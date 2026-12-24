import { Button } from "@/components/ui/button";
import { FilmSlate } from "@/components/ui/icons";
import { useI18n } from "@/contexts/I18nContext";
import type { ShootAgainControls } from "./useShootAgain";

/** Shows when the open recording has steps that Showrun can do again. */
export function ShootAgainButton({
	shoot: { isPossible, isReady, begin },
	disabled,
}: {
	shoot: ShootAgainControls;
	disabled?: boolean;
}) {
	const { t } = useI18n();
	if (!isPossible) return null;
	const label = t("shootAgain.title", "Shoot again");
	return (
		<Button
			variant="secondary"
			size="sm"
			className="h-9 gap-2"
			title={label}
			disabled={disabled || !isReady}
			onPress={() => void begin()}
		>
			<FilmSlate />
			<span className="editor-header-button-label">{label}</span>
		</Button>
	);
}
