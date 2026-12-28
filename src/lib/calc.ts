/**
 * Безопасный вычислитель арифметики для поля суммы: + - * / и скобки.
 * Без eval — токенизация + сортировочная станция (shunting-yard) → RPN.
 * Возвращает null, если выражение некорректно.
 */

type Token = { type: 'num'; value: number } | { type: 'op'; value: string } | { type: 'paren'; value: '(' | ')' };

const PRECEDENCE: Record<string, number> = { '+': 1, '-': 1, '*': 2, '/': 2 };

// Spaces inside a number must separate full groups of thousands. Pasting
// two separate numbers must not quietly concatenate them into a larger one.
const NUMBER = /^(?:(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:\.\d*)?|\.\d+)$/;

function tokenize(input: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  const s = input.replace(/,/g, '.');
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const start = i;
      while (i < s.length && /[0-9. \u00a0\u202f]/.test(s[i])) i++;
      const num = s.slice(start, i).trimEnd();
      if (!NUMBER.test(num)) return null;
      const value = Number(num.replace(/\s/g, ''));
      if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER) return null;
      tokens.push({ type: 'num', value });
      continue;
    }
    if ('+-*/'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }
    return null; // недопустимый символ
  }
  return tokens;
}

function toRpn(tokens: Token[]): Token[] | null {
  const output: Token[] = [];
  const ops: Token[] = [];
  // Enforce the infix grammar before moving operators out of parentheses.
  // Otherwise e.g. "1(2+)" would become the valid postfix sequence "1 2 +".
  let needOperand = true;
  for (const tok of tokens) {
    if (tok.type === 'num') {
      if (!needOperand) return null;
      needOperand = false;
      output.push(tok);
    } else if (tok.type === 'op') {
      if (needOperand) return null;
      needOperand = true;
      while (
        ops.length &&
        ops[ops.length - 1].type === 'op' &&
        PRECEDENCE[(ops[ops.length - 1] as { value: string }).value] >= PRECEDENCE[tok.value]
      ) {
        output.push(ops.pop()!);
      }
      ops.push(tok);
    } else if (tok.value === '(') {
      if (!needOperand) return null;
      ops.push(tok);
    } else {
      // ')'
      if (needOperand) return null;
      while (ops.length && !(ops[ops.length - 1].type === 'paren')) {
        output.push(ops.pop()!);
      }
      if (!ops.length) return null; // несбалансированные скобки
      ops.pop(); // убрать '('
    }
  }
  if (needOperand) return null;
  while (ops.length) {
    const op = ops.pop()!;
    if (op.type === 'paren') return null;
    output.push(op);
  }
  return output;
}

function evalRpn(rpn: Token[]): number | null {
  const stack: number[] = [];
  for (const tok of rpn) {
    if (tok.type === 'num') {
      stack.push(tok.value);
      continue;
    }
    if (tok.type !== 'op') return null;
    const b = stack.pop();
    const a = stack.pop();
    if (a === undefined || b === undefined) return null;
    switch (tok.value) {
      case '+': stack.push(a + b); break;
      case '-': stack.push(a - b); break;
      case '*': stack.push(a * b); break;
      case '/':
        if (b === 0) return null;
        stack.push(a / b);
        break;
      default: return null;
    }
  }
  if (stack.length !== 1) return null;
  return stack[0];
}

/** Вычисляет выражение. Возвращает число или null при ошибке/пустом вводе. */
export function evalExpression(input: string): number | null {
  if (!input.trim()) return null;
  const tokens = tokenize(input);
  if (!tokens || tokens.length === 0) return null;
  const rpn = toRpn(tokens);
  if (!rpn) return null;
  const result = evalRpn(rpn);
  if (result == null || !Number.isFinite(result)) return null;
  const cents = Math.round(result * 100);
  if (!Number.isSafeInteger(cents)) return null;
  const amount = cents / 100;
  return Math.round(amount * 100) === cents ? amount : null;
}

/** Only a blank field means "no amount". A typo must not erase a saved goal. */
export function optionalAmount(raw: string, parse = evalExpression) {
  if (!raw.trim()) return { value: null, invalid: false };
  const value = parse(raw);
  return value != null && value > 0
    ? { value, invalid: false }
    : { value: null, invalid: true };
}

/** Есть ли в строке оператор (чтобы показать превью результата). */
export function looksLikeExpression(input: string): boolean {
  return /[+\-*/]/.test(input.replace(/^\s*-/, ''));
}
