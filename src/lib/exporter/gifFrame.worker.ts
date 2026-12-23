import { encodeGifFrame, type GifFrame } from "./gifFrameEncoder";

export interface EncodedGifFrame {
	index: number;
	bytes: Uint8Array<ArrayBuffer>;
}

self.onmessage = ({ data: frame }: MessageEvent<GifFrame>) => {
	const encoded: EncodedGifFrame = { index: frame.index, bytes: encodeGifFrame(frame) };
	self.postMessage(encoded, { transfer: [encoded.bytes.buffer] });
};
