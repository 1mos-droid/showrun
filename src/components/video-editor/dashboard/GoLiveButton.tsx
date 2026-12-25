import { orderLive } from "@/components/live/useLive";
import { Button } from "@/components/ui/button";
import { useScopedT } from "@/contexts/I18nContext";

/** Shows a window with Showrun's look while someone uses it, in a call or a stream. */
export function GoLiveButton({
	busy,
	run,
}: {
	busy: boolean;
	run: (action: () => Promise<void>) => Promise<void>;
}) {
	const t = useScopedT("live");
	return (
		<Button
			variant="ghost"
			size="sm"
			disabled={busy}
			title={t("goLiveAbout")}
			aria-label={t("goLive")}
			onPress={() =>
				void run(async () => {
					await orderLive({ do: "start" });
				})
			}
			className="showrun-live-key pointer-events-auto gap-2 rounded-lg text-[13px]"
		>
			<span aria-hidden="true" className="size-2 rounded-full bg-[var(--showrun-tally)]" />
			{t("goLive")}
		</Button>
	);
}
