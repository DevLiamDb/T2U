/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */

// three.js sets these itself, for each program: without word from the page, nobody here knows their value
const SET_BY_THREE = /^(?:USE_|NUM_|GL_|__|ENVMAP_|SHADOWMAP_|TONE_MAPPING|TONEMAPPING|OPAQUE$|FLAT_SHADED$|DOUBLE_SIDED$|FLIP_SIDED$|STANDARD$|PHYSICAL$|PHONG$|LAMBERT$|TOON$|LEGACY_LIGHTS$|WEBGL2$|THREE_|DITHERING$|MORPHTARGETS_|BONE_TEXTURE$|INSTANCING$|UNION_CLIPPING_PLANES$|ALPHA_TO_COVERAGE$|DEPTH_PACKING$|HAS_)/;

const isSet = (v) => v !== false && v !== undefined && v !== null;

/** Value of an `#if` expression, or null when it depends on a name nobody knows. */
function evaluate(expression, macros, unknown, absent) {
  const tokens = expression.match(/\d+[uU]?|[A-Za-z_]\w*|&&|\|\||[=!<>]=|<<|>>|[-+*/%()<>!~&|^]/g) ?? [];
  let at = 0;
  const known = (name) => (macros.has(name) ? true : unknown.has(name) ? null : absent.has(name) || !SET_BY_THREE.test(name) ? false : null);
  const LEVELS = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
  const apply = {
    '|': (a, b) => a | b, '^': (a, b) => a ^ b, '&': (a, b) => a & b, '==': (a, b) => +(a === b), '!=': (a, b) => +(a !== b),
    '<': (a, b) => +(a < b), '>': (a, b) => +(a > b), '<=': (a, b) => +(a <= b), '>=': (a, b) => +(a >= b),
    '<<': (a, b) => a << b, '>>': (a, b) => a >> b, '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b,
    '/': (a, b) => (b ? Math.trunc(a / b) : null), '%': (a, b) => (b ? a % b : null),
  };
  const single = () => {
    const t = tokens[at++];
    if (t === '(') {
      const v = level(0);
      at++;
      return v;
    }
    if (t === '!' || t === '-' || t === '+' || t === '~') {
      const v = single();
      if (v === null) return null;
      return t === '!' ? +!v : t === '-' ? -v : t === '~' ? ~v : v;
    }
    if (t === 'defined') {
      const wrapped = tokens[at] === '(';
      if (wrapped) at++;
      const name = tokens[at++];
      if (wrapped) at++;
      const v = known(name);
      return v === null ? null : +v;
    }
    if (t === undefined) return null;
    if (/^\d/.test(t)) return parseInt(t, 10);
    if (known(t) !== true) return known(t) === null ? null : 0;
    const body = String(macros.get(t)).trim();
    if (body === t || body === '') return null;
    return evaluate(body, new Map([...macros].filter(([k]) => k !== t)), unknown, absent);
  };
  const level = (n) => {
    if (n === LEVELS.length) return single();
    let left = level(n + 1);
    while (LEVELS[n].includes(tokens[at])) {
      const op = tokens[at++];
      const right = level(n + 1);
      if (op === '&&') left = left === 0 || right === 0 ? 0 : left === null || right === null ? null : 1;
      else if (op === '||') left = left || right ? 1 : left === null || right === null ? null : 0;
      else left = left === null || right === null ? null : apply[op](left, right);
    }
    return left;
  };
  const value = level(0);
  return at < tokens.length ? null : value;
}

/**
 * Keeps the branches of `#if`, `#ifdef`... that this material's program takes. The translator reads a shader as one
 * text: a branch the page never compiles would clash with the one it does. A define given as false is known to be off.
 */
export function resolveBranches(src, defines = {}) {
  if (!/^[ \t]*#\s*if/m.test(src)) return src;
  const macros = new Map(Object.entries(defines).filter(([, v]) => isSet(v)).map(([k, v]) => [k, v === true || v === '' ? '1' : String(v)]));
  const absent = new Set(Object.keys(defines).filter((k) => !isSet(defines[k])));
  const unknown = new Set();
  const out = [];
  // live: this text is compiled. sure: nothing around it is undecided
  const stack = [];
  const top = () => stack[stack.length - 1] ?? { live: true, sure: true };

  for (const line of src.split(/\r?\n/)) {
    const m = line.match(/^[ \t]*#\s*(if|ifdef|ifndef|elif|else|endif|define|undef)\b(.*)$/);
    if (!m) {
      if (top().live) out.push(line);
      continue;
    }
    const [, word] = m;
    const rest = m[2].replace(/\/\/.*$|\/\*.*?\*\//g, '').trim();
    if (word === 'define' || word === 'undef') {
      if (!top().live) continue;
      out.push(line);
      const [, name, params, body] = rest.match(/^([A-Za-z_]\w*)(\([^)]*\))?\s*(.*)$/) ?? [];
      if (!name) continue;
      if (!top().sure) {
        macros.delete(name);
        unknown.add(name);
      } else if (word === 'undef') {
        macros.delete(name);
        unknown.delete(name);
      } else {
        macros.set(name, params ? '' : body);
      }
      continue;
    }
    if (word === 'endif') {
      if (stack.pop()?.written) out.push(line);
      continue;
    }
    if (word === 'else' || word === 'elif') {
      const f = stack[stack.length - 1];
      if (!f || !f.outer.live) continue;
      if (f.taken) {
        f.live = false;
        continue;
      }
      const value = word === 'else' ? 1 : evaluate(rest, macros, unknown, absent);
      if (value === 0) {
        f.live = false;
        continue;
      }
      f.live = true;
      if (value === null) {
        out.push(f.written ? line : `#if ${rest}`);
        f.written = true;
        f.sure = false;
      } else {
        if (f.written) out.push('#else');
        f.taken = true;
      }
      continue;
    }
    const outer = top();
    const value = !outer.live ? 0 : evaluate(word === 'if' ? rest : `${word === 'ifndef' ? '!' : ''}defined(${rest.split(/\s/)[0]})`, macros, unknown, absent);
    const f = { outer, live: outer.live && value !== 0, taken: value !== null && value !== 0, written: value === null, sure: outer.sure && value !== null };
    if (f.written) out.push(line);
    stack.push(f);
  }
  return out.join('\n');
}

const TYPE = '(?:float|int|uint|bool|[biu]?vec[234]|mat[234])';

/** Attributes a geometry does not have read as one constant: `attribute vec2 shine;` -> `const vec2 shine=vec2(0.0,0.0);` */
export function fixMissingAttributes(src, missing = {}) {
  if (!Object.keys(missing).length) return src;
  const number = (v) => (Number.isInteger(v) ? `${v}.0` : String(v));
  return src.replace(/\b(attribute|in)(\s+(?:(?:lowp|mediump|highp)\s+)?)(float|vec[234])(\s+)([\w\s,]+);/g, (whole, word, gap, type, space, names) => {
    const all = names.split(',').map((n) => n.trim());
    const gone = all.filter((n) => Object.hasOwn(missing, n));
    if (!gone.length) return whole;
    const left = all.filter((n) => !gone.includes(n));
    const size = type === 'float' ? 1 : Number(type[3]);
    const fixed = gone.map((n) => {
      const parts = Array.from({ length: size }, (_, i) => number(Number(missing[n].value?.[i]) || 0));
      return `const ${type} ${n}=${size === 1 ? parts[0] : `${type}(${parts.join(',')})`};`;
    });
    return `${left.length ? `${word}${gap}${type}${space}${left.join(', ')};` : ''}${fixed.join('')}`;
  });
}

/** `vec3 normal = f(normal);` in main() is a variable of its own from there on: the attribute must not take its place. */
export function renameLocalAttributes(src, names) {
  let out = src;
  // Same length, so that places found in it hold in the source
  let flat = out.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (c) => c.replace(/[^\n]/g, ' '));
  const wanted = new Set(names);
  const declaration = new RegExp(`(?<=[;{}]\\s*(?:const\\s+)?(?:(?:lowp|mediump|highp)\\s+)?)\\b${TYPE}\\s+(?=[A-Za-z_])`, 'g');
  let m;
  while ((m = declaration.exec(flat)) !== null) {
    let depth = 0;
    for (let i = 0; i < m.index; i++) depth += flat[i] === '{' ? 1 : flat[i] === '}' ? -1 : 0;
    if (depth === 0) continue;
    let at = m.index + m[0].length;
    for (let more = true; more;) {
      const name = /^\s*([A-Za-z_]\w*)/.exec(flat.slice(at));
      if (!name) break;
      const start = at + name[0].length - name[1].length;
      let end = start + name[1].length;
      for (let nest = 0; end < flat.length && (nest > 0 || !/[,;]/.test(flat[end])); end++) nest += /[([{]/.test(flat[end]) ? 1 : /[)\]}]/.test(flat[end]) ? -1 : 0;
      if (wanted.has(name[1]) && flat[start + name[1].length] !== '(') {
        let close = end;
        for (let nest = 0; close < flat.length && !(flat[close] === '}' && nest === 0); close++) nest += flat[close] === '{' ? 1 : flat[close] === '}' ? -1 : 0;
        const own = `t2u_own_${name[1]}`;
        const use = new RegExp(`(?<![.\\w])${name[1]}\\b`, 'g');
        const edit = (text) => text.slice(0, start) + own + text.slice(start + name[1].length, end) + text.slice(end, close).replace(use, own) + text.slice(close);
        out = edit(out);
        flat = edit(flat);
        end += own.length - name[1].length;
      }
      more = flat[end] === ',';
      at = end + 1;
    }
    declaration.lastIndex = Math.max(at - 1, m.index + 1);
  }
  return out;
}
