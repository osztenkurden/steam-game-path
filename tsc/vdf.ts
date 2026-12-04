/** A parsed value: a string, a nested object, or the values of a repeated key in encounter order. */
export type VdfValue = string | VdfObject | (string | VdfObject)[];
export interface VdfObject {
	[key: string]: VdfValue;
}

/** A scalar after `coerceValues: true`, following @node-steam/vdf's conversions. */
export type VdfScalar = string | number | boolean | null | undefined;
export type CoercedVdfValue = VdfScalar | CoercedVdfObject | (VdfScalar | CoercedVdfObject)[];
export interface CoercedVdfObject {
	[key: string]: CoercedVdfValue;
}

export interface ParseOptions {
	/** Convert numbers, `true`, `false`, `null` and `undefined` to JavaScript values. Default `false`. */
	coerceValues?: boolean;
}

export interface StringifyOptions {
	/** Default `'\n'`. */
	lineEnding?: '\n' | '\r\n';
}

/** Malformed VDF. `offset` is the character offset where parsing stopped. */
export class VdfSyntaxError extends SyntaxError {
	readonly offset: number;
	constructor(message: string, offset: number) {
		super(`${message} at offset ${offset}`);
		this.name = 'VdfSyntaxError';
		this.offset = offset;
	}
}

type Token = { kind: 'text'; value: string; quoted: boolean } | { kind: '{' } | { kind: '}' };

/**
 * Parses text KeyValues (KV1). Repeated keys become arrays. Platform conditionals such as `[$WIN32]`
 * are skipped, not evaluated, and `#base` / `#include` directives are ignored, not followed.
 */
export function parse(text: string, options?: ParseOptions & { coerceValues?: false }): VdfObject;
export function parse(text: string, options: ParseOptions & { coerceValues: true }): CoercedVdfObject;
export function parse(text: string, options?: ParseOptions): VdfObject | CoercedVdfObject;
export function parse(text: string, options: ParseOptions = {}): VdfObject | CoercedVdfObject {
	if (typeof text !== 'string') throw new TypeError('VDF input must be a string');
	let offset = 0;
	const fail = (message: string): never => {
		throw new VdfSyntaxError(message, offset);
	};
	const next = (): Token | undefined => {
		while (offset < text.length) {
			if (/\s/.test(text[offset]!)) {
				offset++;
			} else if (text.startsWith('//', offset)) {
				const end = text.indexOf('\n', offset + 2);
				offset = end === -1 ? text.length : end + 1;
			} else if (text.startsWith('/*', offset)) {
				const end = text.indexOf('*/', offset + 2);
				if (end === -1) fail('Unterminated block comment');
				offset = end + 2;
			} else break;
		}
		if (offset === text.length) return undefined;
		const first = text[offset++]!;
		if (first === '{' || first === '}') return { kind: first };
		if (first === '"') {
			let value = '';
			while (offset < text.length) {
				const char = text[offset++]!;
				if (char === '"') return { kind: 'text', value, quoted: true };
				if (char === '\\') {
					if (offset === text.length) fail('Unterminated escape');
					const escaped = text[offset++]!;
					switch (escaped) {
						case '\\':
						case '"':
							value += escaped;
							break;
						case 'n':
							value += '\n';
							break;
						case 'r':
							value += '\r';
							break;
						case 't':
							value += '\t';
							break;
						default:
							value += '\\' + escaped;
					}
				} else value += char;
			}
			return fail('Unterminated quoted string');
		}
		const start = offset - 1;
		while (offset < text.length && !/[\s{}"]/.test(text[offset]!)) offset++;
		return { kind: 'text', value: text.slice(start, offset), quoted: false };
	};
	const isConditional = (token: Token | undefined): boolean =>
		token?.kind === 'text' && !token.quoted && token.value.startsWith('[') && token.value.endsWith(']');

	let pending: Token | undefined;
	const take = (): Token | undefined => {
		const token = pending ?? next();
		pending = undefined;
		return token;
	};

	type Item = VdfScalar | CoercedVdfObject;
	const root: CoercedVdfObject = {};
	const stack = [root];
	let current = root;
	for (let key = take(); key; key = take()) {
		if (key.kind === '}') {
			if (stack.length === 1) fail('Unexpected closing brace');
			stack.pop();
			current = stack[stack.length - 1]!;
			continue;
		}
		if (key.kind !== 'text') return fail('Expected a key');
		if (isConditional(key)) continue; // after a closing brace: } [$WIN32]
		if (!key.quoted && key.value.startsWith('#')) {
			take(); // the directive's file name
			continue;
		}
		let token = take();
		if (isConditional(token)) token = take(); // "key" [$WIN32] { ... }
		if (!token || token.kind === '}') return fail(`Expected a value or opening brace after "${key.value}"`);
		const value: Item = token.kind === '{' ? {} : options.coerceValues ? coerce(token.value) : token.value;
		const after = next(); // "key" "value" [$WIN32]
		if (!isConditional(after)) pending = after;
		if (Object.hasOwn(current, key.value)) {
			const previous = current[key.value];
			if (Array.isArray(previous)) previous.push(value);
			else current[key.value] = [previous as Item, value];
		} else {
			// Define own data properties, including __proto__, without invoking setters.
			Object.defineProperty(current, key.value, { value, enumerable: true, writable: true, configurable: true });
		}
		if (token.kind === '{') {
			current = value as CoercedVdfObject;
			stack.push(current);
		}
	}
	if (stack.length !== 1) fail('Unclosed object');
	return root;
}

/**
 * Writes text KeyValues (KV1) with tab indentation. Array values are written as a repeated key.
 * Backslashes and double quotes are escaped, so `parse(stringify(object))` returns an equal object.
 */
export function stringify(object: VdfObject, options: StringifyOptions = {}): string {
	if (!isObject(object)) throw new TypeError('VDF root must be an object');
	const eol = options.lineEnding ?? '\n';
	if (eol !== '\n' && eol !== '\r\n') throw new TypeError("lineEnding must be '\n' or '\r\n'");
	const lines: string[] = [];
	const open = new Set<object>();
	const write = (node: VdfObject, depth: number): void => {
		open.add(node);
		const indent = '\t'.repeat(depth);
		for (const [key, value] of Object.entries(node)) {
			for (const item of Array.isArray(value) ? value : [value]) {
				if (typeof item === 'string') lines.push(`${indent}${quote(key)}\t${quote(item)}`);
				else if (isObject(item)) {
					if (open.has(item)) throw new TypeError(`VDF object "${key}" contains itself`);
					lines.push(`${indent}${quote(key)}`, `${indent}{`);
					write(item, depth + 1);
					lines.push(`${indent}}`);
				} else throw new TypeError(`VDF value of "${key}" must be a string, an object, or an array of them`);
			}
		}
		open.delete(node);
	};
	write(object, 0);
	return lines.join(eol) + eol;
}

function isObject(value: unknown): value is VdfObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function quote(text: string): string {
	return `"${text.replace(/[\\"]/g, '\\$&')}"`;
}

// Retain @node-steam/vdf's scalar conversions for compatibility with its parse tests.
function coerce(value: string): VdfScalar {
	if (value !== '' && !Number.isNaN(Number(value))) return Number(value);
	switch (value) {
		case 'true':
			return true;
		case 'false':
			return false;
		case 'null':
			return null;
		case 'undefined':
			return undefined;
		default:
			return value;
	}
}
