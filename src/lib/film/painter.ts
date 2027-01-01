import { clamp } from "./motion";
import { CAMERA, type Matrix, seen } from "./space";

// Draws the sheets of a film in order, with the blur that a camera gives to
// what moves, and sharp edges at every angle.

export type Color = readonly [number, number, number];

/** Something flat with round corners, in points of its own plane. */
export type Sheet = {
	on: Matrix;
	/** Its middle and its size. */
	x: number;
	y: number;
	width: number;
	height: number;
	radius?: number;
	opacity?: number;
	/** A picture, and the part of it that shows, as shares. */
	picture?: Picture;
	part?: { x: number; y: number; width: number; height: number };
	/** Fills it, or tints a picture that only has a shape. */
	color?: Color;
	/** Draws only the edge, this thick. */
	line?: number;
	/** Soft all over, in pixels of the film. */
	blur?: number;
	/** Sharp only around a place on the sheet, and softer with every point away from it. */
	focus?: { x: number; y: number; sharp: number; softness: number };
	/** 1 leaves a picture as bright as it is. */
	light?: number;
	/** Light that falls on its edge. */
	rim?: number;
	/** Only a soft cloud of its colour, this soft. Without a colour it is a shadow. */
	shadow?: number;
};

export type Picture = { texture: WebGLTexture; width: number; height: number; isShape: boolean };

export type Backdrop = { color: Color; glow: Color; x: number; y: number };
/** What a film shows at a moment. */
export type View = { backdrop: Backdrop; sheets: Sheet[] };

const BLACK: Color = [0, 0, 0];
const WHITE: Color = [1, 1, 1];

/** A sheet moves less than this, in pixels, from one drawing to the next. */
const SMOOTH = 5;
const MOST_DRAWINGS = 14;
/** How many places of a picture a blur looks at, in all drawings together. */
const MOST_PLACES = 24;

const SHEET_VERTEX = `#version 300 es
uniform mat4 on; uniform vec4 box; uniform vec2 screen; uniform float camera; uniform float grow;
out vec2 at;
void main() {
	vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
	at = corner * (box.zw * 0.5 + grow);
	vec4 point = on * vec4(box.xy + at, 0.0, 1.0);
	gl_Position = vec4(point.x / screen.x * 2.0, point.y / screen.y * 2.0, 0.0, 1.0 - point.z / camera);
}`;

const SHEET_FRAGMENT = `#version 300 es
precision highp float;
uniform vec4 box; uniform vec4 part; uniform vec3 color; uniform vec4 focus; uniform vec2 size;
uniform float radius, opacity, line, blur, light, rim, shadow, perPoint;
uniform int kind, places; uniform float turn; // 0 colour, 1 picture, 2 shape
uniform sampler2D picture;
in vec2 at; out vec4 result;

float edge(vec2 p, vec2 half_, float r) {
	vec2 q = abs(p) - half_ + r;
	return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

// Keeps letters crisp when a recording is enlarged.
vec4 enlarged(vec2 uv) {
	vec2 spot = uv * size, middle = floor(spot - 0.5) + 0.5, f = spot - middle;
	vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
	vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
	vec2 w12 = w1 + w2, t0 = (middle - 1.0) / size, t3 = (middle + 2.0) / size;
	vec2 t12 = (middle + w2 / w12) / size;
	vec4 sum = textureLod(picture, vec2(t12.x, t0.y), 0.0) * w12.x * w0.y
		+ textureLod(picture, vec2(t0.x, t12.y), 0.0) * w0.x * w12.y
		+ textureLod(picture, t12, 0.0) * w12.x * w12.y
		+ textureLod(picture, vec2(t3.x, t12.y), 0.0) * w3.x * w12.y
		+ textureLod(picture, vec2(t12.x, t3.y), 0.0) * w12.x * w3.y;
	float weight = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
	return clamp(sum / weight, 0.0, 1.0);
}

vec4 soft(vec2 uv, float amount, vec2 texel) {
	// A wide blur takes coarser copies of the picture, so few places are enough.
	// Every drawing of a moving picture looks at other places.
	float count = float(places), level = max(0.0, log2(amount * 1.5 / sqrt(count)));
	float angle = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + turn) * 6.2832;
	vec4 sum = vec4(0.0);
	for (int i = 0; i < places; i++) {
		float r = sqrt((float(i) + 0.5) / count), a = float(i) * 2.39996 + angle;
		sum += textureLod(picture, uv + vec2(cos(a), sin(a)) * r * amount * texel, level);
	}
	return sum / count;
}

void main() {
	vec2 half_ = box.zw * 0.5;
	float d = edge(at, half_, min(radius, min(half_.x, half_.y)));
	if (shadow > 0.0) {
		float s = clamp(0.5 - d / (2.6 * shadow), 0.0, 1.0);
		result = vec4(color, opacity * s * s * (3.0 - 2.0 * s));
		return;
	}
	float pixel = max(fwidth(d), 1e-4);
	float inside = clamp(0.5 - d / pixel, 0.0, 1.0);
	// Most of a soft cloud or a thin ring is empty.
	if (line > 0.0) inside *= clamp(0.5 + (d + line) / pixel, 0.0, 1.0);
	if (inside <= 0.0) discard;
	vec4 paint = vec4(color, 1.0);
	if (kind > 0) {
		vec2 uv = part.xy + (at / box.zw + 0.5) * part.zw;
		vec2 dx = dFdx(uv), dy = dFdy(uv);
		float away = max(0.0, length(at - focus.xy) - focus.z) * focus.w;
		float amount = blur + min(away, 26.0);
		vec2 texel = vec2(length(vec2(dx.x, dy.x)), length(vec2(dx.y, dy.y)));
		vec2 dense = vec2(length(dx * size), length(dy * size));
		if (amount > 0.6) paint = soft(uv, amount, texel);
		else if (kind == 1 && max(dense.x, dense.y) < 0.9) paint = enlarged(uv);
		else paint = textureGrad(picture, uv, dx, dy);
		if (kind == 2) paint = vec4(color, paint.a);
		else paint.rgb *= light;
	}
	if (rim > 0.0) {
		float glint = clamp(1.0 + d / (1.5 * max(1.0, pixel)), 0.0, 1.0);
		paint.rgb = mix(paint.rgb, vec3(1.0), glint * rim * (0.35 + 0.65 * clamp(0.5 - at.y / box.w, 0.0, 1.0)));
	}
	result = vec4(paint.rgb, paint.a * inside * opacity);
}`;

const WHOLE_VERTEX = `#version 300 es
out vec2 spot;
void main() {
	spot = vec2(gl_VertexID & 1, gl_VertexID >> 1);
	gl_Position = vec4(spot * 2.0 - 1.0, 0.0, 1.0);
}`;

const BACKDROP_FRAGMENT = `#version 300 es
precision highp float;
uniform vec3 color, glow; uniform vec2 middle, shape;
in vec2 spot; out vec4 result;
void main() {
	float far = length((spot - middle) * shape);
	float share = exp(-far * far * 2.2);
	result = vec4(mix(color, glow, share), 1.0);
}`;

const COPY_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D picture; uniform float share, grain;
in vec2 spot; out vec4 result;
float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
	vec3 paint = texture(picture, spot).rgb * share;
	// Without it, soft light shows steps.
	paint += grain * (noise(gl_FragCoord.xy) - 0.5) / 255.0;
	result = vec4(paint, 1.0);
}`;

type Program = { program: WebGLProgram; at(name: string): WebGLUniformLocation | null };

export class Painter {
	private readonly gl: WebGL2RenderingContext;
	private readonly sheet: Program;
	private readonly backdrop: Program;
	private readonly copy: Program;
	private readonly one: { frame: WebGLFramebuffer; texture: WebGLTexture };
	private readonly sum: { frame: WebGLFramebuffer; texture: WebGLTexture };
	private readonly last: { frame: WebGLFramebuffer; texture: WebGLTexture };
	private readonly sharpness: number;
	private readonly anisotropy: EXT_texture_filter_anisotropic | null;

	constructor(
		canvas: HTMLCanvasElement | OffscreenCanvas,
		readonly width: number,
		readonly height: number,
		/** Pixels in one point. */
		private readonly scale: number,
	) {
		canvas.width = width;
		canvas.height = height;
		const gl = canvas.getContext("webgl2", {
			alpha: false,
			antialias: false,
			preserveDrawingBuffer: true,
		}) as WebGL2RenderingContext | null;
		if (!gl?.getExtension("EXT_color_buffer_float"))
			throw new Error("This computer can't draw a film: WebGL 2 is missing.");
		this.gl = gl;
		gl.getExtension("OES_texture_float_linear");
		this.anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
		this.sharpness = this.anisotropy
			? Math.min(8, gl.getParameter(this.anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT))
			: 1;
		gl.bindVertexArray(gl.createVertexArray());
		this.sheet = this.compile(SHEET_VERTEX, SHEET_FRAGMENT);
		this.backdrop = this.compile(WHOLE_VERTEX, BACKDROP_FRAGMENT);
		this.copy = this.compile(WHOLE_VERTEX, COPY_FRAGMENT);
		this.one = this.target(gl.RGBA8, gl.UNSIGNED_BYTE);
		this.sum = this.target(gl.RGBA16F, gl.HALF_FLOAT);
		this.last = this.target(gl.RGBA8, gl.UNSIGNED_BYTE);
	}

	private compile(vertex: string, fragment: string): Program {
		const { gl } = this;
		const program = gl.createProgram();
		for (const [kind, text] of [
			[gl.VERTEX_SHADER, vertex],
			[gl.FRAGMENT_SHADER, fragment],
		] as const) {
			const shader = gl.createShader(kind);
			if (!shader) throw new Error("This computer can't draw a film.");
			gl.shaderSource(shader, text);
			gl.compileShader(shader);
			gl.attachShader(program, shader);
			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
				throw new Error(`The film's drawing failed: ${gl.getShaderInfoLog(shader)}`);
		}
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS))
			throw new Error(`The film's drawing failed: ${gl.getProgramInfoLog(program)}`);
		const places = new Map<string, WebGLUniformLocation | null>();
		return {
			program,
			at(name) {
				if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
				return places.get(name) ?? null;
			},
		};
	}

	private target(format: number, type: number) {
		const { gl } = this;
		const texture = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texImage2D(gl.TEXTURE_2D, 0, format, this.width, this.height, 0, gl.RGBA, type, null);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		const frame = gl.createFramebuffer();
		gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
		return { frame, texture };
	}

	/** A picture to draw. Give the last one again to fill it with something new. */
	load(
		from: TexImageSource,
		size: { width: number; height: number },
		known?: Picture,
		isShape = false,
	) {
		const { gl } = this;
		const picture = known ?? { texture: gl.createTexture(), ...size, isShape };
		Object.assign(picture, size);
		gl.bindTexture(gl.TEXTURE_2D, picture.texture);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
		gl.generateMipmap(gl.TEXTURE_2D);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		if (this.anisotropy)
			gl.texParameterf(
				gl.TEXTURE_2D,
				this.anisotropy.TEXTURE_MAX_ANISOTROPY_EXT,
				this.sharpness,
			);
		return picture;
	}

	forget(picture: Picture) {
		this.gl.deleteTexture(picture.texture);
	}

	private drawBackdrop({ color, glow, x, y }: Backdrop) {
		const { gl, backdrop } = this;
		gl.disable(gl.BLEND);
		gl.useProgram(backdrop.program);
		gl.uniform3fv(backdrop.at("color"), color);
		gl.uniform3fv(backdrop.at("glow"), glow);
		gl.uniform2f(backdrop.at("middle"), x, y);
		gl.uniform2f(backdrop.at("shape"), this.width / this.height, 1);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
	}

	private drawSheet(sheet: Sheet) {
		const { gl } = this;
		const { at } = this.sheet;
		const { shadow = 0, opacity = 1, picture, part, focus } = sheet;
		const { color = shadow ? BLACK : WHITE } = sheet;
		if (opacity <= 0.002) return;
		gl.uniformMatrix4fv(at("on"), false, sheet.on);
		gl.uniform4f(at("box"), sheet.x, sheet.y, sheet.width, sheet.height);
		gl.uniform2f(at("screen"), this.width / this.scale, this.height / this.scale);
		gl.uniform1f(at("camera"), CAMERA);
		gl.uniform1f(at("grow"), shadow ? shadow * 1.4 : 1.5);
		gl.uniform1f(at("shadow"), shadow);
		gl.uniform1f(at("radius"), sheet.radius ?? 0);
		gl.uniform1f(at("opacity"), opacity);
		gl.uniform1f(at("line"), sheet.line ?? 0);
		gl.uniform1f(at("blur"), (sheet.blur ?? 0) * this.scale);
		gl.uniform1f(at("light"), sheet.light ?? 1);
		gl.uniform1f(at("rim"), sheet.rim ?? 0);
		gl.uniform3fv(at("color"), color);
		gl.uniform4f(
			at("focus"),
			focus?.x ?? 0,
			focus?.y ?? 0,
			focus?.sharp ?? 1e6,
			(focus?.softness ?? 0) * this.scale,
		);
		gl.uniform1i(at("kind"), !picture ? 0 : picture.isShape ? 2 : 1);
		if (picture) {
			gl.bindTexture(gl.TEXTURE_2D, picture.texture);
			gl.uniform2f(at("size"), picture.width, picture.height);
			const { x, y, width, height } = part ?? { x: 0, y: 0, width: 1, height: 1 };
			gl.uniform4f(at("part"), x, y, width, height);
		}
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
	}

	private drawView({ backdrop, sheets }: View, index: number, count: number) {
		const { gl } = this;
		// What it drew last can't be drawn on.
		gl.bindTexture(gl.TEXTURE_2D, null);
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.one.frame);
		gl.viewport(0, 0, this.width, this.height);
		this.drawBackdrop(backdrop);
		gl.enable(gl.BLEND);
		gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
		gl.useProgram(this.sheet.program);
		gl.uniform1i(this.sheet.at("places"), Math.round(clamp(MOST_PLACES / count, 5, 14)));
		gl.uniform1f(this.sheet.at("turn"), index * 0.618);
		for (const sheet of sheets) this.drawSheet(sheet);
	}

	private copyTo(from: WebGLTexture, to: WebGLFramebuffer, share: number, grain: number) {
		const { gl, copy } = this;
		gl.bindFramebuffer(gl.FRAMEBUFFER, to);
		gl.useProgram(copy.program);
		gl.bindTexture(gl.TEXTURE_2D, from);
		gl.uniform1f(copy.at("share"), share);
		gl.uniform1f(copy.at("grain"), grain);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
	}

	/**
	 * Draws one picture of the film. `look` gives what there is to see at a share
	 * of the time that the picture is exposed, from 0 to 1.
	 */
	paint(look: (share: number) => View): void {
		const { gl } = this;
		const [first, end] = [look(0), look(1)];
		const count = clampCount(farthestMove(first.sheets, end.sheets) * this.scale);
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.sum.frame);
		gl.clearColor(0, 0, 0, 0);
		gl.clear(gl.COLOR_BUFFER_BIT);
		for (let index = 0; index < count; index++) {
			this.drawView(index ? look(index / count) : first, index, count);
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.ONE, gl.ONE);
			this.copyTo(this.one.texture, this.sum.frame, 1, 0);
		}
		gl.disable(gl.BLEND);
		this.copyTo(this.sum.texture, this.last.frame, 1 / count, 1.6);
	}

	/** The picture that was just drawn, from its top row to the bottom. */
	read(into: Uint8Array): void {
		const { gl } = this;
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.last.frame);
		// Down is positive in the film's room, so the rows are already in this order.
		gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, into);
	}
}

const clampCount = (pixels: number) =>
	Math.min(MOST_DRAWINGS, Math.max(1, Math.ceil(pixels / SMOOTH)));

/** How far the corners of the sheets go, in points. Sheets keep their order from drawing to drawing. */
export function farthestMove(before: readonly Sheet[], after: readonly Sheet[]): number {
	let most = 0;
	for (const [index, sheet] of before.entries()) {
		const next = after[index];
		if (!next || ((sheet.opacity ?? 1) < 0.02 && (next.opacity ?? 1) < 0.02)) continue;
		for (const [right, down] of [
			[-0.5, -0.5],
			[0.5, -0.5],
			[-0.5, 0.5],
			[0.5, 0.5],
		]) {
			const [from, to] = [sheet, next].map((one) =>
				seen(one.on, one.x + right * one.width, one.y + down * one.height),
			);
			// What is far outside moves a lot without anyone seeing it.
			most = Math.max(most, Math.min(400, Math.hypot(to.x - from.x, to.y - from.y)));
		}
	}
	return most;
}
