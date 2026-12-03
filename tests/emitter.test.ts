import { buildNetlist, compileSchematic, componentObstacleRectangle, componentRectangle, diagnoseSchematic, parseSchematic, resolvePortPoint } from '@schemd/core';
import { describe, expect, it } from 'vitest';

import { canonical, connectivityOf } from '../src/index.js';
import { emit } from '../src/emitter.js';
import { accepted, graphOf, randomCircuit, wrap } from './support.js';

/**
 * The emitter (R-5.3, R-3.5), checked without the oracle that will call it:
 * against documents worked out by hand, against where `@schemd/core` itself
 * puts each port of what was emitted, and against core's verdict on every
 * random circuit the graph accepts.
 */

const TITLE = 'Converted CircuiTikZ circuit';
const emitted = (body: string, env = '') => emit(accepted(body, env), TITLE);
const lines = (body: string, env = '') => emitted(body, env).source.split('\n');
const compiled = (body: string, env = '') => {
	const output = emitted(body, env);
	expect(diagnoseSchematic(output.source, output.fence), body).toEqual([]);
	return compileSchematic(output.source, output.fence).document;
};
const DECLARATION = /^(\w+):(\w+)(?: "([^"]*)")? at \((\d+), (\d+)\) #(\w+)(?: \[([^\]]*)\])?$/;
const declarations = (source: string) => source.split('\n').map((line) => DECLARATION.exec(line)).filter((m) => m !== null)
	.map((m) => ({ kind: m[1]!, id: m[2]!, label: m[3], x: Number(m[4]), y: Number(m[5]), color: m[6]!, options: m[7] }));

/** R-5.3.1, worked out here: where a TikZ point lands in schemd units, given every point of the drawing. */
function scale(points: readonly (readonly [number, number])[]) {
	const xs = points.map(([x]) => Math.round(x * 100)), ys = points.map(([, y]) => Math.round(y * 100));
	const minX = Math.min(...xs), maxY = Math.max(...ys);
	return {
		at: ([x, y]: readonly [number, number]) => ({ x: Math.round(x * 100) - minX + 80, y: maxY - Math.round(y * 100) + 80 }),
		bounds: { width: Math.max(...xs) - minX + 160, height: maxY - Math.min(...ys) + 160 }
	};
}

describe('the layout of the document (R-5.3.6)', () => {
	it('declares parts in order of first appearance, then junctions by ID, then a blank line, then connections', () => {
		// J1 is at (2,0), which the TeX reaches before C1 and L1 exist; it is still declared after every part.
		expect(lines('\\draw (0,0) to[R=one] (2,0);\n\\draw (2,0) to[C] (4,0);\n\\draw (2,0) to[L] (2,2);\n\\draw (4,0) -- (4,2) to[battery1] (6,2);')).toEqual([
			'resistor:R1 "one" at (180, 280) #amber',
			'capacitor:C1 at (380, 280) #cyan',
			'inductor:L1 at (280, 180) #purple [orientation=up]',
			'source:B1 at (580, 80) #blue [type=battery orientation=left]',
			'junction:J1 at (280, 280) #slate',
			'',
			'R1.out -> J1.node #amber [ortho]',
			'J1.node -> C1.in #slate [ortho]',
			'J1.node -> L1.in #slate [ortho]',
			'C1.out -> B1.positive #cyan [ortho]',
			''
		]);
	});

	it('writes no blank line when nothing connects', () => {
		expect(emitted('\\draw (0,0) to[R] (2,0);').source).toBe('resistor:R1 at (180, 80) #amber\n');
		expect(emitted('\\draw (0,0) to[R] (2,0);\\draw (0,2) to[C] (2,2);').source).toBe('resistor:R1 at (180, 280) #amber\ncapacitor:C1 at (180, 80) #cyan\n');
	});

	it.each([
		'\\draw (0,0) to[R] (2,0);',
		'\\draw (0,0) to[R=a b] (2,0) to[C] (4,0);',
		'\\draw (0,0) to[battery1] (0,3) to[R=$R_1$] (3,3) to[R=$R_2$] (3,0) -- (0,0);\\draw (3,3) -- (5,3) to[C=$C_1$] (5,0) -- (3,0);'
	])('ends %s in exactly one newline, with no trailing whitespace and one blank line at most', (body) => {
		const { source } = emitted(body);
		expect(source).toMatch(/[^\n]\n$/);
		expect(source.split('\n').filter((line) => line !== line.trimEnd())).toEqual([]);
		expect(source.split('\n').slice(0, -1).filter((line) => line === '').length).toBeLessThanOrEqual(1);
		expect(source).not.toContain('\r');
	});

	it('writes every connection as an orthogonal one between two ports (R-5.2.3)', () => {
		const { source } = emitted('\\draw (0,0) to[battery1] (0,3) to[R] (3,3) to[R] (3,0) -- (0,0);\\draw (3,3) -- (5,3) to[C] (5,0) -- (3,0);');
		const connections = source.split('\n').filter((line) => line.includes(' -> '));
		expect(connections).toHaveLength(7);
		for (const line of connections) expect(line).toMatch(/^[A-Z]\d+\.(in|out|positive|negative|node) -> [A-Z]\d+\.(in|out|positive|negative|node) #(amber|cyan|purple|blue|slate) \[ortho\]$/);
	});

	it('emits the same document twice, and a new one each time', () => {
		const circuit = accepted('\\draw (0,0) to[R] (2,0) -- (2,2) to[C] (0,2) -- (0,0);');
		const first = emit(circuit, TITLE), second = emit(circuit, TITLE);
		expect(second).toEqual(first);
		expect(second.sourceMap).not.toBe(first.sourceMap);
		expect(second.fence).not.toBe(first.fence);
	});
});

describe('declarations (R-4.4.1, R-4.5.4, R-5.3.3, R-5.3.5)', () => {
	it.each([
		['R', 'resistor:R1 at (180, 80) #amber'], ['resistor', 'resistor:R1 at (180, 80) #amber'],
		['american resistor', 'resistor:R1 at (180, 80) #amber'], ['european resistor', 'resistor:R1 at (180, 80) #amber'],
		['C', 'capacitor:C1 at (180, 80) #cyan'], ['capacitor', 'capacitor:C1 at (180, 80) #cyan'],
		['L', 'inductor:L1 at (180, 80) #purple'], ['inductor', 'inductor:L1 at (180, 80) #purple'],
		['american inductor', 'inductor:L1 at (180, 80) #purple'], ['cute inductor', 'inductor:L1 at (180, 80) #purple'],
		['european inductor', 'inductor:L1 at (180, 80) #purple'],
		// The positive plate is at the start, on the left: core's battery has it on the right, so it is turned round.
		['battery1', 'source:B1 at (180, 80) #blue [type=battery orientation=left]']
	])('declares to[%s] as %s', (alias, line) => {
		expect(lines(`\\draw (0,0) to[${alias}] (2,0);`)[0]).toBe(line);
	});

	it('declares a part with no label with none, so core draws only its designator', () => {
		expect(lines('\\draw (0,0) to[R] (2,0);')[0]).toBe('resistor:R1 at (180, 80) #amber');
		expect(compiled('\\draw (0,0) to[R] (2,0);').components[0]).toMatchObject({ id: 'R1', label: '' });
	});

	it('declares a junction with no label either', () => {
		const document = compiled('\\draw (0,0) to[R] (2,0);\\draw (2,0) to[C] (4,0);\\draw (2,0) to[L] (2,2);');
		expect(document.components.find((c) => c.kind === 'junction')).toMatchObject({ id: 'J1', label: '' });
	});

	it('numbers each kind from 1 in the order the TeX reaches it', () => {
		const source = emitted('\\draw (0,0) to[R] (2,0) to[C] (4,0) to[R] (6,0) to[L] (8,0) to[battery1] (10,0) to[C] (12,0) to[battery1] (14,0);').source;
		expect(declarations(source).map((d) => `${d.kind}:${d.id}`)).toEqual(['resistor:R1', 'capacitor:C1', 'resistor:R2', 'inductor:L1', 'source:B1', 'capacitor:C2', 'source:B2']);
	});

	it('gives each kind its colour, and a connection the colour of the part it leaves', () => {
		const source = emitted('\\draw (0,0) to[battery1] (2,0) to[R] (4,0) to[C] (6,0) to[L] (8,0);').source;
		expect(declarations(source).map((d) => [d.kind, d.color])).toEqual([['source', 'blue'], ['resistor', 'amber'], ['capacitor', 'cyan'], ['inductor', 'purple']]);
		expect(source.split('\n').filter((line) => line.includes(' -> '))).toEqual(['B1.negative -> R1.in #blue [ortho]', 'R1.out -> C1.in #amber [ortho]', 'C1.out -> L1.in #cyan [ortho]']);
	});

	it('writes only the options a part needs', () => {
		expect(lines('\\draw (0,0) to[R] (2,0);')[0]).not.toContain('[');
		expect(lines('\\draw (0,0) to[R] (0,2);')[0]).toMatch(/ \[orientation=up\]$/);
		expect(lines('\\draw (0,0) to[battery1] (2,0);', '[fixbatteries]')[0]).toMatch(/ \[type=battery\]$/);
		expect(lines('\\draw (0,0) to[battery1] (0,2);')[0]).toMatch(/ \[type=battery orientation=down\]$/);
	});
});

describe('labels as core reads them back (R-4.5)', () => {
	it.each([
		['100', '100'], ['4.7k', '4.7k'], ['a b', 'a b'], ["Bob's 100.5 / (2): +", "Bob's 100.5 / (2): +"], ['α', 'α'], ['Ω1', 'Ω1'], ['日本', '日本'],
		['$R_1$', 'R_1'], ['{$R_1$}', 'R_1'], ['$R_{1}^{2}$', 'R_{1}^{2}'], ['$10\\mu F$', '10\\mu{}F'], ['$R_{1}\\,\\Omega$', 'R_{1} \\Omega'], ['$2\\pi$', '2\\pi'],
		// A comma can only be written inside the braces that keep it out of the option list.
		['{$a,b$}', 'a,b'], ['{$V_{1},V_{2}$}', 'V_{1},V_{2}']
	])('declares %s as "%s", and core reads that label back', (text, label) => {
		const body = `\\draw (0,0) to[R=${text}] (2,0);`;
		expect(lines(body)[0]).toBe(`resistor:R1 "${label}" at (180, 80) #amber`);
		expect(compiled(body).components[0]!.label).toBe(label);
	});

	// Every character R-4.5.3 lets through, between two letters: none may end the quoted label or be changed by core's parser.
	it.each([...' .-+/():\'', ...'_^'].map((c) => [c]))('keeps the character %j inside the quotes', (c) => {
		const math = '_^'.includes(c);
		const body = `\\draw (0,0) to[R=${math ? `$a${c}b$` : `a${c}b`}] (2,0);`;
		expect(compiled(body).components[0]!.label).toBe(`a${c}b`);
	});
});

describe('orientation, from the ports core gives the emitted part (R-5.3.2, R-4.4.3)', () => {
	const directions: [string, number, number][] = [['right', 1, 0], ['left', -1, 0], ['up', 0, 1], ['down', 0, -1]];
	const cases = ['R', 'C', 'L', 'battery1'].flatMap((kind) => directions.flatMap(([direction, dx, dy]) =>
		[false, true].flatMap((invert) => [false, true].map((fix) => ({ kind, direction, dx, dy, invert, fix })))));

	it.each(cases)('$kind drawn $direction, invert $invert, fixbatteries $fix', ({ kind, dx, dy, invert, fix }) => {
		const from: [number, number] = [1, 1], to: [number, number] = [1 + 2 * dx, 1 + 2 * dy];
		const body = `\\draw (${from[0]},${from[1]}) to[${kind}${invert ? ',invert' : ''}] (${to[0]},${to[1]});`;
		const [component] = compiled(body, fix ? '[fixbatteries]' : '').components;
		// R-4.4.3 and R-4.4.2, stated here: which terminal is at the start of the segment.
		const start = kind === 'battery1' ? (invert !== fix ? 'negative' : 'positive') : invert ? 'out' : 'in';
		const end = { in: 'out', out: 'in', positive: 'negative', negative: 'positive' }[start]!;
		const a = resolvePortPoint(component!, start), b = resolvePortPoint(component!, end);
		const { at } = scale([from, to]), A = at(from), B = at(to);
		// The start terminal is toward the start of the segment and the end terminal toward its end, on its line.
		expect([Math.sign(b.x - a.x), Math.sign(b.y - a.y)]).toEqual([Math.sign(B.x - A.x), Math.sign(B.y - A.y)]);
		expect(dx === 0 ? [a.x, b.x] : [a.y, b.y]).toEqual(dx === 0 ? [A.x, A.x] : [A.y, A.y]);
		// And the part sits at the middle of the segment, between its two terminals.
		expect([component!.x, component!.y]).toEqual([(A.x + B.x) / 2, (A.y + B.y) / 2]);
		expect([(a.x + b.x) / 2, (a.y + b.y) / 2]).toEqual([component!.x, component!.y]);
	});

	it('never writes the default orientation', () => {
		for (const { kind, dx, dy, invert, fix } of cases) {
			const { source } = emitted(`\\draw (1,1) to[${kind}${invert ? ',invert' : ''}] (${1 + 2 * dx},${1 + 2 * dy});`, fix ? '[fixbatteries]' : '');
			expect(source).not.toContain('orientation=right');
		}
	});

	it('writes each of the three other orientations for some part', () => {
		const written = new Set(cases.map(({ kind, dx, dy, invert }) => /orientation=(\w+)/.exec(emitted(`\\draw (1,1) to[${kind}${invert ? ',invert' : ''}] (${1 + 2 * dx},${1 + 2 * dy});`).source)?.[1]));
		expect([...written].sort()).toEqual(['down', 'left', 'up', undefined]);
	});
});

describe('scale, translation and the fence (R-5.3.1)', () => {
	it.each([
		['\\draw (0,0) to[R] (2,0);', 360, 160],
		['\\draw (0,0) to[R] (0,2);', 160, 360],
		['\\draw (-3,-1) to[R] (-1,-1) -- (-1,4) to[C] (-3,4) -- (-3,-1);', 360, 660],
		['\\draw (0.5,0.25) to[R] (2.75,0.25);', 385, 160],
		['\\draw (0,0) to[R] (10484.16,0);', 1048576, 160]
	])('measures %s as %sx%s: the extent plus 80 on each side', (body, width, height) => {
		expect(emitted(body).fence).toEqual({ bounds: { width, height }, title: TITLE });
	});

	it('passes the title through and adds no other field', () => {
		expect(emit(accepted('\\draw (0,0) to[R] (2,0);'), 'Ohm\'s "law" & more')).toMatchObject({ fence: { bounds: { width: 360, height: 160 }, title: 'Ohm\'s "law" & more' } });
		expect(Object.keys(emitted('\\draw (0,0) to[R] (2,0);')).sort()).toEqual(['fence', 'source', 'sourceMap']);
	});

	it('puts the leftmost and topmost points of the drawing 80 units from the edge', () => {
		// The junction is the leftmost point and the topmost one: it lands on (80, 80).
		const body = '\\draw (5,7) to[R] (7,7);\\draw (5,7) to[C] (5,5);\\draw (5,7) -- (6,6) to[L] (8,6);';
		expect(declarations(emitted(body).source).find((d) => d.kind === 'junction')).toMatchObject({ x: 80, y: 80 });
	});

	it('flips y: what TikZ draws higher has the smaller schemd y', () => {
		const [low, high] = declarations(emitted('\\draw (0,0) to[R] (2,0);\\draw (0,3) to[C] (2,3);').source);
		expect([low!.id, low!.y, high!.id, high!.y]).toEqual(['R1', 380, 'C1', 80]);
	});

	it.each([[0, 0], [-10, 7], [3, -4], [0.5, 0.25], [-0.01, 0.01], [400, -400], [5000.13, 5000.87]])('writes the same bytes after a shift by (%s, %s)', (dx, dy) => {
		const p = (x: number, y: number) => `(${(x + dx).toFixed(2)},${(y + dy).toFixed(2)})`;
		const shape = `\\draw ${p(0, 0)} to[R=100] ${p(2, 0)} -- ${p(2, 2)} to[C] ${p(0, 2)} -- ${p(0, 0)};\\draw ${p(2, 0)} -- ${p(4, 0)} to[L] ${p(4, 2)} -- ${p(2, 2)};`;
		expect(emitted(shape).source).toBe(emitted('\\draw (0,0) to[R=100] (2,0) -- (2,2) to[C] (0,2) -- (0,0);\\draw (2,0) -- (4,0) to[L] (4,2) -- (2,2);').source);
	});
});

describe('positions (R-5.3.2, R-5.3.4)', () => {
	it.each([
		// One part, 0.85 units long: its midpoint is on a half unit, and is floored after the flip.
		['\\draw (0,0) to[R] (0.85,0);', [[122, 80]]],
		['\\draw (0.85,0) to[R] (0,0);', [[122, 80]]],
		// Flooring the TikZ midpoint and flipping afterwards would give 123 in both of these.
		['\\draw (0,0) to[C] (0,0.85);', [[80, 122]]],
		['\\draw (0,0) to[C] (0,-0.85);', [[80, 122]]],
		['\\draw (0,0.85) to[C] (0,0);', [[80, 122]]],
		['\\draw (-0.01,-0.01) to[R] (0.84,-0.01);', [[122, 80]]],
		['\\draw (-0.01,-0.01) to[R] (0.84,-0.01);\\draw (2.84,-0.01) to[C] (2.84,0.84);', [[122, 165], [365, 122]]],
		['\\draw (-7.77,3.33) to[L] (-7.77,1.5);', [[80, 171]]],
		// Whole midpoints are untouched.
		['\\draw (0,0) to[R] (0.84,0);', [[122, 80]]],
		['\\draw (0,0) to[R] (0.86,0);', [[123, 80]]]
	])('places %s at %j', (body, positions) => {
		expect(declarations(emitted(body).source).map((d) => [d.x, d.y])).toEqual(positions);
	});

	it('places a junction on its vertex', () => {
		const body = '\\draw (0,0) to[R] (2.5,0);\\draw (2.5,0) to[C] (5,0);\\draw (2.5,0) to[L] (2.5,-2.25);';
		const { at } = scale([[0, 0], [2.5, 0], [5, 0], [2.5, -2.25]]);
		expect(declarations(emitted(body).source).filter((d) => d.kind === 'junction').map((d) => ({ x: d.x, y: d.y }))).toEqual([at([2.5, 0])]);
	});

	it.each([
		'\\draw (0,0) to[R] (10484.16,0);',
		'\\draw (-9000.55,9000.25) to[R] (-8998.5,9000.25) -- (-8998.5,8990.01) to[C] (-9000.55,8990.01) -- (-9000.55,9000.25);',
		'\\draw (0,0) to[R] (0.85,0) -- (0.85,-1.11) to[C] (0,-1.11) -- (0,0);'
	])('writes every number of %s as a plain non-negative integer', (body) => {
		const { source, fence } = emitted(body);
		// Every number, with any sign, fraction or exponent it has: IDs such as R1 hold plain digits too.
		expect(source.match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)!.filter((token) => !/^\d+$/.test(token))).toEqual([]);
		expect(Number.isSafeInteger(fence.bounds.width) && Number.isSafeInteger(fence.bounds.height)).toBe(true);
	});
});

describe('the source map (R-3.5)', () => {
	/** Each mapped schemd line with the position and the text of the TeX it points at. */
	const mapped = (body: string) => {
		const output = emitted(body);
		const tex = wrap(body).split('\n'), schemd = output.source.split('\n');
		return output.sourceMap.map((m) => [schemd[m.schemdLine - 1], `${m.line}:${m.column}`, tex[m.line - 1]!.slice(m.column - 1, m.endColumn - 1)]);
	};

	it('has exactly one entry for each non-blank line, in order', () => {
		for (const body of ['\\draw (0,0) to[R] (2,0);', '\\draw (0,0) to[R] (2,0) to[C] (4,0);', '\\draw (0,0) to[R] (2,0);\\draw (2,0) to[C] (4,0);\\draw (2,0) to[L] (2,2);']) {
			const { source, sourceMap } = emitted(body);
			const nonBlank = source.split('\n').map((line, index) => [line, index + 1] as const).filter(([line]) => line !== '').map(([, number]) => number);
			expect(sourceMap.map((m) => m.schemdLine)).toEqual(nonBlank);
			for (const m of sourceMap) expect(Object.keys(m).sort()).toEqual(['column', 'endColumn', 'line', 'schemdLine']);
		}
	});

	it('points a part at its to[...], a junction at the coordinate where its segments meet, and a connection at the operation that made it', () => {
		expect(mapped('\\draw (0,0) to[battery1] (0,3)\n  to[R=$R_1$] (3,3)\n  to[R=$R_2$] (3,0) -- (0,0);\n\\draw (3,3) -- (5,3) to[C=$C_1$] (5,0) -- (3,0);')).toEqual([
			['source:B1 at (80, 230) #blue [type=battery orientation=down]', '2:13', 'to[battery1]'],
			['resistor:R1 "R_1" at (230, 80) #amber', '3:3', 'to[R=$R_1$]'],
			['resistor:R2 "R_2" at (380, 230) #amber [orientation=down]', '4:3', 'to[R=$R_2$]'],
			['capacitor:C1 "C_1" at (580, 230) #cyan [orientation=down]', '5:22', 'to[C=$C_1$]'],
			['junction:J1 at (380, 80) #slate', '3:15', '(3,3)'],
			['junction:J2 at (380, 380) #slate', '4:15', '(3,0)'],
			// Two parts that touch: the operation that drew the second one made the connection.
			['B1.negative -> R1.in #blue [ortho]', '3:3', 'to[R=$R_1$]'],
			['R1.out -> J1.node #amber [ortho]', '3:3', 'to[R=$R_1$]'],
			['J1.node -> R2.in #slate [ortho]', '4:3', 'to[R=$R_2$]'],
			['R2.out -> J2.node #amber [ortho]', '4:3', 'to[R=$R_2$]'],
			// A wire: the first wire drawn on the way.
			['J2.node -> B1.positive #slate [ortho]', '4:21', '--'],
			['J1.node -> C1.in #slate [ortho]', '5:13', '--'],
			['C1.out -> J2.node #cyan [ortho]', '5:40', '--']
		]);
	});

	it.each([
		['|-', '\\draw (0,0) to[R] (2,0) |- (4,2) to[C] (6,2);', '|-'],
		['-|', '\\draw (0,0) to[R] ++(2,0) -| ++(2,2) to[C] ++(2,0);', '-|'],
		['to[short]', '\\draw (0,0) to[R] (2,0) to[short] (4,0) to[C] (6,0);', 'to[short]'],
		['the earliest of two wires drawn apart', '\\draw (0,0) to[R] (2,0);\\draw (6,0) to[C] (8,0);\\draw (6,0) -- (4,0);\\draw (2,0) to[short] (4,0);', '--']
	])('points a connection made by %s at that operation', (_, body, operation) => {
		const [, , connection] = mapped(body);
		expect(connection![2]).toBe(operation);
	});

	it('points a junction at the named coordinate in the path, not at its definition', () => {
		const rows = mapped('\\coordinate (A) at (2,0);\n\\draw (0,0) to[R] (A);\n\\draw (A) to[C] (4,0);\n\\draw (A) to[L] (2,2);');
		expect(rows.find(([line]) => line!.startsWith('junction'))).toEqual(['junction:J1 at (280, 280) #slate', '3:19', '(A)']);
	});
});

describe('what core makes of every random circuit the graph accepts (R-3.3, ahead of the oracle)', () => {
	const KINDS: Record<string, [string, string, string, string]> = { R: ['resistor', 'R', 'in', 'out'], C: ['capacitor', 'C', 'in', 'out'], L: ['inductor', 'L', 'in', 'out'], battery1: ['source', 'B', 'positive', 'negative'] };
	// What each part is labelled with, by turns: nothing, short text, math, and letters enough to overflow a margin.
	const LABELS: [string, string][] = [['', ''], ['', ''], ['100', '100'], ['$R_1$', 'R_1'], ['a b', 'a b'], ['a'.repeat(12), 'a'.repeat(12)], ['a'.repeat(24), 'a'.repeat(24)], ['a'.repeat(48), 'a'.repeat(48)]];
	const AWAY = 2000;

	/** Core's own measure of one declaration, taken alone and far from any edge: its body, and its extent with its texts. */
	function measure(line: string, title: string) {
		const moved = line.replace(/ at \((\d+), (\d+)\)/, (_, x: string, y: string) => ` at (${Number(x) + AWAY}, ${Number(y) + AWAY})`);
		const [component] = parseSchematic(`${moved}\n`, { bounds: { width: 10 * AWAY, height: 10 * AWAY }, title }).components;
		const back = (r: { minX: number; minY: number; maxX: number; maxY: number }) => ({ minX: r.minX - AWAY, minY: r.minY - AWAY, maxX: r.maxX - AWAY, maxY: r.maxY - AWAY });
		return { body: back(componentObstacleRectangle(component!, 0)), extent: back(componentRectangle(component!)) };
	}

	it('finds no diagnostic, the parts where the TeX puts them, their terminals the right way round, and the nets the graph expects', () => {
		let clean = 0, crossed = 0, overflowing = 0;
		for (let seed = 1; seed <= 3000; seed += 1) {
			const { body: bare, steps } = randomCircuit(seed);
			let turn = seed;
			const labels: string[] = [];
			const body = bare.replace(/to\[(?:R|C|L|battery1)/g, (operation) => {
				const [written, read] = LABELS[turn++ % LABELS.length]!;
				labels.push(read);
				return written === '' ? operation : `${operation}=${written}`;
			});
			const label = `seed ${seed}:\n${body}`;
			const { circuit, diagnostics } = graphOf(wrap(body));
			if (circuit === undefined || diagnostics.length > 0) continue;
			const output = emit(circuit, TITLE);
			const found = diagnoseSchematic(output.source, output.fence);
			// Two things core refuses on this roomy grid, each told apart here by core's own measure of every declaration:
			// two parts drawn across each other, which CircuiTikZ draws on top of each other too, and a label too wide
			// for the 80 units between its part and the edge of the fence. Nothing stops either until the oracle is wired in.
			const measures = output.source.split('\n').filter((line) => DECLARATION.test(line)).map((line) => measure(line, TITLE));
			const overlap = measures.some(({ body: a }, i) => measures.some(({ body: b }, j) => i < j && a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY));
			const outside = measures.some(({ extent }) => extent.minX < 0 || extent.minY < 0 || extent.maxX > output.fence.bounds.width || extent.maxY > output.fence.bounds.height);
			if (overlap || outside) {
				if (overlap) crossed += 1; else overflowing += 1;
				expect(found.map((d) => d.code), label).toEqual(['geometry']);
				expect(found[0]!.message, label).toMatch(overlap ? / overlaps / : / exceeds the declared /);
				continue;
			}
			clean += 1;
			expect(found, label).toEqual([]);
			const document = compileSchematic(output.source, output.fence).document;
			// What the TeX says, worked out from the steps alone: a zero-length wire is no point of the drawing.
			const drawn = steps.filter((s) => !((s.kind === '--' || s.kind === 'short') && s.from[0] === s.to[0] && s.from[1] === s.to[1]));
			const { at, bounds } = scale(drawn.flatMap((s) => [s.from, s.to]));
			expect(output.fence.bounds, label).toEqual(bounds);
			const counts = new Map<string, number>();
			const parts = drawn.filter((s) => s.kind !== '--' && s.kind !== 'short').map((s, index) => {
				const [kind, prefix, first, last] = KINDS[s.kind.replace('!', '')]!;
				const count = (counts.get(prefix) ?? 0) + 1; counts.set(prefix, count);
				const A = at(s.from), B = at(s.to), inverted = s.kind.endsWith('!');
				return { id: `${prefix}${count}`, kind, label: labels[index]!, x: (A.x + B.x) / 2, y: (A.y + B.y) / 2, A, B, start: inverted ? last : first, end: inverted ? first : last };
			});
			expect(document.components.filter((c) => c.kind !== 'junction').map(({ id, kind, label: text, x, y }) => ({ id, kind, label: text, x, y })), label)
				.toEqual(parts.map(({ id, kind, label: text, x, y }) => ({ id, kind, label: text, x, y })));
			for (const part of parts) {
				const component = document.components.find((c) => c.id === part.id)!;
				const a = resolvePortPoint(component, part.start), b = resolvePortPoint(component, part.end);
				expect([Math.sign(b.x - a.x), Math.sign(b.y - a.y)], `${label}\n${part.id}`).toEqual([Math.sign(part.B.x - part.A.x), Math.sign(part.B.y - part.A.y)]);
			}
			// Core builds nets from connections only, so a terminal nothing reaches is added here as a net of its own (R-6.2).
			const nets = connectivityOf(buildNetlist(document)).map((net) => [...net]);
			const reached = new Set(nets.flat());
			for (const part of parts) for (const port of [part.start, part.end]) if (!reached.has(`${part.id}.${port}`)) nets.push([`${part.id}.${port}`]);
			expect(canonical(nets), label).toEqual(circuit.expected);
		}
		expect(clean).toBeGreaterThan(250);
		expect(crossed).toBeGreaterThan(0);
		expect(overflowing).toBeGreaterThan(0);
	});
});

describe('what the graph accepts and core refuses, until the oracle is wired in (R-6.3)', () => {
	const verdict = (body: string) => { const output = emitted(body); return diagnoseSchematic(output.source, output.fence).map((d) => d.code); };
	const tap = (n: number) => `\\draw (0,0) to[battery1] (0,${2 * n}) -- (2,${2 * n}) to[R] (2,${n}) to[R] (2,0) -- (0,0);\\draw (2,${n}) -- (3,${n}) to[C] (3,0) -- (2,0);`;

	// Each is valid by R-4.4.4 and R-4.5, and too tight for schemd at 100 units to the TikZ unit. The oracle will turn
	// each into a diagnostic; today the emitter writes a document core will not draw. The roomier twin is drawn.
	it.each([
		['two parts drawn across each other', '\\draw (0,0) to[R] (2,0);\\draw (1,-1) to[C] (1,1);', 'geometry', '\\draw (0,0) to[R] (2,0);\\draw (1,-3) to[C] (1,-1);'],
		['two 1-unit parts meeting at a corner', '\\draw (0,0) to[R] (1,0) to[C] (1,1);', 'geometry', '\\draw (0,0) to[R] (2,0) to[C] (2,2);'],
		['a 1-unit part ending on a junction', tap(1), 'routing', tap(2)],
		['two parts of the shortest length end to end', '\\draw (0,0) to[R] (0.84,0) to[C] (1.68,0);', 'routing', '\\draw (0,0) to[R] (1,0) to[C] (2,0);'],
		['a label wider than the margin beside its part', `\\draw (0,0) to[R=${'a'.repeat(40)}] (0,2);`, 'geometry', `\\draw (0,0) to[R=${'a'.repeat(10)}] (0,2);`]
	])('%s', (_, body, code, roomier) => {
		expect(verdict(body)).toEqual([code]);
		expect(verdict(roomier)).toEqual([]);
	});
});
