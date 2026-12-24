import { expect, it } from "vitest";
import { splitTakeName } from "./takeName";

it("knows which demo a take belongs to", () => {
	expect(splitTakeName("Demo")).toEqual({ demo: "Demo", take: 1 });
	expect(splitTakeName("Demo (take 12)")).toEqual({ demo: "Demo", take: 12 });
	expect(splitTakeName("(take 2)")).toEqual({ demo: "(take 2)", take: 1 });
});
