/**
 * Hand-written tokenizer + Pratt parser → AST. Zero dependencies.
 *
 * Grammar (precedence low→high):
 *   or
 *   and
 *   not (prefix)
 *   comparison: = != < <= > >=
 *   additive:   + -
 *   multiplicative: * / %
 *   unary minus
 *   primary: literal | column | [bracketed column] | call(...) | ( expr )
 *
 * Readability rules (SPEC §3): boolean words `and/or/not`; equality is `=`.
 */

import type { BinaryOp, Expr, UnaryOp } from "./ast.js";

export class ParseError extends Error {
  readonly pos: number;
  constructor(message: string, pos: number) {
    super(message);
    this.name = "ParseError";
    this.pos = pos;
  }
}

type Tok =
  | { t: "num"; v: number; pos: number }
  | { t: "str"; v: string; pos: number }
  | { t: "ident"; v: string; pos: number } // bareword: column or keyword or fn name
  | { t: "col"; v: string; pos: number } // [bracketed column]
  | { t: "op"; v: string; pos: number }
  | { t: "lparen"; pos: number }
  | { t: "rparen"; pos: number }
  | { t: "comma"; pos: number }
  | { t: "eof"; pos: number };

const TWO_CHAR_OPS = new Set(["!=", "<=", ">="]);
const ONE_CHAR_OPS = new Set(["+", "-", "*", "/", "%", "=", "<", ">"]);

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i] as string;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    const start = i;
    // bracketed column name: [order total]
    if (c === "[") {
      i++;
      let name = "";
      while (i < n && src[i] !== "]") {
        name += src[i];
        i++;
      }
      if (i >= n) throw new ParseError("unterminated [column] reference", start);
      i++; // consume ]
      toks.push({ t: "col", v: name, pos: start });
      continue;
    }
    // string literal: 'single' or "double"
    if (c === "'" || c === '"') {
      const quote = c;
      i++;
      let v = "";
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\" && i + 1 < n) {
          // minimal escape support
          const next = src[i + 1] as string;
          v += next === "n" ? "\n" : next === "t" ? "\t" : next;
          i += 2;
          continue;
        }
        v += src[i];
        i++;
      }
      if (i >= n) throw new ParseError("unterminated string literal", start);
      i++; // consume closing quote
      toks.push({ t: "str", v, pos: start });
      continue;
    }
    // number literal
    if (c >= "0" && c <= "9") {
      let num = "";
      while (i < n && ((src[i]! >= "0" && src[i]! <= "9") || src[i] === ".")) {
        num += src[i];
        i++;
      }
      const value = Number(num);
      if (Number.isNaN(value)) throw new ParseError(`bad number "${num}"`, start);
      toks.push({ t: "num", v: value, pos: start });
      continue;
    }
    // identifier (column / keyword / function name)
    if (/[A-Za-z_]/.test(c)) {
      let id = "";
      while (i < n && /[A-Za-z0-9_]/.test(src[i] as string)) {
        id += src[i];
        i++;
      }
      toks.push({ t: "ident", v: id, pos: start });
      continue;
    }
    // operators
    if (c === "(") {
      toks.push({ t: "lparen", pos: start });
      i++;
      continue;
    }
    if (c === ")") {
      toks.push({ t: "rparen", pos: start });
      i++;
      continue;
    }
    if (c === ",") {
      toks.push({ t: "comma", pos: start });
      i++;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      toks.push({ t: "op", v: two, pos: start });
      i += 2;
      continue;
    }
    if (ONE_CHAR_OPS.has(c)) {
      // reject "==" early with a helpful message (SPEC: use "=", not "==")
      if (c === "=" && src[i + 1] === "=") {
        throw new ParseError('use "=" for equality, not "=="', start);
      }
      toks.push({ t: "op", v: c, pos: start });
      i++;
      continue;
    }
    throw new ParseError(`unexpected character "${c}"`, start);
  }
  toks.push({ t: "eof", pos: n });
  return toks;
}

const KEYWORDS = new Set(["and", "or", "not", "true", "false"]);

class Parser {
  private toks: Tok[];
  private p = 0;
  constructor(toks: Tok[]) {
    this.toks = toks;
  }

  private peek(): Tok {
    return this.toks[this.p] as Tok;
  }
  private next(): Tok {
    return this.toks[this.p++] as Tok;
  }
  private expect(t: Tok["t"]): Tok {
    const tok = this.peek();
    if (tok.t !== t) throw new ParseError(`expected ${t} but found ${tok.t}`, tok.pos);
    return this.next();
  }

  parse(): Expr {
    const e = this.parseOr();
    const tok = this.peek();
    if (tok.t !== "eof") throw new ParseError(`unexpected trailing input (${tok.t})`, tok.pos);
    return e;
  }

  private isKeyword(word: string): boolean {
    const tok = this.peek();
    return tok.t === "ident" && tok.v.toLowerCase() === word;
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.isKeyword("or")) {
      this.next();
      const right = this.parseAnd();
      left = { kind: "binary", op: "or", left, right };
    }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseNot();
    while (this.isKeyword("and")) {
      this.next();
      const right = this.parseNot();
      left = { kind: "binary", op: "and", left, right };
    }
    return left;
  }

  private parseNot(): Expr {
    if (this.isKeyword("not")) {
      this.next();
      const operand = this.parseNot();
      return { kind: "unary", op: "not", operand };
    }
    return this.parseComparison();
  }

  private parseComparison(): Expr {
    let left = this.parseAdditive();
    const tok = this.peek();
    if (tok.t === "op" && ["=", "!=", "<", "<=", ">", ">="].includes(tok.v)) {
      this.next();
      const right = this.parseAdditive();
      left = { kind: "binary", op: tok.v as BinaryOp, left, right };
    }
    return left;
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiplicative();
    for (;;) {
      const tok = this.peek();
      if (tok.t === "op" && (tok.v === "+" || tok.v === "-")) {
        this.next();
        const right = this.parseMultiplicative();
        left = { kind: "binary", op: tok.v as BinaryOp, left, right };
      } else break;
    }
    return left;
  }

  private parseMultiplicative(): Expr {
    let left = this.parseUnary();
    for (;;) {
      const tok = this.peek();
      if (tok.t === "op" && (tok.v === "*" || tok.v === "/" || tok.v === "%")) {
        this.next();
        const right = this.parseUnary();
        left = { kind: "binary", op: tok.v as BinaryOp, left, right };
      } else break;
    }
    return left;
  }

  private parseUnary(): Expr {
    const tok = this.peek();
    if (tok.t === "op" && tok.v === "-") {
      this.next();
      const operand = this.parseUnary();
      return { kind: "unary", op: "-" as UnaryOp, operand };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Expr {
    const tok = this.peek();
    switch (tok.t) {
      case "num":
        this.next();
        return { kind: "lit", value: tok.v };
      case "str":
        this.next();
        return { kind: "lit", value: tok.v };
      case "col":
        this.next();
        return { kind: "col", name: tok.v };
      case "lparen": {
        this.next();
        const e = this.parseOr();
        this.expect("rparen");
        return e;
      }
      case "ident": {
        const word = tok.v;
        const lower = word.toLowerCase();
        if (lower === "true" || lower === "false") {
          this.next();
          return { kind: "lit", value: lower === "true" };
        }
        if (KEYWORDS.has(lower)) {
          throw new ParseError(`unexpected keyword "${word}"`, tok.pos);
        }
        this.next();
        // function call if followed by "("
        if (this.peek().t === "lparen") {
          this.next();
          const args: Expr[] = [];
          if (this.peek().t !== "rparen") {
            args.push(this.parseOr());
            while (this.peek().t === "comma") {
              this.next();
              args.push(this.parseOr());
            }
          }
          this.expect("rparen");
          return { kind: "call", name: word, args };
        }
        // otherwise a bareword column reference
        return { kind: "col", name: word };
      }
      default:
        throw new ParseError(`unexpected ${tok.t}`, tok.pos);
    }
  }
}

export function parse(src: string): Expr {
  return new Parser(tokenize(src)).parse();
}
