// Copyright (c) 2026 Yusuke Nakamura. Licensed under the ISC License.

// ホワイトリスト型・安全式評価器（eval / new Function 不使用）
// YAML 内の condition / formula をトークン化→再帰下降パース→安全評価する純粋モジュール。

export type ExprResult<T = unknown> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export type ExprEnv = Readonly<Record<string, unknown>>;

const MAX_EXPR_LENGTH = 2048;
const MAX_AST_DEPTH = 64;

// プロトタイプ汚染および内部オブジェクト参照を物理遮断する禁止キー集合
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

const ALLOWED_FUNCTIONS = new Set<string>([
  'min',
  'max',
  'count',
  'count_unique',
  'abs',
  'floor',
  'ceil',
  'round',
  'clamp',
  'manhattan_dist',
  'chebyshev_dist',
  'is_within_3x3',
  'is_within_manhattan',
  'is_in_front_of',
  'buff_stacks',
]);

type TokenKind =
  | 'number'
  | 'string'
  | 'boolean'
  | 'null'
  | 'ident'
  | 'in'
  | '&&'
  | '||'
  | '=='
  | '!='
  | '<='
  | '>='
  | '<'
  | '>'
  | '!'
  | '+'
  | '-'
  | '*'
  | '/'
  | '('
  | ')'
  | ','
  | '.'
  | '=>'
  | 'eof';

interface Token {
  kind: TokenKind;
  raw: string;
  value?: number | string | boolean | null;
  pos: number;
}

export type ExprNode =
  | { kind: 'literal'; value: number | string | boolean | null }
  | { kind: 'ident'; name: string }
  | { kind: 'member'; object: ExprNode; property: string }
  | { kind: 'unary'; op: '!' | '-' | '+'; operand: ExprNode }
  | {
      kind: 'binary';
      op: '||' | '&&' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | '+' | '-' | '*' | '/';
      left: ExprNode;
      right: ExprNode;
    }
  | { kind: 'call'; callee: string; args: ExprNode[] }
  | { kind: 'arrow'; param: string; body: ExprNode };

function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function tokenize(source: string): ExprResult<Token[]> {
  if (source.length > MAX_EXPR_LENGTH) {
    return {
      ok: false,
      error: `Expression length (${source.length}) exceeds maximum allowed (${MAX_EXPR_LENGTH}).`,
    };
  }

  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i] ?? '';

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }

    const start = i;

    // 2文字演算子
    const two = source.slice(i, i + 2);
    if (
      two === '&&' ||
      two === '||' ||
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>=' ||
      two === '=>'
    ) {
      tokens.push({ kind: two, raw: two, pos: start });
      i += 2;
      continue;
    }

    // 1文字演算子・区切り記号
    if (
      ch === '<' ||
      ch === '>' ||
      ch === '!' ||
      ch === '+' ||
      ch === '-' ||
      ch === '*' ||
      ch === '/' ||
      ch === '(' ||
      ch === ')' ||
      ch === ',' ||
      ch === '.'
    ) {
      tokens.push({ kind: ch, raw: ch, pos: start });
      i += 1;
      continue;
    }

    // 文字列リテラル（シングル／ダブルクォート）
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      let str = '';
      let closed = false;
      while (i < source.length) {
        const cur = source[i] ?? '';
        if (cur === '\\') {
          i += 1;
          if (i >= source.length) {
            return { ok: false, error: `Unterminated escape sequence at position ${start}.` };
          }
          const esc = source[i] ?? '';
          switch (esc) {
            case "'":
              str += "'";
              break;
            case '"':
              str += '"';
              break;
            case '\\':
              str += '\\';
              break;
            case 'n':
              str += '\n';
              break;
            case 't':
              str += '\t';
              break;
            case 'r':
              str += '\r';
              break;
            default:
              str += esc;
              break;
          }
          i += 1;
          continue;
        }
        if (cur === quote) {
          closed = true;
          i += 1;
          break;
        }
        str += cur;
        i += 1;
      }
      if (!closed) {
        return { ok: false, error: `Unterminated string literal at position ${start}.` };
      }
      tokens.push({ kind: 'string', raw: source.slice(start, i), value: str, pos: start });
      continue;
    }

    // 数値リテラル
    if (isDigit(ch)) {
      let hasDot = false;
      while (i < source.length) {
        const cur = source[i] ?? '';
        if (isDigit(cur)) {
          i += 1;
        } else if (cur === '.' && !hasDot && isDigit(source[i + 1] ?? '')) {
          hasDot = true;
          i += 1;
        } else {
          break;
        }
      }
      const raw = source.slice(start, i);
      const num = Number(raw);
      if (!Number.isFinite(num)) {
        return { ok: false, error: `Invalid numeric literal '${raw}' at position ${start}.` };
      }
      tokens.push({ kind: 'number', raw, value: num, pos: start });
      continue;
    }

    // 識別子・キーワード
    if (isIdentStart(ch)) {
      while (i < source.length && isIdentPart(source[i] ?? '')) {
        i += 1;
      }
      const raw = source.slice(start, i);
      if (raw === 'true') {
        tokens.push({ kind: 'boolean', raw, value: true, pos: start });
      } else if (raw === 'false') {
        tokens.push({ kind: 'boolean', raw, value: false, pos: start });
      } else if (raw === 'null') {
        tokens.push({ kind: 'null', raw, value: null, pos: start });
      } else if (raw === 'in') {
        tokens.push({ kind: 'in', raw, pos: start });
      } else {
        tokens.push({ kind: 'ident', raw, pos: start });
      }
      continue;
    }

    return { ok: false, error: `Unexpected character '${ch}' at position ${start}.` };
  }

  tokens.push({ kind: 'eof', raw: '', pos: source.length });
  return { ok: true, value: tokens };
}

class Parser {
  private readonly tokens: readonly Token[];
  private cursor = 0;
  private depth = 0;

  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): Token {
    const idx = Math.min(this.cursor + offset, this.tokens.length - 1);
    const tok = this.tokens[idx];
    if (!tok) {
      return { kind: 'eof', raw: '', pos: 0 };
    }
    return tok;
  }

  private advance(): Token {
    const tok = this.peek();
    if (this.cursor < this.tokens.length - 1) {
      this.cursor += 1;
    }
    return tok;
  }

  private enter(): ExprResult<null> {
    this.depth += 1;
    if (this.depth > MAX_AST_DEPTH) {
      return { ok: false, error: `Expression nesting exceeds maximum depth (${MAX_AST_DEPTH}).` };
    }
    return { ok: true, value: null };
  }

  private leave(): void {
    this.depth -= 1;
  }

  parseRoot(): ExprResult<ExprNode> {
    if (this.peek().kind === 'eof') {
      return { ok: false, error: 'Expression is empty.' };
    }
    const expr = this.parseOr();
    if (!expr.ok) {
      return expr;
    }
    const trailing = this.peek();
    if (trailing.kind !== 'eof') {
      return {
        ok: false,
        error: `Unexpected token '${trailing.raw}' at position ${trailing.pos}.`,
      };
    }
    return expr;
  }

  private parseOr(): ExprResult<ExprNode> {
    const guard = this.enter();
    if (!guard.ok) return guard;
    try {
      let left = this.parseAnd();
      if (!left.ok) return left;

      while (this.peek().kind === '||') {
        this.advance();
        const right = this.parseAnd();
        if (!right.ok) return right;
        left = { ok: true, value: { kind: 'binary', op: '||', left: left.value, right: right.value } };
      }
      return left;
    } finally {
      this.leave();
    }
  }

  private parseAnd(): ExprResult<ExprNode> {
    let left = this.parseEquality();
    if (!left.ok) return left;

    while (this.peek().kind === '&&') {
      this.advance();
      const right = this.parseEquality();
      if (!right.ok) return right;
      left = { ok: true, value: { kind: 'binary', op: '&&', left: left.value, right: right.value } };
    }
    return left;
  }

  private parseEquality(): ExprResult<ExprNode> {
    let left = this.parseComparison();
    if (!left.ok) return left;

    while (this.peek().kind === '==' || this.peek().kind === '!=') {
      const op = this.advance().kind as '==' | '!=';
      const right = this.parseComparison();
      if (!right.ok) return right;
      left = { ok: true, value: { kind: 'binary', op, left: left.value, right: right.value } };
    }
    return left;
  }

  private parseComparison(): ExprResult<ExprNode> {
    let left = this.parseAdditive();
    if (!left.ok) return left;

    while (
      this.peek().kind === '<' ||
      this.peek().kind === '<=' ||
      this.peek().kind === '>' ||
      this.peek().kind === '>=' ||
      this.peek().kind === 'in'
    ) {
      const op = this.advance().kind as '<' | '<=' | '>' | '>=' | 'in';
      const right = this.parseAdditive();
      if (!right.ok) return right;
      left = { ok: true, value: { kind: 'binary', op, left: left.value, right: right.value } };
    }
    return left;
  }

  private parseAdditive(): ExprResult<ExprNode> {
    let left = this.parseMultiplicative();
    if (!left.ok) return left;

    while (this.peek().kind === '+' || this.peek().kind === '-') {
      const op = this.advance().kind as '+' | '-';
      const right = this.parseMultiplicative();
      if (!right.ok) return right;
      left = { ok: true, value: { kind: 'binary', op, left: left.value, right: right.value } };
    }
    return left;
  }

  private parseMultiplicative(): ExprResult<ExprNode> {
    let left = this.parseUnary();
    if (!left.ok) return left;

    while (this.peek().kind === '*' || this.peek().kind === '/') {
      const op = this.advance().kind as '*' | '/';
      const right = this.parseUnary();
      if (!right.ok) return right;
      left = { ok: true, value: { kind: 'binary', op, left: left.value, right: right.value } };
    }
    return left;
  }

  private parseUnary(): ExprResult<ExprNode> {
    const kind = this.peek().kind;
    if (kind === '!' || kind === '-' || kind === '+') {
      this.advance();
      const operand = this.parseUnary();
      if (!operand.ok) return operand;
      return { ok: true, value: { kind: 'unary', op: kind, operand: operand.value } };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): ExprResult<ExprNode> {
    let node = this.parsePrimary();
    if (!node.ok) return node;

    while (this.peek().kind === '.') {
      this.advance();
      const propTok = this.peek();
      if (propTok.kind !== 'ident') {
        return {
          ok: false,
          error: `Expected property name after '.' at position ${propTok.pos}.`,
        };
      }
      this.advance();
      node = {
        ok: true,
        value: { kind: 'member', object: node.value, property: propTok.raw },
      };
    }

    return node;
  }

  private parseCallArg(): ExprResult<ExprNode> {
    // 組み込み高階関数向けの単一引数アロー式: `u => u.profile.birthplace == 'syndicate'`
    if (this.peek().kind === 'ident' && this.peek(1).kind === '=>') {
      const paramTok = this.advance();
      if (FORBIDDEN_KEYS.has(paramTok.raw)) {
        return {
          ok: false,
          error: `Forbidden lambda parameter name '${paramTok.raw}'.`,
        };
      }
      this.advance(); // consume '=>'
      const body = this.parseOr();
      if (!body.ok) return body;
      return { ok: true, value: { kind: 'arrow', param: paramTok.raw, body: body.value } };
    }
    return this.parseOr();
  }

  private parsePrimary(): ExprResult<ExprNode> {
    const tok = this.peek();

    if (tok.kind === 'number' || tok.kind === 'string' || tok.kind === 'boolean' || tok.kind === 'null') {
      this.advance();
      return {
        ok: true,
        value: { kind: 'literal', value: tok.value ?? null },
      };
    }

    if (tok.kind === '(') {
      this.advance();
      const inner = this.parseOr();
      if (!inner.ok) return inner;
      if (this.peek().kind !== ')') {
        return {
          ok: false,
          error: `Expected ')' at position ${this.peek().pos}.`,
        };
      }
      this.advance();
      return inner;
    }

    if (tok.kind === 'ident') {
      this.advance();
      // 関数呼び出し
      if (this.peek().kind === '(') {
        this.advance();
        const args: ExprNode[] = [];
        if (this.peek().kind !== ')') {
          while (true) {
            const arg = this.parseCallArg();
            if (!arg.ok) return arg;
            args.push(arg.value);
            if (this.peek().kind === ',') {
              this.advance();
              continue;
            }
            break;
          }
        }
        if (this.peek().kind !== ')') {
          return {
            ok: false,
            error: `Expected ')' after arguments to '${tok.raw}' at position ${this.peek().pos}.`,
          };
        }
        this.advance();
        return { ok: true, value: { kind: 'call', callee: tok.raw, args } };
      }

      return { ok: true, value: { kind: 'ident', name: tok.raw } };
    }

    return {
      ok: false,
      error: `Unexpected token '${tok.raw || 'EOF'}' at position ${tok.pos}.`,
    };
  }
}

const PARSED_EXPR_CACHE = new Map<string, ExprResult<ExprNode>>();
const MAX_PARSED_EXPR_CACHE = 1024;

export function parseExpr(source: string): ExprResult<ExprNode> {
  const cached = PARSED_EXPR_CACHE.get(source);
  if (cached !== undefined) {
    return cached;
  }
  const tokensRes = tokenize(source);
  const result: ExprResult<ExprNode> = tokensRes.ok
    ? new Parser(tokensRes.value).parseRoot()
    : tokensRes;
  if (PARSED_EXPR_CACHE.size >= MAX_PARSED_EXPR_CACHE) {
    PARSED_EXPR_CACHE.clear();
  }
  PARSED_EXPR_CACHE.set(source, result);
  return result;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val) && !(val instanceof Set);
}

interface GridPointLike {
  x: number;
  y: number;
}

function extractSinglePoint(val: unknown): GridPointLike | null {
  if (!isPlainRecord(val)) return null;
  const x = val.x;
  const y = val.y;
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    return null;
  }
  return { x, y };
}

function extractGridPoints(val: unknown): GridPointLike[] | null {
  if (val === null || val === undefined) return null;
  if (Array.isArray(val)) {
    const pts: GridPointLike[] = [];
    for (const item of val) {
      const p = extractSinglePoint(item);
      if (p) pts.push(p);
    }
    return pts.length > 0 ? pts : null;
  }
  const single = extractSinglePoint(val);
  return single ? [single] : null;
}

function computeMinGridDistance(
  a: readonly GridPointLike[],
  b: readonly GridPointLike[],
  metric: 'manhattan' | 'chebyshev'
): number {
  let best = Number.POSITIVE_INFINITY;
  for (const pa of a) {
    for (const pb of b) {
      const dx = Math.abs(pa.x - pb.x);
      const dy = Math.abs(pa.y - pb.y);
      const dist = metric === 'manhattan' ? dx + dy : Math.max(dx, dy);
      if (dist < best) {
        best = dist;
      }
    }
  }
  return best;
}

function expectFiniteNumber(val: unknown, context: string): ExprResult<number> {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    return {
      ok: false,
      error: `Expected finite number in ${context} (received ${String(val)}).`,
    };
  }
  return { ok: true, value: val };
}

function isEqualValue(a: unknown, b: unknown): boolean {
  const normA = a === undefined ? null : a;
  const normB = b === undefined ? null : b;
  return normA === normB;
}

function evalNode(node: ExprNode, env: ExprEnv): ExprResult<unknown> {
  switch (node.kind) {
    case 'literal':
      return { ok: true, value: node.value };

    case 'ident': {
      if (FORBIDDEN_KEYS.has(node.name)) {
        return { ok: false, error: `Access to forbidden identifier '${node.name}' is blocked.` };
      }
      if (!Object.prototype.hasOwnProperty.call(env, node.name)) {
        return { ok: false, error: `Unknown identifier '${node.name}'.` };
      }
      const val = env[node.name];
      if (typeof val === 'number' && !Number.isFinite(val)) {
        return { ok: false, error: `Identifier '${node.name}' holds non-finite number.` };
      }
      return { ok: true, value: val === undefined ? null : val };
    }

    case 'member': {
      if (FORBIDDEN_KEYS.has(node.property)) {
        return {
          ok: false,
          error: `Access to forbidden property '${node.property}' is blocked.`,
        };
      }
      const objRes = evalNode(node.object, env);
      if (!objRes.ok) return objRes;
      const obj = objRes.value;
      if (obj === null || obj === undefined) {
        return { ok: true, value: null };
      }
      if (typeof obj === 'string' && node.property === 'length') {
        return { ok: true, value: obj.length };
      }
      if (Array.isArray(obj) && node.property === 'length') {
        return { ok: true, value: obj.length };
      }
      if (typeof obj === 'object') {
        if (!Object.prototype.hasOwnProperty.call(obj, node.property)) {
          return { ok: true, value: null };
        }
        const propVal = (obj as Record<string, unknown>)[node.property];
        if (typeof propVal === 'number' && !Number.isFinite(propVal)) {
          return {
            ok: false,
            error: `Property '${node.property}' holds non-finite number.`,
          };
        }
        return { ok: true, value: propVal === undefined ? null : propVal };
      }
      return { ok: true, value: null };
    }

    case 'unary': {
      const operandRes = evalNode(node.operand, env);
      if (!operandRes.ok) return operandRes;
      if (node.op === '!') {
        return { ok: true, value: !Boolean(operandRes.value) };
      }
      const numRes = expectFiniteNumber(operandRes.value, `unary '${node.op}'`);
      if (!numRes.ok) return numRes;
      const out = node.op === '-' ? -numRes.value : +numRes.value;
      if (!Number.isFinite(out)) {
        return { ok: false, error: `Non-finite result in unary '${node.op}'.` };
      }
      return { ok: true, value: out };
    }

    case 'binary': {
      // 短絡評価（&& / ||）
      if (node.op === '&&') {
        const leftRes = evalNode(node.left, env);
        if (!leftRes.ok) return leftRes;
        if (!Boolean(leftRes.value)) {
          return { ok: true, value: false };
        }
        const rightRes = evalNode(node.right, env);
        if (!rightRes.ok) return rightRes;
        return { ok: true, value: Boolean(rightRes.value) };
      }

      if (node.op === '||') {
        const leftRes = evalNode(node.left, env);
        if (!leftRes.ok) return leftRes;
        if (Boolean(leftRes.value)) {
          return { ok: true, value: true };
        }
        const rightRes = evalNode(node.right, env);
        if (!rightRes.ok) return rightRes;
        return { ok: true, value: Boolean(rightRes.value) };
      }

      const leftRes = evalNode(node.left, env);
      if (!leftRes.ok) return leftRes;
      const rightRes = evalNode(node.right, env);
      if (!rightRes.ok) return rightRes;

      const left = leftRes.value;
      const right = rightRes.value;

      if (node.op === '==') {
        return { ok: true, value: isEqualValue(left, right) };
      }
      if (node.op === '!=') {
        return { ok: true, value: !isEqualValue(left, right) };
      }

      if (node.op === 'in') {
        if (right === null || right === undefined) {
          return { ok: true, value: false };
        }
        if (Array.isArray(right)) {
          return { ok: true, value: right.includes(left) };
        }
        if (right instanceof Set) {
          return { ok: true, value: right.has(left) };
        }
        if (isPlainRecord(right)) {
          if (typeof left !== 'string') {
            return { ok: true, value: false };
          }
          if (FORBIDDEN_KEYS.has(left)) {
            return { ok: false, error: `Membership check for forbidden key '${left}' is blocked.` };
          }
          return { ok: true, value: Object.prototype.hasOwnProperty.call(right, left) };
        }
        return { ok: true, value: false };
      }

      if (node.op === '<' || node.op === '<=' || node.op === '>' || node.op === '>=') {
        // 未解析プロフィール等（null）との比較はクラッシュさせず false を返す
        if (left === null || right === null) {
          return { ok: true, value: false };
        }
        if (typeof left === 'string' && typeof right === 'string') {
          if (node.op === '<') return { ok: true, value: left < right };
          if (node.op === '<=') return { ok: true, value: left <= right };
          if (node.op === '>') return { ok: true, value: left > right };
          return { ok: true, value: left >= right };
        }
        const lNum = expectFiniteNumber(left, `comparison '${node.op}'`);
        if (!lNum.ok) return lNum;
        const rNum = expectFiniteNumber(right, `comparison '${node.op}'`);
        if (!rNum.ok) return rNum;
        if (node.op === '<') return { ok: true, value: lNum.value < rNum.value };
        if (node.op === '<=') return { ok: true, value: lNum.value <= rNum.value };
        if (node.op === '>') return { ok: true, value: lNum.value > rNum.value };
        return { ok: true, value: lNum.value >= rNum.value };
      }

      // 四則演算（+ - * /）
      const lNum = expectFiniteNumber(left, `operator '${node.op}'`);
      if (!lNum.ok) return lNum;
      const rNum = expectFiniteNumber(right, `operator '${node.op}'`);
      if (!rNum.ok) return rNum;

      if (node.op === '/') {
        if (rNum.value === 0) {
          return { ok: false, error: 'Division by zero.' };
        }
        const quotient = lNum.value / rNum.value;
        if (!Number.isFinite(quotient)) {
          return { ok: false, error: 'Division produced non-finite number.' };
        }
        return { ok: true, value: quotient };
      }

      let result: number;
      if (node.op === '+') {
        result = lNum.value + rNum.value;
      } else if (node.op === '-') {
        result = lNum.value - rNum.value;
      } else {
        result = lNum.value * rNum.value;
      }

      if (!Number.isFinite(result)) {
        return { ok: false, error: `Arithmetic operator '${node.op}' produced non-finite number.` };
      }
      return { ok: true, value: result };
    }

    case 'arrow':
      return { ok: false, error: 'Arrow expression is only allowed as a higher-order function argument.' };

    case 'call':
      return evalCall(node.callee, node.args, env);
  }
}

function evalCall(callee: string, args: readonly ExprNode[], env: ExprEnv): ExprResult<unknown> {
  if (!ALLOWED_FUNCTIONS.has(callee)) {
    return {
      ok: false,
      error: `Function '${callee}' is not in the allowed whitelist.`,
    };
  }

  if (callee === 'min' || callee === 'max') {
    if (args.length === 0) {
      return { ok: false, error: `Function '${callee}' requires at least 1 argument.` };
    }
    const nums: number[] = [];
    for (const arg of args) {
      const res = evalNode(arg, env);
      if (!res.ok) return res;
      const num = expectFiniteNumber(res.value, `${callee}()`);
      if (!num.ok) return num;
      nums.push(num.value);
    }
    const out = callee === 'min' ? Math.min(...nums) : Math.max(...nums);
    return { ok: true, value: out };
  }

  if (callee === 'abs' || callee === 'floor' || callee === 'ceil' || callee === 'round') {
    if (args.length !== 1 || !args[0]) {
      return { ok: false, error: `Function '${callee}' requires exactly 1 argument.` };
    }
    const res = evalNode(args[0], env);
    if (!res.ok) return res;
    const num = expectFiniteNumber(res.value, `${callee}()`);
    if (!num.ok) return num;
    if (callee === 'abs') return { ok: true, value: Math.abs(num.value) };
    if (callee === 'floor') return { ok: true, value: Math.floor(num.value) };
    if (callee === 'ceil') return { ok: true, value: Math.ceil(num.value) };
    return { ok: true, value: Math.round(num.value) };
  }

  if (callee === 'clamp') {
    if (args.length !== 3 || !args[0] || !args[1] || !args[2]) {
      return { ok: false, error: "Function 'clamp' requires exactly 3 arguments (x, min, max)." };
    }
    const xRes = evalNode(args[0], env);
    if (!xRes.ok) return xRes;
    const loRes = evalNode(args[1], env);
    if (!loRes.ok) return loRes;
    const hiRes = evalNode(args[2], env);
    if (!hiRes.ok) return hiRes;
    const x = expectFiniteNumber(xRes.value, 'clamp()');
    if (!x.ok) return x;
    const lo = expectFiniteNumber(loRes.value, 'clamp()');
    if (!lo.ok) return lo;
    const hi = expectFiniteNumber(hiRes.value, 'clamp()');
    if (!hi.ok) return hi;
    return { ok: true, value: Math.min(hi.value, Math.max(lo.value, x.value)) };
  }

  if (callee === 'count') {
    if (args.length < 1 || args.length > 2 || !args[0]) {
      return { ok: false, error: "Function 'count' requires 1 or 2 arguments." };
    }
    const colRes = evalNode(args[0], env);
    if (!colRes.ok) return colRes;
    const col = colRes.value;

    if (args.length === 1) {
      if (col === null || col === undefined) return { ok: true, value: 0 };
      if (Array.isArray(col)) return { ok: true, value: col.length };
      if (col instanceof Set) return { ok: true, value: col.size };
      if (isPlainRecord(col)) return { ok: true, value: Object.keys(col).length };
      return { ok: false, error: "Function 'count' expects a collection as its first argument." };
    }

    const predNode = args[1];
    if (!predNode || predNode.kind !== 'arrow') {
      return {
        ok: false,
        error: "Function 'count' expects an arrow predicate (e.g. u => ...) as its second argument.",
      };
    }
    if (col === null || col === undefined) {
      return { ok: true, value: 0 };
    }
    if (!Array.isArray(col)) {
      return { ok: false, error: "Function 'count' with predicate expects an array collection." };
    }

    let matched = 0;
    for (const item of col) {
      const childEnv: Record<string, unknown> = Object.assign(Object.create(null), env);
      childEnv[predNode.param] = item;
      const predRes = evalNode(predNode.body, childEnv);
      if (!predRes.ok) return predRes;
      if (Boolean(predRes.value)) {
        matched += 1;
      }
    }
    return { ok: true, value: matched };
  }

  if (callee === 'count_unique') {
    if (args.length < 1 || args.length > 2 || !args[0]) {
      return { ok: false, error: "Function 'count_unique' requires 1 or 2 arguments." };
    }
    const colRes = evalNode(args[0], env);
    if (!colRes.ok) return colRes;
    const col = colRes.value;
    if (col === null || col === undefined) {
      return { ok: true, value: 0 };
    }
    const items = Array.isArray(col) ? col : col instanceof Set ? Array.from(col) : null;
    if (!items) {
      return { ok: false, error: "Function 'count_unique' expects an array or set collection." };
    }

    if (args.length === 1) {
      const uniq = new Set<unknown>();
      for (const item of items) {
        if (item !== null && item !== undefined) {
          uniq.add(item);
        }
      }
      return { ok: true, value: uniq.size };
    }

    const selectorNode = args[1];
    if (!selectorNode || selectorNode.kind !== 'arrow') {
      return {
        ok: false,
        error: "Function 'count_unique' expects an arrow selector (e.g. u => u.faction) as its second argument.",
      };
    }
    const uniq = new Set<unknown>();
    for (const item of items) {
      const childEnv: Record<string, unknown> = Object.assign(Object.create(null), env);
      childEnv[selectorNode.param] = item;
      const selRes = evalNode(selectorNode.body, childEnv);
      if (!selRes.ok) return selRes;
      if (selRes.value !== null && selRes.value !== undefined) {
        uniq.add(selRes.value);
      }
    }
    return { ok: true, value: uniq.size };
  }

  if (callee === 'manhattan_dist' || callee === 'chebyshev_dist') {
    if (args.length !== 2 || !args[0] || !args[1]) {
      return { ok: false, error: `Function '${callee}' requires exactly 2 arguments (posA, posB).` };
    }
    const aRes = evalNode(args[0], env);
    if (!aRes.ok) return aRes;
    const bRes = evalNode(args[1], env);
    if (!bRes.ok) return bRes;
    const ptsA = extractGridPoints(aRes.value);
    const ptsB = extractGridPoints(bRes.value);
    if (!ptsA || !ptsB) {
      return { ok: true, value: null };
    }
    const metric = callee === 'manhattan_dist' ? 'manhattan' : 'chebyshev';
    return { ok: true, value: computeMinGridDistance(ptsA, ptsB, metric) };
  }

  if (callee === 'is_within_3x3') {
    if (args.length !== 2 || !args[0] || !args[1]) {
      return { ok: false, error: "Function 'is_within_3x3' requires exactly 2 arguments (posA, posB)." };
    }
    const aRes = evalNode(args[0], env);
    if (!aRes.ok) return aRes;
    const bRes = evalNode(args[1], env);
    if (!bRes.ok) return bRes;
    const ptsA = extractGridPoints(aRes.value);
    const ptsB = extractGridPoints(bRes.value);
    if (!ptsA || !ptsB) {
      return { ok: true, value: false };
    }
    return { ok: true, value: computeMinGridDistance(ptsA, ptsB, 'chebyshev') <= 1 };
  }

  if (callee === 'buff_stacks') {
    if (args.length !== 2 || !args[0] || !args[1]) {
      return { ok: false, error: "Function 'buff_stacks' requires exactly 2 arguments (unit, modifierId)." };
    }
    const unitRes = evalNode(args[0], env);
    if (!unitRes.ok) return unitRes;
    const idRes = evalNode(args[1], env);
    if (!idRes.ok) return idRes;
    if (!isPlainRecord(unitRes.value) || typeof idRes.value !== 'string') {
      return { ok: true, value: 0 };
    }
    if (FORBIDDEN_KEYS.has(idRes.value)) {
      return { ok: false, error: `Access to forbidden buff key '${idRes.value}' is blocked.` };
    }
    const stacksMap = unitRes.value.buff_stacks;
    if (!isPlainRecord(stacksMap) || !Object.prototype.hasOwnProperty.call(stacksMap, idRes.value)) {
      return { ok: true, value: 0 };
    }
    const val = stacksMap[idRes.value];
    return { ok: true, value: typeof val === 'number' && Number.isFinite(val) ? val : 0 };
  }

  if (callee === 'is_within_manhattan') {
    if (args.length !== 3 || !args[0] || !args[1] || !args[2]) {
      return {
        ok: false,
        error: "Function 'is_within_manhattan' requires exactly 3 arguments (posA, posB, radius).",
      };
    }
    const aRes = evalNode(args[0], env);
    if (!aRes.ok) return aRes;
    const bRes = evalNode(args[1], env);
    if (!bRes.ok) return bRes;
    const rRes = evalNode(args[2], env);
    if (!rRes.ok) return rRes;
    const radius = expectFiniteNumber(rRes.value, 'is_within_manhattan()');
    if (!radius.ok) return radius;
    const ptsA = extractGridPoints(aRes.value);
    const ptsB = extractGridPoints(bRes.value);
    if (!ptsA || !ptsB) {
      return { ok: true, value: false };
    }
    return { ok: true, value: computeMinGridDistance(ptsA, ptsB, 'manhattan') <= radius.value };
  }

  if (callee === 'is_in_front_of') {
    if (args.length !== 2 || !args[0] || !args[1]) {
      return {
        ok: false,
        error: "Function 'is_in_front_of' requires exactly 2 arguments (targetPos, refPos).",
      };
    }
    const tRes = evalNode(args[0], env);
    if (!tRes.ok) return tRes;
    const rRes = evalNode(args[1], env);
    if (!rRes.ok) return rRes;
    const targetPts = extractGridPoints(tRes.value);
    const refPt = extractSinglePoint(rRes.value);
    if (!targetPts || !refPt) {
      return { ok: true, value: false };
    }
    const frontX = refPt.x + 1;
    const frontY = refPt.y;
    return { ok: true, value: targetPts.some((p) => p.x === frontX && p.y === frontY) };
  }

  return { ok: false, error: `Unhandled function '${callee}'.` };
}

export function evaluateExpr(source: string, env: ExprEnv = {}): ExprResult<unknown> {
  const astRes = parseExpr(source);
  if (!astRes.ok) {
    return astRes;
  }
  return evalNode(astRes.value, env);
}

export function evaluateCondition(source: string, env: ExprEnv = {}): ExprResult<boolean> {
  const res = evaluateExpr(source, env);
  if (!res.ok) {
    return res;
  }
  return { ok: true, value: Boolean(res.value) };
}

export function evaluateFormula(source: string, env: ExprEnv = {}): ExprResult<number> {
  const res = evaluateExpr(source, env);
  if (!res.ok) {
    return res;
  }
  return expectFiniteNumber(res.value, 'formula result');
}

// AST 走査により条件式内の `'some_mark' in target.marks` 参照タグを安全に抽出する
export function extractReferencedTargetMarks(source: string): string[] {
  const parsed = parseExpr(source);
  if (!parsed.ok) {
    return [];
  }
  const marks = new Set<string>();
  const walk = (node: ExprNode): void => {
    switch (node.kind) {
      case 'binary':
        if (
          node.op === 'in' &&
          node.left.kind === 'literal' &&
          typeof node.left.value === 'string' &&
          node.right.kind === 'member' &&
          node.right.property === 'marks' &&
          node.right.object.kind === 'ident' &&
          node.right.object.name === 'target'
        ) {
          marks.add(node.left.value);
        }
        walk(node.left);
        walk(node.right);
        break;
      case 'unary':
        walk(node.operand);
        break;
      case 'member':
        walk(node.object);
        break;
      case 'call':
        for (const arg of node.args) {
          walk(arg);
        }
        break;
      case 'arrow':
        walk(node.body);
        break;
      case 'literal':
      case 'ident':
        break;
    }
  };
  walk(parsed.value);
  return Array.from(marks);
}

// AST 走査により条件式内の `target.mark_stacks.<tag>` 参照タグを安全に抽出する
export function extractReferencedTargetMarkStacks(source: string): string[] {
  const parsed = parseExpr(source);
  if (!parsed.ok) {
    return [];
  }
  const marks = new Set<string>();
  const walk = (node: ExprNode): void => {
    switch (node.kind) {
      case 'member':
        if (
          node.object.kind === 'member' &&
          node.object.property === 'mark_stacks' &&
          node.object.object.kind === 'ident' &&
          node.object.object.name === 'target'
        ) {
          marks.add(node.property);
        }
        walk(node.object);
        break;
      case 'binary':
        walk(node.left);
        walk(node.right);
        break;
      case 'unary':
        walk(node.operand);
        break;
      case 'call':
        for (const arg of node.args) {
          walk(arg);
        }
        break;
      case 'arrow':
        walk(node.body);
        break;
      case 'literal':
      case 'ident':
        break;
    }
  };
  walk(parsed.value);
  return Array.from(marks);
}

// AST 走査により条件式が `caster.last_ult_id` を参照しているかを判定する
export function referencesCasterLastUlt(source: string): boolean {
  const parsed = parseExpr(source);
  if (!parsed.ok) {
    return false;
  }
  let found = false;
  const walk = (node: ExprNode): void => {
    if (found) return;
    switch (node.kind) {
      case 'member':
        if (
          node.property === 'last_ult_id' &&
          node.object.kind === 'ident' &&
          node.object.name === 'caster'
        ) {
          found = true;
          return;
        }
        walk(node.object);
        break;
      case 'binary':
        walk(node.left);
        walk(node.right);
        break;
      case 'unary':
        walk(node.operand);
        break;
      case 'call':
        for (const arg of node.args) {
          walk(arg);
        }
        break;
      case 'arrow':
        walk(node.body);
        break;
      case 'literal':
      case 'ident':
        break;
    }
  };
  walk(parsed.value);
  return found;
}

// AST 走査により条件式が `target.core_state` または `target.current_cores` を参照しているかを判定する
export function referencesTargetCoreState(source: string): boolean {
  const parsed = parseExpr(source);
  if (!parsed.ok) {
    return false;
  }
  let found = false;
  const walk = (node: ExprNode): void => {
    if (found) return;
    switch (node.kind) {
      case 'member':
        if (
          (node.property === 'core_state' || node.property === 'current_cores') &&
          node.object.kind === 'ident' &&
          node.object.name === 'target'
        ) {
          found = true;
          return;
        }
        walk(node.object);
        break;
      case 'binary':
        walk(node.left);
        walk(node.right);
        break;
      case 'unary':
        walk(node.operand);
        break;
      case 'call':
        for (const arg of node.args) {
          walk(arg);
        }
        break;
      case 'arrow':
        walk(node.body);
        break;
      case 'literal':
      case 'ident':
        break;
    }
  };
  walk(parsed.value);
  return found;
}

// AST 走査により条件式が直近移動味方（battle.last_moved_ally_id / caster_is_last_moved）を参照しているかを判定する
export function referencesLastMovedAlly(source: string): boolean {
  const parsed = parseExpr(source);
  if (!parsed.ok) {
    return false;
  }
  let found = false;
  const walk = (node: ExprNode): void => {
    if (found) return;
    switch (node.kind) {
      case 'ident':
        if (node.name === 'caster_is_last_moved') {
          found = true;
        }
        break;
      case 'member':
        if (
          node.property === 'last_moved_ally_id' &&
          node.object.kind === 'ident' &&
          node.object.name === 'battle'
        ) {
          found = true;
          return;
        }
        walk(node.object);
        break;
      case 'binary':
        walk(node.left);
        walk(node.right);
        break;
      case 'unary':
        walk(node.operand);
        break;
      case 'call':
        for (const arg of node.args) {
          walk(arg);
        }
        break;
      case 'arrow':
        walk(node.body);
        break;
      case 'literal':
        break;
    }
  };
  walk(parsed.value);
  return found;
}

// AST 走査により式が動的な戦闘状態・空間・回数コンテキストを参照するかを判定する
export function referencesDynamicBattleContext(source: string): boolean {
  const parsed = parseExpr(source);
  if (!parsed.ok) {
    return false;
  }
  const DYNAMIC_IDENTS = new Set<string>([
    'battle',
    'is_in_front_of_bearer',
    'caster_in_bearer_3x3',
    'enemy_in_bearer_3x3',
    'caster_is_last_moved',
  ]);
  const DYNAMIC_FUNCS = new Set<string>([
    'manhattan_dist',
    'chebyshev_dist',
    'is_within_3x3',
    'is_within_manhattan',
    'is_in_front_of',
  ]);
  const DYNAMIC_MEMBER_PROPS = new Set<string>([
    'pos',
    'footprint',
    'ult_cast_count',
    'last_moved_ally_id',
    'potestas_cast_count',
    'defeated_enemy_count',
    'alive_enemy_count',
  ]);

  let found = false;
  const walk = (node: ExprNode): void => {
    if (found) return;
    switch (node.kind) {
      case 'ident':
        if (DYNAMIC_IDENTS.has(node.name)) {
          found = true;
        }
        break;
      case 'member':
        if (DYNAMIC_MEMBER_PROPS.has(node.property)) {
          found = true;
          return;
        }
        walk(node.object);
        break;
      case 'call':
        if (DYNAMIC_FUNCS.has(node.callee)) {
          found = true;
          return;
        }
        for (const arg of node.args) {
          walk(arg);
        }
        break;
      case 'binary':
        walk(node.left);
        walk(node.right);
        break;
      case 'unary':
        walk(node.operand);
        break;
      case 'arrow':
        walk(node.body);
        break;
      case 'literal':
        break;
    }
  };
  walk(parsed.value);
  return found;
}
