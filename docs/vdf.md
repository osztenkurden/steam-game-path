# VDF parsing and writing

The package reads Steam's `libraryfolders.vdf` and `appmanifest_*.acf` files with its own text KeyValues (KV1) parser. It has no runtime dependencies. The lookup functions use it automatically, and `steam-game-path/vdf` exports it with a matching writer.

```javascript
import { parse, stringify, VdfSyntaxError } from 'steam-game-path/vdf';

const config = parse(text);
const output = stringify(config, { lineEnding: '\r\n' });
```

`steam-game-path/vdf` imports no Node.js modules, so it also works in browsers and bundlers. The root `steam-game-path` export does not re-export it.

## Format

VDF contains key/value pairs. Braces group nested entries:

```text
"library"
{
    "path" "C:\\Steam"
    "game" "Half-Life 2"
    "game" "Counter-Strike 2"
}
```

`parse` reads this as:

```json
{
  "library": {
    "path": "C:\\Steam",
    "game": ["Half-Life 2", "Counter-Strike 2"]
  }
}
```

Repeated keys become arrays in input order. Repeated objects remain separate objects. Unique keys keep their string or object value.

## Parsing

```typescript
parse(text: string, options?: { coerceValues?: boolean }): VdfObject
```

`VdfObject` is `{ [key: string]: VdfValue }`, and `VdfValue` is `string | VdfObject | (string | VdfObject)[]`.

Supported syntax:

- Quoted and unquoted keys and values; nested and inline objects.
- Multiline strings, Unicode, a byte order mark, and CRLF line endings.
- `//` line comments and `/* ... */` block comments.
- Escapes inside quoted strings: `\\`, `\"`, `\n`, `\r`, and `\t`. Other escapes keep their backslash.
- Platform conditionals such as `[$WIN32]` after a key, a value, or a closing brace are skipped, not evaluated. The entry is kept on every platform, so platform variants of one key become an array. A quoted `"[$WIN32]"` is an ordinary string.
- Unquoted `#base` and `#include` directives are ignored together with their file name. Included files are not read.

Values stay strings, as Steam and the game store them. Converting them would lose app IDs above `Number.MAX_SAFE_INTEGER`, leading zeros, and names such as `null`. Pass `{ coerceValues: true }` to convert numeric values, `true`, `false`, `null`, and `undefined` to JavaScript values, as `@node-steam/vdf` does; the result is then typed `CoercedVdfObject`.

Keys such as `__proto__` and `constructor` are stored as own properties without changing any prototype. Deep nesting does not grow the call stack.

Malformed input throws `VdfSyntaxError`, a `SyntaxError` whose `offset` is the character offset where parsing stopped; the message ends with the same offset. Non-string input throws `TypeError`. Lookup functions catch parse errors and return their documented failure results.

## Writing

```typescript
stringify(object: VdfObject, options?: { lineEnding?: '\n' | '\r\n' }): string
```

`stringify` writes each key and string value in double quotes, separated by a tab, with nested objects indented by one tab per level. An array is written as the same key repeated in order. Backslashes and double quotes are escaped, so `parse(stringify(object))` returns an equal object. The output ends with a line ending; `lineEnding` defaults to `'\n'`.

```text
"root"
{
	"a"	"1"
	"child"
	{
		"b"	"two words"
	}
}
```

Values other than strings, plain objects, and arrays of them throw `TypeError`, as does an object that contains itself. Conditionals, directives, and comments are not written.

## Unsupported

Binary VDF, KV3, evaluating conditionals, and following includes are unsupported. See [Valve's KeyValues reference](https://developer.valvesoftware.com/wiki/KeyValues) for the format specification.

## Tests

Run `npm test`. Parser and writer tests are in `test/vdf.test.ts`, including repeated keys, escaped paths, conditionals, directives, malformed input, round trips, and Steam file lookups.

Compatibility cases are adapted from [@node-steam/vdf's tests](https://github.com/node-steam/vdf/tree/b2487111b034f2f518eff14e96af2f06e6b54734/test). They use `coerceValues: true`. Their MIT license is in `test/vdf.LICENSE`.
