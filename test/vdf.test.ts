import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parse, stringify, VdfSyntaxError, type VdfObject } from '../tsc/vdf.ts';
import { getGamePath, getSteamLibraries } from '../tsc/index.ts';
import { createFakeSteam } from './helpers/fakeSteam.ts';

describe('VDF parser', () => {
	describe('compatibility with the former VDF dependency', () => {
		// Reworked from @node-steam/vdf's MIT-licensed parse tests; see vdf.LICENSE and docs/vdf.md.
		// @node-steam/vdf converts scalars, so these tests opt in to coerceValues.
		const parseCoerced = (text: string) => parse(text, { coerceValues: true });
		const scalars = [
			{ label: 'text', input: 'Steam library', expected: 'Steam library' },
			{ label: 'empty string', input: '', expected: '' },
			{ label: 'true', input: 'true', expected: true },
			{ label: 'false', input: 'false', expected: false },
			{ label: 'integer', input: '529', expected: 529 },
			{ label: 'decimal', input: '2307.1997', expected: 2307.1997 },
			{ label: 'null', input: 'null', expected: null },
			{ label: 'undefined', input: 'undefined', expected: undefined }
		];

		for (const { label, input, expected } of scalars) {
			it(`parses ${label} alongside another property`, () => {
				const source = `"label" "Library settings"\n"value" "${input}"\n`;
				assert.deepEqual(parseCoerced(source), { label: 'Library settings', value: expected });
			});
		}

		it('ignores a multiline block comment between properties', () => {
			const source = `
				"label" "Library settings"
				/**
				 * A comment separating two entries.
				 */
				"size" "2307.1997"
			`;
			assert.deepEqual(parseCoerced(source), { label: 'Library settings', size: 2307.1997 });
		});

		for (const nested of [false, true]) {
			it(`parses ${nested ? 'two levels' : 'one level'} of objects with typed values`, () => {
				const child = nested ? `"backup"\n{\n"enabled" "false"\n"size" "925"\n}` : '';
				const source = `
					"label" "Library settings"
					"library"
					{
						"enabled" "true"
						"size" "529"
						${child}
					}
				`;
				assert.deepEqual(parseCoerced(source), {
					label: 'Library settings',
					library: {
						enabled: true,
						size: 529,
						...(nested ? { backup: { enabled: false, size: 925 } } : {})
					}
				});
			});
		}
	});

	it('accepts BOM, CRLF, inline objects and unquoted tokens', () => {
		assert.deepEqual(parse('\uFEFFRoot { NAME value\r\n nested { "" "" } } other /some/path'), {
			Root: { NAME: 'value', nested: { '': '' } },
			other: '/some/path'
		});
	});

	it('handles comments between tokens without interpreting comments inside strings', () => {
		assert.deepEqual(
			parse('// before\nkey /* value follows */ "http://host/*literal*/" // after\nempty { /* empty */ }'),
			{
				key: 'http://host/*literal*/',
				empty: {}
			}
		);
		assert.deepEqual(parse(' // EOF'), {});
	});

	it('decodes escaped Windows drive and UNC paths, quotes and control characters', () => {
		assert.deepEqual(
			parse(
				String.raw`"drive" "C:\\Steam\\steamapps" "unc" "\\\\server\\games" "say\"hi" "a\"b\nc\td\re" "unknown" "\q"`
			),
			{
				drive: 'C:\\Steam\\steamapps',
				unc: '\\\\server\\games',
				'say"hi': 'a"b\nc\td\re',
				unknown: '\\q'
			}
		);
	});

	it('preserves literal multiline strings, Unicode, braces and whitespace', () => {
		assert.deepEqual(parse('"name" "  日本語 { game }\nsecond line  "'), {
			name: '  日本語 { game }\nsecond line  '
		});
	});

	it('keeps every scalar a string by default', () => {
		assert.deepEqual(parse('name 123 installdir null flag false id 18446744073709551615'), {
			name: '123',
			installdir: 'null',
			flag: 'false',
			id: '18446744073709551615'
		});
		assert.deepEqual(parse('name 123', { coerceValues: false }), { name: '123' });
	});

	it('preserves repeated scalars and objects as arrays in encounter order', () => {
		assert.deepEqual(parse('key one key two key three root { a 1 } root { b 2 } root {}'), {
			key: ['one', 'two', 'three'],
			root: [{ a: '1' }, { b: '2' }, {}]
		});
		assert.deepEqual(parse('key scalar key { a 1 } key end'), { key: ['scalar', { a: '1' }, 'end'] });
		assert.deepEqual(parse('key { a 1 } key scalar'), { key: [{ a: '1' }, 'scalar'] });
		assert.deepEqual(parse('key undefined key null key false key 0 key ""', { coerceValues: true }), {
			key: [undefined, null, false, 0, '']
		});
		assert.deepEqual(parse('key 1 key 2'), { key: ['1', '2'] });
	});

	it('keeps duplicate collections local to each object', () => {
		assert.deepEqual(parse('root { key one key two } root { key three key four }'), {
			root: [{ key: ['one', 'two'] }, { key: ['three', 'four'] }]
		});
	});

	it('preserves independent redeemable blocks from node-steam/vdf issue #21', () => {
		// https://github.com/node-steam/vdf/issues/21 — reduced reproduction.
		const source = `"seasonaloperations" { "11" {
			"redeemable_goods" "xpshop"
			"operational_point_redeemable" { "points" "4" "item_name" "overpass" }
			"operational_point_redeemable" { "points" "2" "item_name" "crate" "flags" "2" }
			"operational_point_redeemable" { "points" "1" "item_name" "sticker" }
		} }`;
		assert.deepEqual(parse(source), {
			seasonaloperations: {
				'11': {
					redeemable_goods: 'xpshop',
					operational_point_redeemable: [
						{ points: '4', item_name: 'overpass' },
						{ points: '2', item_name: 'crate', flags: '2' },
						{ points: '1', item_name: 'sticker' }
					]
				}
			}
		});
	});

	it('safely collects repeated prototype property names', () => {
		const result = parse('__proto__ { polluted true } __proto__ {} constructor one constructor two');
		assert.equal(Object.getPrototypeOf(result), Object.prototype);
		assert.deepEqual(result['__proto__'], [{ polluted: 'true' }, {}]);
		assert.deepEqual(result['constructor'], ['one', 'two']);
		assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
	});

	it('treats prototype names as own data without polluting objects', () => {
		const result = parse('__proto__ { polluted true } constructor { prototype { polluted true } } toString value');
		assert.equal(Object.getPrototypeOf(result), Object.prototype);
		assert.equal(Object.hasOwn(result, '__proto__'), true);
		assert.deepEqual(result['__proto__'], { polluted: 'true' });
		assert.deepEqual(result['constructor'], { prototype: { polluted: 'true' } });
		assert.equal(result['toString'], 'value');
		assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
	});

	it('parses deep nesting without recursive call stack growth', () => {
		assert.doesNotThrow(() => parse('a {'.repeat(20000) + 'value ok' + '}'.repeat(20000)));
	});

	for (const input of [
		'}',
		'{ a b }',
		'key',
		'key }',
		'root {',
		'root { key }',
		'"unterminated',
		'key "unterminated\\',
		'/* unfinished',
		'root {} }',
		'key value trailing',
		'key [$WIN32]'
	]) {
		it(`rejects malformed input: ${JSON.stringify(input)}`, () => {
			assert.throws(() => parse(input), VdfSyntaxError);
		});
	}

	it('reports where malformed input stopped', () => {
		assert.throws(
			() => parse('root { "a" }'),
			(error: unknown) =>
				error instanceof VdfSyntaxError &&
				error instanceof SyntaxError &&
				error.name === 'VdfSyntaxError' &&
				error.offset === 12 &&
				error.message === 'Expected a value or opening brace after "a" at offset 12'
		);
	});

	it('skips platform conditionals wherever they appear, without evaluating them', () => {
		assert.deepEqual(
			parse(`
				"a" [$WIN32] "1"
				"b" "2" [$X360]
				"c" { "d" "3" } [!$OSX]
				"e" [$WIN32||$OSX] { "f" "4" }
				"g" "win" [$WIN32]
				"g" "mac" [$OSX]
			`),
			{ a: '1', b: '2', c: { d: '3' }, e: { f: '4' }, g: ['win', 'mac'] }
		);
	});

	it('treats quoted brackets as a value, not a conditional', () => {
		assert.deepEqual(parse('"a" "[$WIN32]" "[b]" "c"'), { a: '[$WIN32]', '[b]': 'c' });
	});

	it('ignores #base and #include directives without following them', () => {
		assert.deepEqual(parse('#base "other.txt"\n#include more.txt\n"a" "1"'), { a: '1' });
		assert.deepEqual(parse('"#base" "kept" color #fff'), { '#base': 'kept', color: '#fff' });
	});

	it('rejects non-string input', () => {
		// @ts-expect-error Exercise the runtime input guard.
		assert.throws(() => parse(null), TypeError);
	});
});

describe('VDF writer', () => {
	it('writes tab-indented KV1 with the requested line ending', () => {
		const object = { root: { a: '1', child: { b: 'two words' }, empty: {} } };
		assert.equal(
			stringify(object),
			'"root"\n{\n\t"a"\t"1"\n\t"child"\n\t{\n\t\t"b"\t"two words"\n\t}\n\t"empty"\n\t{\n\t}\n}\n'
		);
		assert.equal(stringify({ root: { a: '1' } }, { lineEnding: '\r\n' }), '"root"\r\n{\r\n\t"a"\t"1"\r\n}\r\n');
		assert.equal(stringify({}), '\n');
	});

	it('writes arrays as repeated keys in order', () => {
		assert.equal(
			stringify({ exec: ['a.cfg', { x: '1' }, 'b.cfg'] }),
			'"exec"\t"a.cfg"\n"exec"\n{\n\t"x"\t"1"\n}\n"exec"\t"b.cfg"\n'
		);
	});

	it('round-trips through parse', () => {
		const object: VdfObject = {
			root: {
				list: ['x', 'y'],
				mixed: ['s', { v: '2' }, { w: '3' }],
				nested: { deeper: { value: '' } },
				escaped: 'C:\\Steam\\"quoted"\\n',
				multiline: 'first\nsecond\r\n\tthird',
				unicode: '日本語 { braces } // not a comment',
				'key with "quotes"': '[$WIN32]',
				'#base': 'kept'
			}
		};
		Object.defineProperty(object, '__proto__', { value: { own: 'yes' }, enumerable: true });
		const text = stringify(object);
		assert.deepEqual(parse(text), object);
		assert.deepEqual(parse(stringify(object, { lineEnding: '\r\n' })), object);
		assert.equal(Object.hasOwn(Object.prototype, 'own'), false);
	});

	it('round-trips Steam library data', () => {
		const source = `"libraryfolders"
{
	"0"
	{
		"path"		"C:\\\\Program Files (x86)\\\\Steam"
		"apps"
		{
			"228980"		"254362487"
			"730"		"38654705664"
		}
	}
}`;
		const parsed = parse(source);
		assert.deepEqual(parse(stringify(parsed)), parsed);
	});

	it('rejects values it cannot write', () => {
		const circular: VdfObject = {};
		circular.self = circular;
		const invalid: unknown[] = [
			null,
			'text',
			['array'],
			{ n: 1 },
			{ list: [['nested']] },
			{ u: undefined },
			circular
		];
		for (const value of invalid) assert.throws(() => stringify(value as VdfObject), TypeError);
		// @ts-expect-error Exercise the runtime line ending guard.
		assert.throws(() => stringify({}, { lineEnding: '\r' }), TypeError);
	});

	it('writes repeated objects that are the same instance', () => {
		const shared = { v: '1' };
		assert.deepEqual(parse(stringify({ a: shared, b: [shared, shared] })), { a: shared, b: [shared, shared] });
	});
});

describe('Steam lookups', () => {
	it('reads escaped library paths and game names from actual files', () => {
		const steam = createFakeSteam();
		try {
			const library = path.join(
				steam.root,
				process.platform === 'win32' ? '日本語 library' : '日本語 "library"\\games'
			);
			const apps = steam.addLibraryDir(library);
			steam.writeLibraryFolders([library]);
			steam.addGameManifest(apps, { appId: 42, name: 'A "quoted" game', installDir: '42' });
			assert.deepEqual(getSteamLibraries(steam.steamDir), [apps]);
			const result = getGamePath(42, { steamPath: steam.steamDir });
			assert.equal(result.success, true);
			if (!result.success) return;
			assert.equal(result.game.name, 'A "quoted" game');
			assert.equal(result.game.path, path.join(apps, 'common', '42'));
		} finally {
			steam.cleanup();
		}
	});

	it('keeps numeric game names and primitive-looking install directory names intact', () => {
		const steam = createFakeSteam();
		try {
			steam.writeLibraryFolders([steam.steamDir]);
			steam.addGameManifest(steam.steamAppsDir, { appId: 42, name: '123', installDir: 'null' });
			const result = getGamePath(42, { steamPath: steam.steamDir });
			assert.equal(result.success, true);
			if (result.success) assert.equal(result.game.name, '123');
		} finally {
			steam.cleanup();
		}
	});
});
