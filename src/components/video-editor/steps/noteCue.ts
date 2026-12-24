// A caption that was made from a step's note is written, not spoken.

const PREFIX = "note-";

export const noteCueId = (stepId: string) => `${PREFIX}${stepId}`;
export const isNoteCue = ({ id }: { id: string }) => id.startsWith(PREFIX);
