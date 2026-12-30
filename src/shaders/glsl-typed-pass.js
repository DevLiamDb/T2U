/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
/**
 * GLSL -> GLSL pass that runs before the regex translator in compile-urp.js.
 * It rewrites only what needs operand types to be translated correctly:
 *   m[i]            GLSL column, HLSL row
 *   a == b          bool in GLSL, boolN in HLSL
 *   Ray(o, d)       HLSL has no struct constructors
 *   s.m * v         matrix product hidden behind a struct member
 * Anything it cannot type is left untouched.
 */

const SCALARS = new Set(['float', 'int', 'uint', 'bool']);
const VEC_RE = /^([iub]?)vec([234])$/;
const MAT_RE = /^mat([234])$/;
const QUALIFIERS = new Set([
  'const', 'in', 'out', 'inout', 'uniform', 'varying', 'attribute', 'flat', 'smooth', 'noperspective',
  'centroid', 'lowp', 'mediump', 'highp', 'invariant',
]);
const SAMPLER_RE = /^[iu]?sampler\w+$/;
const PAREN_KEYWORDS = new Set(['if', 'for', 'while', 'switch']);
const KEYWORDS = new Set([...PAREN_KEYWORDS, 'else', 'do', 'return', 'break', 'continue', 'discard', 'case', 'default', 'precision', 'struct', 'layout']);

const BUILTIN_VARS = {
  position: 'vec3', normal: 'vec3', uv: 'vec2', cameraPosition: 'vec3',
  modelMatrix: 'mat4', viewMatrix: 'mat4', t2u_cameraToWorld: 'mat4', projectionMatrix: 'mat4', modelViewMatrix: 'mat4', instanceMatrix: 'mat4',
  normalMatrix: 'mat3',
  gl_FragCoord: 'vec4', gl_FragColor: 'vec4', gl_Position: 'vec4', gl_PointCoord: 'vec2',
};
const SAME_AS_FIRST = new Set([
  'abs', 'sign', 'floor', 'ceil', 'fract', 'round', 'trunc', 'normalize', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan',
  'exp', 'log', 'exp2', 'log2', 'sqrt', 'inversesqrt', 'pow', 'mod', 'min', 'max', 'clamp', 'mix', 'reflect', 'refract',
  'faceforward', 'radians', 'degrees', 'dFdx', 'dFdy', 'fwidth', 'transpose', 'inverse', 'matrixCompMult',
]);
const FLOAT_CALLS = new Set(['dot', 'length', 'distance', 'determinant']);

const BINARY_PREC = {
  '||': 1, '^^': 2, '&&': 3, '|': 4, '^': 5, '&': 6, '==': 7, '!=': 7,
  '<': 8, '>': 8, '<=': 8, '>=': 8, '<<': 9, '>>': 9, '+': 10, '-': 10, '*': 11, '/': 11, '%': 11,
};
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);

const isVec = (t) => VEC_RE.test(t || '');
const isMat = (t) => MAT_RE.test(t || '');
const matDim = (t) => Number(t[3]);

function tokenize(src) {
  const re = /((?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?<=^|\n)[ \t]*#(?:\\\r?\n|[^\n])*)*)([A-Za-z_]\w*|(?:0[xX][\da-fA-F]+|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)[a-zA-Z]*|<<=|>>=|[-+*/%&|^=!<>]=|&&|\|\||\^\^|\+\+|--|<<|>>|[\s\S]|$)/g;
  const toks = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    toks.push({ pre: m[1], v: m[2] });
    if (m[2] === '') break;
  }
  return toks;
}

function swizzleType(base, sw) {
  const m = VEC_RE.exec(base || '');
  if (!m || !/^(?:[xyzw]{1,4}|[rgba]{1,4}|[stpq]{1,4})$/.test(sw)) return null;
  if (sw.length > 1) return `${m[1]}vec${sw.length}`;
  return { '': 'float', i: 'int', u: 'uint', b: 'bool' }[m[1]];
}

const COMPONENT = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3, s: 0, t: 1, p: 2, q: 3 };

export function applyTypedGlslPass(src) {
  const toks = tokenize(src);
  const structs = new Map();
  const funcs = new Map();
  const warnings = [];
  const isType = (v) => SCALARS.has(v) || VEC_RE.test(v) || MAT_RE.test(v) || structs.has(v) || SAMPLER_RE.test(v);

  const skipBalanced = (i, open, close) => {
    let d = 0;
    for (; i < toks.length; i++) {
      if (toks[i].v === open) d++;
      else if (toks[i].v === close && --d === 0) return i;
    }
    return toks.length - 1;
  };

  const parseFields = (from, to) => {
    const fields = [];
    let type = null;
    for (let i = from; i < to; i++) {
      const v = toks[i].v;
      if (v === ';') { type = null; continue; }
      if (v === ',' || QUALIFIERS.has(v)) continue;
      if (!type) { type = v; continue; }
      let arr = '';
      if (toks[i + 1].v === '[') {
        const end = skipBalanced(i + 1, '[', ']');
        arr = toks.slice(i + 1, end + 1).map((t) => t.v).join('');
        fields.push({ type, name: v, arr });
        i = end;
      } else {
        fields.push({ type, name: v, arr });
      }
    }
    return fields;
  };

  // Struct layouts and function signatures are needed before any body is read
  const usedCtors = new Set();
  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    const v = toks[i].v;
    if (v === 'struct' && depth === 0 && toks[i + 2]?.v === '{') {
      const end = skipBalanced(i + 2, '{', '}');
      const fields = parseFields(i + 3, end);
      structs.set(toks[i + 1].v, fields);
      toks[i].structDef = { name: toks[i + 1].v, fields, end };
      i = end;
    } else if (v === '{') depth++;
    else if (v === '}') depth--;
    else if (depth === 0 && toks[i + 2]?.v === '(' && isType(v) && /^[A-Za-z_]\w*$/.test(toks[i + 1].v)) {
      const end = skipBalanced(i + 2, '(', ')');
      const params = [];
      let cur = null;
      for (let j = i + 3; j < end; j++) {
        const p = toks[j].v;
        if (p === ',') cur = null;
        else if (!cur && !QUALIFIERS.has(p)) { cur = p; params.push(p); }
      }
      const name = toks[i + 1].v;
      if (!funcs.has(name)) funcs.set(name, []);
      funcs.get(name).push({ ret: v, params: params.filter((p) => p !== 'void') });
      i = end;
    }
  }

  const scopes = [{ vars: new Map(Object.entries(BUILTIN_VARS).map(([k, t]) => [k, { type: t, arr: 0, builtin: true }])) }, { vars: new Map() }];
  const lookup = (name) => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const hit = scopes[i].vars.get(name);
      if (hit) return hit;
    }
    return null;
  };
  const declare = (name, type, arr) => scopes[scopes.length - 1].vars.set(name, { type, arr });

  let p = 0;
  const peek = (n = 0) => toks[p + n]?.v ?? '';
  const take = () => toks[p++];

  const callType = (name, args) => {
    if (funcs.has(name)) {
      const sigs = funcs.get(name).filter((s) => s.params.length === args.length);
      const exact = sigs.filter((s) => s.params.every((t, i) => !args[i].type || t === args[i].type));
      const rets = new Set((exact.length ? exact : sigs).map((s) => s.ret));
      return rets.size === 1 ? [...rets][0] : null;
    }
    if (isType(name)) return name;
    if (FLOAT_CALLS.has(name)) return 'float';
    if (name === 'cross') return 'vec3';
    if (name === 'texture2D' || name === 'textureCube') return 'vec4';
    // min(1.0, v) is invalid GLSL, so the first argument always carries the shape, except step/smoothstep
    if (name === 'step' || name === 'smoothstep') return args[args.length - 1]?.type ?? null;
    return SAME_AS_FIRST.has(name) ? args[0]?.type ?? null : null;
  };

  const mulType = (a, b) => {
    if (isMat(a) && isVec(b)) return b;
    if (isVec(a) && isMat(b)) return a;
    if (isMat(a)) return a;
    if (isMat(b) || isVec(b)) return b;
    return a;
  };

  function primary() {
    const t = take();
    const node = { pre: t.pre, text: t.v, type: null, kind: 'other', arr: 0 };
    if (t.v === '(') {
      const inner = expression();
      node.text = `(${inner.pre}${inner.text}`;
      while (peek() === ',') {
        const comma = take();
        const next = expression();
        node.text += `${comma.pre},${next.pre}${next.text}`;
        inner.type = next.type;
      }
      if (peek() !== ')') throw new Error('expected )');
      const c = take();
      node.text += `${c.pre})`;
      node.type = inner.type;
      node.kind = 'paren';
      node.forced = inner.forced;
      node.hidden = inner.hidden;
      return node;
    }
    if (/^[\d.]/.test(t.v)) {
      if (!/\d/.test(t.v)) throw new Error('bad number');
      node.type = /^(?:0[xX][\da-fA-F]+|\d+)[uU]?$/.test(t.v) ? (/[uU]$/.test(t.v) ? 'uint' : 'int') : 'float';
      node.kind = 'num';
      return node;
    }
    if (!/^[A-Za-z_]/.test(t.v) || KEYWORDS.has(t.v)) throw new Error(`unexpected ${t.v}`);
    node.kind = 'ident';
    if (peek() === '(') {
      const open = take();
      const args = [];
      let text = `${open.pre}(`;
      while (peek() !== ')') {
        const a = expression();
        args.push(a);
        text += `${a.pre}${a.text}`;
        if (peek() === ',') { const c = take(); text += `${c.pre},`; } else if (peek() !== ')') throw new Error('expected , or )');
      }
      text += `${take().pre})`;
      const ctorOf = MAT_RE.exec(t.v);
      node.type = callType(t.v, args);
      node.kind = isVec(t.v) || ctorOf ? 'ctor' : 'call';
      if (structs.has(t.v)) {
        usedCtors.add(t.v);
        node.text = `t2u_new_${t.v}${text}`;
      } else if (ctorOf && args.length === 1 && isMat(args[0].type) && !args[0].builtin) {
        const from = matDim(args[0].type);
        const to = Number(ctorOf[1]);
        if (from === to) node.text = `(${args[0].text})`;
        else node.text = from > to ? `((float${to}x${to})(${args[0].text}))` : `t2u_mat${to}from${from}(${args[0].text})`;
      } else {
        node.text = t.v + text;
      }
      return node;
    }
    if (t.v === 'true' || t.v === 'false') { node.type = 'bool'; return node; }
    const info = lookup(t.v);
    if (info) {
      node.type = info.type;
      node.arr = info.arr;
      node.builtin = info.builtin;
    }
    return node;
  }

  function postfix() {
    let n = primary();
    for (;;) {
      const op = peek();
      if (op === '.') {
        const dot = take();
        const f = take();
        if (peek() === '(') { // array.length()
          const o = take();
          const c = take();
          n = { ...n, text: `${n.text}.${f.v}${o.pre}(${c.pre})`, type: 'int', kind: 'call', arr: 0 };
          continue;
        }
        const field = !n.arr && structs.get(n.type)?.find((x) => x.name === f.v);
        if (field) {
          n = { pre: n.pre, text: `${n.text}${dot.pre}.${f.pre}${f.v}`, type: field.type, arr: field.arr ? 1 : 0, kind: 'member', hidden: isMat(field.type) };
        } else if (n.kind === 'column' && f.v.length === 1 && f.v in COMPONENT) {
          n = { pre: n.pre, text: `${n.mat}[${COMPONENT[f.v]}][${n.idx}]`, type: 'float', arr: 0, kind: 'other' };
        } else {
          const simple = n.kind === 'ident';
          n = { ...n, text: `${n.text}${dot.pre}.${f.pre}${f.v}`, type: swizzleType(n.type, f.v), arr: 0, kind: simple ? 'swizzle' : 'other', colSwizzle: n.kind === 'column' ? { col: n, sw: f.v } : null };
        }
      } else if (op === '[') {
        const o = take();
        const idx = expression();
        if (peek() !== ']') throw new Error('expected ]');
        const c = take();
        const raw = `${n.text}${o.pre}[${idx.pre}${idx.text}${c.pre}]`;
        if (n.arr) {
          n = { pre: n.pre, text: raw, type: n.type, arr: 0, kind: 'element', hidden: isMat(n.type) };
        } else if (n.kind === 'column') {
          // projectionMatrix[1][1] keeps its own rule in compile-urp.js (DX12 flips its sign)
          const text = n.builtin && idx.text === n.idx ? `${n.mat}[${n.idx}][${idx.text}]` : `${n.mat}[${idx.text}][${n.idx}]`;
          n = { pre: n.pre, text, type: 'float', arr: 0, kind: 'other' };
        } else if (isMat(n.type)) {
          n = { pre: n.pre, text: `t2u_col(${n.text}, ${idx.text})`, type: `vec${matDim(n.type)}`, arr: 0, kind: 'column', mat: n.text, idx: idx.text, builtin: n.builtin };
        } else {
          const v = VEC_RE.exec(n.type || '');
          n = { pre: n.pre, text: raw, type: v ? swizzleType(n.type, 'x') : null, arr: 0, kind: 'other' };
        }
      } else if (op === '++' || op === '--') {
        const o = take();
        n = { ...n, text: `${n.text}${o.pre}${o.v}`, kind: 'other' };
      } else {
        return n;
      }
    }
  }

  function unary() {
    if (['-', '+', '!', '~', '++', '--'].includes(peek())) {
      const o = take();
      const a = unary();
      return { pre: o.pre, text: `${o.v}${a.pre}${a.text}`, type: a.type, kind: 'other', arr: 0 };
    }
    return postfix();
  }

  const SIMPLE_LHS = new Set(['ident', 'swizzle', 'ctor', 'paren']);

  function combine(l, o, r) {
    const plain = { pre: l.pre, text: `${l.text}${o.pre}${o.v}${r.pre}${r.text}`, type: null, kind: 'other', arr: 0 };
    if (o.v === '==' || o.v === '!=') {
      plain.type = 'bool';
      if (isVec(l.type) || isMat(l.type) || isVec(r.type) || isMat(r.type)) {
        plain.text = `${o.v === '==' ? 'all' : 'any'}(${plain.text})`;
        plain.kind = 'call';
      } else if (structs.has(l.type)) {
        warnings.push(`struct comparison on ${l.type} is not translated`);
      }
      return plain;
    }
    if (BINARY_PREC[o.v] < 9) { plain.type = 'bool'; return plain; }
    plain.type = o.v === '*' ? mulType(l.type, r.type) : isMat(l.type) || isVec(l.type) ? l.type : r.type && !SCALARS.has(r.type) ? r.type : l.type;
    if (o.v !== '*') return plain;
    const algebraic = (isMat(l.type) && (isMat(r.type) || isVec(r.type))) || (isVec(l.type) && isMat(r.type));
    if (!algebraic) return plain;
    // The regex translator already handles plain matrix names and constructors; only take over when it
    // cannot see the matrix. A missed product still compiles in HLSL, as a per-element one.
    const unseen = (n) => isMat(n.type) && !n.chain && n.kind !== 'ident' && n.kind !== 'ctor';
    plain.chain = isMat(l.type) && isMat(r.type) && (l.chain || l.kind === 'ident') && r.kind === 'ident';
    const vecOnLeft = isVec(l.type) && !SIMPLE_LHS.has(l.kind);
    if (l.hidden || r.hidden || l.forced || r.forced || unseen(l) || unseen(r) || vecOnLeft) {
      plain.text = `mul(${l.text}, ${r.text})`;
      plain.kind = 'call';
      plain.forced = true;
      plain.chain = false;
    }
    return plain;
  }

  function binary(minPrec) {
    let l = unary();
    for (;;) {
      const prec = BINARY_PREC[peek()];
      if (!prec || prec < minPrec) return l;
      const o = take();
      l = combine(l, o, binary(prec + 1));
    }
  }

  function assignColumn(l, o, r) {
    const { mat, idx } = l;
    const cur = `t2u_col(${mat}, ${idx})`;
    const value = o.v === '=' ? r.text : `${cur} ${o.v.slice(0, -1)} (${r.text})`;
    return { pre: l.pre, text: `t2u_setcol(${mat}, ${idx}, ${value})`, type: l.type, kind: 'other', arr: 0 };
  }

  function expression() {
    const c = binary(1);
    if (peek() === '?') {
      const q = take();
      const a = expression();
      if (peek() !== ':') throw new Error('expected :');
      const col = take();
      const b = expression();
      return { pre: c.pre, text: `${c.text}${q.pre}?${a.pre}${a.text}${col.pre}:${b.pre}${b.text}`, type: a.type || b.type, kind: 'other', arr: 0 };
    }
    if (!ASSIGN_OPS.has(peek())) return c;
    const o = take();
    const r = expression();
    if (c.kind === 'column') return assignColumn(c, o, r);
    if (c.colSwizzle) {
      const { col, sw } = c.colSwizzle;
      if (o.v === '=' && sw === 'xyz' && col.type === 'vec4') {
        return assignColumn(col, o, { text: `vec4(${r.text}, ${col.mat}[3][${col.idx}])` });
      }
      warnings.push(`partial write to matrix column (.${sw}) is not translated`);
    }
    if (o.v === '*=' && isMat(r.type) && (r.hidden || r.forced || c.hidden || c.kind !== 'ident')) {
      return { pre: c.pre, text: `${c.text} = mul(${c.text}, ${r.text})`, type: c.type, kind: 'other', arr: 0 };
    }
    return { pre: c.pre, text: `${c.text}${o.pre}${o.v}${r.pre}${r.text}`, type: c.type, kind: 'other', arr: 0 };
  }

  const out = [];
  const emit = (t) => out.push(t.pre, t.v);

  while (p < toks.length) {
    const t = toks[p];
    const v = t.v;

    if (t.structDef) {
      const { name, fields, end } = t.structDef;
      while (p <= end) emit(take());
      while (p < toks.length && peek() !== ';' && peek() !== '') {
        if (/^[A-Za-z_]/.test(peek())) declare(peek(), name, peek(1) === '[' ? 1 : 0);
        emit(take());
      }
      if (peek() === ';') emit(take());
      out.push({ ctor: name, fields });
      continue;
    }
    if (v === '{') {
      const top = scopes[scopes.length - 1];
      if (top.header) top.header = false;
      else scopes.push({ vars: new Map() });
      emit(take());
      continue;
    }
    if (v === '}') {
      if (scopes.length > 2) scopes.pop();
      emit(take());
      continue;
    }
    if (v === ';') {
      if (scopes[scopes.length - 1].header) scopes.pop();
      emit(take());
      continue;
    }
    if (PAREN_KEYWORDS.has(v)) {
      emit(take());
      if (peek() === '(') emit(take());
      continue;
    }
    if (v === 'layout' || v === 'precision') {
      const stop = v === 'layout' ? ')' : ';';
      while (p < toks.length && peek() !== stop && peek() !== '') emit(take());
      if (peek() === stop) emit(take());
      continue;
    }
    if (KEYWORDS.has(v) || QUALIFIERS.has(v) || v === 'void') {
      if (v === 'void' && toks[p + 2]?.v === '(' && scopes.length === 2) scopes.push({ vars: new Map(), header: true });
      emit(take());
      continue;
    }

    // Declaration: `type name`, `type[n] name`, and the `, name2` that may follow
    let nameAt = p + 1;
    if (isType(v) && peek(1) === '[') nameAt = skipBalanced(p + 1, '[', ']') + 1;
    if (isType(v) && /^[A-Za-z_]/.test(toks[nameAt]?.v || '')) {
      const typeArr = nameAt > p + 1 ? 1 : 0;
      if (toks[nameAt + 1]?.v === '(' && scopes.length === 2) {
        scopes.push({ vars: new Map(), header: true });
        while (p <= nameAt + 1) emit(take());
        continue;
      }
      while (p < nameAt) emit(take());
      for (;;) {
        const nameTok = take();
        emit(nameTok);
        let arr = typeArr;
        while (peek() === '[') {
          const end = skipBalanced(p, '[', ']');
          while (p <= end) emit(take());
          arr = 1;
        }
        if (peek() === '=') {
          emit(take());
          const from = p;
          try {
            const e = expression();
            out.push(e.pre, e.text);
          } catch {
            p = from;
          }
        }
        // Registered after its initialiser: `vec3 p = f(p)` reads the outer p
        declare(nameTok.v, v, arr);
        const next = toks[p + 1]?.v || '';
        if (peek() === ',' && /^[A-Za-z_]/.test(next) && !isType(next) && !QUALIFIERS.has(next)) {
          emit(take());
          continue;
        }
        break;
      }
      continue;
    }

    const from = p;
    const warned = warnings.length;
    try {
      const e = expression();
      out.push(e.pre, e.text);
    } catch {
      p = from;
      warnings.length = warned;
      emit(take());
    }
  }

  const code = out.map((piece) => {
    if (typeof piece === 'string') return piece;
    if (!usedCtors.has(piece.ctor)) return '';
    const params = piece.fields.map((f, i) => `${f.type} a${i}${f.arr}`).join(', ');
    const body = piece.fields.map((f, i) => `t2u_r.${f.name} = a${i};`).join(' ');
    return `\n${piece.ctor} t2u_new_${piece.ctor}(${params}) { ${piece.ctor} t2u_r; ${body} return t2u_r; }\n`;
  }).join('');

  return { code, warnings: [...new Set(warnings)] };
}

const cols = (n, row) => Array.from({ length: n }, (_, r) => row(r)).join(', ');

/** HLSL side of the names emitted above; only the overloads a shader calls are worth declaring, but all are cheap. */
export const TYPED_PASS_HLSL = [2, 3, 4].map((n) => `
            float${n} t2u_col(float${n}x${n} m, int i) { return float${n}(${cols(n, (r) => `m[${r}][i]`)}); }
            void t2u_setcol(inout float${n}x${n} m, int i, float${n} v) {
                float${n} s = float${n}(${cols(n, (c) => `i == ${c} ? 1.0 : 0.0`)});
                ${Array.from({ length: n }, (_, r) => `m[${r}] = m[${r}] * (1.0 - s) + v[${r}] * s;`).join(' ')}
            }`).join('') + `
            float3x3 t2u_mat3from2(float2x2 m) { return float3x3(m[0], 0, m[1], 0, 0, 0, 1); }
            float4x4 t2u_mat4from2(float2x2 m) { return float4x4(m[0], 0, 0, m[1], 0, 0, 0, 0, 1, 0, 0, 0, 0, 1); }
            float4x4 t2u_mat4from3(float3x3 m) { return float4x4(m[0], 0, m[1], 0, m[2], 0, 0, 0, 0, 1); }
`;
