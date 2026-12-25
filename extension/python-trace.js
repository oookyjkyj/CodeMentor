globalThis.CodeMentorTrace = (() => {
  const MAX_SOURCE = 16000;
  const MAX_LINES = 240;
  const MAX_ITEMS = 200;
  const MAX_STEPS = 10000;

  class TraceError extends Error {
    constructor(message, kind = "unsupported") {
      super(message);
      this.kind = kind;
    }
  }

  class FloatValue {
    constructor(number) { this.number = number; }
  }

  function tokenize(source, line) {
    const pattern = /[ \t]+|#[^\n]*|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|\/\/=|\/\/|\+=|-=|\*=|\/=|%=|==|!=|<=|>=|[-+*/%=(),:[\]<>]/y;
    const tokens = [];
    while (pattern.lastIndex < source.length) {
      const index = pattern.lastIndex;
      const match = pattern.exec(source);
      if (!match) throw new TraceError(line + "행의 구문을 추적할 수 있어야 값을 확정할 수 있어요.");
      if (match[0].startsWith("#")) break;
      if (!/^\s/.test(match[0])) tokens.push({value: match[0], index});
    }
    return tokens;
  }

  function logicalLines(source) {
    const physical = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
    if (physical.length > MAX_LINES) throw new TraceError("코드를 짧은 구간으로 나눠서 선택해 주세요.");
    const lines = [];
    let pending = null;
    const brackets = [];
    for (const [i, text] of physical.entries()) {
      const rawIndent = text.match(/^[ \t]*/)[0];
      const indent = [...rawIndent].reduce((count, ch) => ch === "\t" ? count + 8 - count % 8 : count + 1, 0);
      const rest = text.slice(rawIndent.length);
      const tokens = tokenize(rest, i + 1);
      if (!tokens.length) continue;
      if (!pending) pending = {indent, row: i + 1, column: rawIndent.length, text: rest.slice(0, tokens.at(-1).index + tokens.at(-1).value.length), tokens: []};
      for (const token of tokens) {
        const value = token.value;
        if (value === "(" || value === "[") brackets.push(value === "(" ? ")" : "]");
        if (value === ")" || value === "]") {
          if (brackets.pop() !== value) throw new TraceError((i + 1) + "행의 괄호를 확인해 주세요.", "incomplete");
        }
        pending.tokens.push(value);
      }
      if (!brackets.length) {
        lines.push(pending);
        pending = null;
      }
    }
    if (pending) throw new TraceError("닫히지 않은 괄호가 있어요.", "incomplete");
    if (!lines.length) throw new TraceError("추적할 Python 코드가 필요해요.", "incomplete");
    const base = lines[0].indent;
    return lines.map((line) => ({...line, indent: line.indent - base}));
  }

  const comparisons = new Set(["<", ">", "<=", ">=", "==", "!=", "in", "not in"]);
  const precedence = {"or": 1, "and": 2, "+": 4, "-": 4, "*": 5, "/": 5, "//": 5, "%": 5};
  const arithmetic = new Set(["+", "-", "*", "/", "//", "%"]);
  const identifier = /^[A-Za-z_]\w*$/;
  const reserved = new Set(["for", "while", "in", "not", "and", "or", "if", "elif", "else", "def", "class", "return", "try", "except", "finally", "with", "import", "from", "lambda", "assert", "yield", "global", "nonlocal", "del", "raise", "async", "await", "True", "False", "None"]);
  const calls = new Set(["range", "len", "abs", "sum"]);

  class ExpressionReader {
    constructor(line) {
      this.line = line;
      this.index = 0;
    }

    peek() { return this.line.tokens[this.index]; }
    take() { return this.line.tokens[this.index++]; }
    accept(token) {
      if (this.peek() !== token) return false;
      this.index++;
      return true;
    }
    require(token) {
      if (!this.accept(token)) this.fail("'" + token + "' 위치를 확인해 주세요.", "incomplete");
    }
    end() {
      if (this.peek() !== undefined) this.fail("이 문장은 규칙 기반 추적 범위 밖이에요.");
    }
    fail(message, kind = "unsupported") {
      throw new TraceError(this.line.row + "행 " + message, kind);
    }
    name() {
      const name = this.take();
      if (!identifier.test(name ?? "") || reserved.has(name)) this.fail("변수 이름을 확인해 주세요.");
      return name;
    }
    arguments(end) {
      const items = [];
      if (this.accept(end)) return items;
      do {
        if (this.accept(end)) return items;
        items.push(this.expression());
      } while (this.accept(","));
      this.require(end);
      return items;
    }
    expression(min = 1) {
      let left = this.prefix(min);
      while (true) {
        let op = this.peek();
        if (op === "not" && this.line.tokens[this.index + 1] === "in") op = "not in";
        if (comparisons.has(op) && min <= 3) {
          const chain = [];
          do {
            this.index += op === "not in" ? 2 : 1;
            chain.push({op, right: this.expression(4)});
            op = this.peek();
            if (op === "not" && this.line.tokens[this.index + 1] === "in") op = "not in";
          } while (comparisons.has(op));
          left = {type: "compare", left, chain};
          continue;
        }
        const level = Object.hasOwn(precedence, op) ? precedence[op] : undefined;
        if (level === undefined || level < min) break;
        this.take();
        left = {type: "binary", op, left, right: this.expression(level + 1)};
      }
      return left;
    }
    prefix(min) {
      if (this.accept("not")) {
        if (min > 3) this.fail("not 연산의 위치를 확인해 주세요.", "incomplete");
        return {type: "unary", op: "not", value: this.expression(3)};
      }
      if (this.peek() === "+" || this.peek() === "-") {
        const op = this.take();
        return {type: "unary", op, value: this.expression(6)};
      }

      const item = this.take();
      let node;
      if (item === "(") {
        node = this.expression();
        this.require(")");
      } else if (item === "[") {
        node = {type: "list", items: this.arguments("]")};
      } else if (item === "True" || item === "False" || item === "None") {
        node = {type: "literal", value: item === "None" ? null : item === "True"};
      } else if (item && /^(?:\d|\.\d)/.test(item)) {
        if (/^0\d+$/.test(item) && !/^0+$/.test(item)) this.fail("숫자의 앞자리 0을 확인해 주세요.", "incomplete");
        const number = Number(item);
        if (!Number.isFinite(number) || (/^\d+$/.test(item) && !Number.isSafeInteger(number))) {
          this.fail("안전하게 계산할 수 있는 수의 범위를 넘었어요.");
        }
        node = {type: "literal", value: /[.eE]/.test(item) ? new FloatValue(number) : number};
      } else if (item && /^['"]/.test(item)) {
        const escapes = {n: "\n", r: "\r", t: "\t", "'": "'", '"': '"', "\\": "\\"};
        const value = item.slice(1, -1).replace(/\\(.)/g, (_whole, ch) => {
          if (!Object.hasOwn(escapes, ch)) this.fail("이 문자열 이스케이프는 추적 범위 밖이에요.");
          return escapes[ch];
        });
        node = {type: "literal", value};
      } else if (item && identifier.test(item) && !reserved.has(item)) {
        if (this.accept("(")) {
          if (!calls.has(item)) this.fail(item + "()은 규칙 기반 추적 범위 밖이에요.");
          node = {type: "call", name: item, args: this.arguments(")")};
        } else {
          node = {type: "variable", name: item};
        }
      } else {
        this.fail("식과 입력값을 확인해 주세요.", item === undefined ? "incomplete" : "unsupported");
      }
      while (this.accept("[")) {
        const index = this.expression();
        this.require("]");
        node = {type: "index", target: node, index};
      }
      return node;
    }
  }

  function parse(lines) {
    let cursor = 0;
    let loopCount = 0;

    function body(parent, inLoop) {
      const next = lines[cursor];
      if (!next || next.indent <= parent.indent) {
        throw new TraceError(parent.row + "행 아래의 들여쓴 코드까지 선택해 주세요.", "incomplete");
      }
      return block(next.indent, inLoop);
    }

    function block(indent, inLoop) {
      const statements = [];
      while (cursor < lines.length && lines[cursor].indent >= indent) {
        const line = lines[cursor++];
        if (line.indent !== indent) throw new TraceError(line.row + "행의 들여쓰기를 확인해 주세요.", "incomplete");
        const rx = new ExpressionReader(line);
        const start = rx.peek();
        if (rx.accept("for")) {
          if (inLoop || ++loopCount !== 1) rx.fail("한 개의 반복문까지 추적해요.");
          const name = rx.name();
          rx.require("in");
          const iterable = rx.expression();
          rx.require(":");
          rx.end();
          statements.push({type: "for", name, iterable, line, body: body(line, true)});
        } else if (start === "if") {
          const branches = [];
          let branch = line;
          while (branch) {
            const reader = new ExpressionReader(branch);
            const kind = reader.take();
            const condition = kind === "else" ? null : reader.expression();
            reader.require(":");
            reader.end();
            branches.push({line: branch, condition, body: body(branch, inLoop)});
            const next = lines[cursor];
            branch = kind !== "else" && next?.indent === indent && ["elif", "else"].includes(next.tokens[0]) ? lines[cursor++] : null;
          }
          statements.push({type: "if", branches});
        } else if (start === "print" && line.tokens[1] === "(") {
          rx.take();
          rx.require("(");
          const args = rx.arguments(")");
          rx.end();
          statements.push({type: "print", args, line});
        } else if (["pass", "break", "continue"].includes(start)) {
          rx.take();
          rx.end();
          if (start !== "pass" && !inLoop) rx.fail("반복문 안에서 사용할 수 있어요.", "incomplete");
          statements.push({type: start, line});
        } else {
          const assign = line.tokens[1];
          if (!["=", "+=", "-=", "*=", "/=", "//=", "%="].includes(assign)) {
            rx.fail("이 문장은 변수 대입, 리스트 순회, 조건문과 print()의 규칙 기반 추적 범위 밖이에요.");
          }
          const name = rx.name();
          rx.take();
          const value = rx.expression();
          rx.end();
          statements.push({type: "assign", line, name, op: assign, value});
        }
      }
      return statements;
    }

    const statements = block(0, false);
    if (cursor !== lines.length) throw new TraceError("선택한 코드의 들여쓰기를 확인해 주세요.", "incomplete");
    return statements;
  }

  const isRange = (value) => value !== null && typeof value === "object" && value.kind === "range";
  const isFloat = (value) => value instanceof FloatValue;
  const plainValue = (value) => isFloat(value) ? value.number : Array.isArray(value) ? value.map(plainValue) : value;
  function truth(value) {
    if (isFloat(value)) return value.number !== 0;
    if (Array.isArray(value) || typeof value === "string") return value.length > 0;
    if (isRange(value)) return value.step > 0 ? value.start < value.end : value.start > value.end;
    return Boolean(value);
  }

  function numeric(value) {
    if (isFloat(value)) return value.number;
    if (typeof value === "boolean") return Number(value);
    if (typeof value !== "number") throw new TraceError("숫자 연산에 필요한 값의 자료형을 확인해 주세요.", "runtime");
    return value;
  }

  function integer(value) {
    const n = numeric(value);
    if (isFloat(value) || !Number.isSafeInteger(n)) throw new TraceError("인덱스와 range()에는 정수가 필요해요.", "runtime");
    return n;
  }

  function finite(value, floating = false) {
    if (!Number.isFinite(value) || (!floating && !Number.isSafeInteger(value))) {
      throw new TraceError("계산 결과가 안전하게 추적할 수 있는 수의 범위를 넘었어요.");
    }
    return floating ? new FloatValue(value) : (Object.is(value, -0) ? 0 : value);
  }

  function arith(op, left, right) {
    if (op === "+" && typeof left === "string" && typeof right === "string") {
      const joined = left + right;
      if (joined.length > MAX_SOURCE) throw new TraceError("문자열 길이가 추적 범위를 넘었어요.");
      return joined;
    }
    if (op === "+" && Array.isArray(left) && Array.isArray(right)) {
      if (left.length + right.length > MAX_ITEMS) throw new TraceError("리스트가 너무 길어요.");
      return left.concat(right);
    }
    const a = numeric(left);
    const b = numeric(right);
    const floating = isFloat(left) || isFloat(right);
    if (["/", "//", "%"].includes(op) && b === 0) throw new TraceError("0으로 나눌 수 없어요.", "runtime");
    switch (op) {
      case "+": return finite(a + b, floating);
      case "-": return finite(a - b, floating);
      case "*": return finite(a * b, floating);
      case "/": return finite(a / b, true);
      case "//":
      case "%": {
        if (!floating) {
          const x = BigInt(a);
          const y = BigInt(b);
          let r = x % y;
          if (r !== 0n && (r < 0n) !== (y < 0n)) r += y;
          return finite(Number(op === "%" ? r : (x - r) / y));
        }
        let r = a % b;
        let quotient = (a - r) / b;
        if (r !== 0 && (r < 0) !== (b < 0)) {
          r += b;
          quotient -= 1;
        }
        if (op === "%") return finite(r, true);
        return finite(Math.round(quotient), true);
      }
      default: throw new TraceError("지원하는 산술 연산 범위를 벗어났어요.");
    }
  }

  function equal(a, b) {
    if (isFloat(a) || isFloat(b)) {
      const left = plainValue(a);
      const right = plainValue(b);
      if (!["number", "boolean"].includes(typeof left) || !["number", "boolean"].includes(typeof right)) return false;
      return Number(left) === Number(right);
    }
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, i) => equal(value, b[i]));
    if (typeof a === "boolean" && typeof b === "number") return Number(a) === b;
    if (typeof b === "boolean" && typeof a === "number") return a === Number(b);
    return a === b;
  }

  function compare(op, left, right) {
    if (op === "==") return equal(left, right);
    if (op === "!=") return !equal(left, right);
    if (op === "in" || op === "not in") {
      let found;
      if (typeof right === "string" && typeof left === "string") found = right.includes(left);
      else if (Array.isArray(right)) found = right.some((entry) => equal(left, entry));
      else throw new TraceError("in 연산에 사용할 리스트 또는 문자열을 확인해 주세요.", "runtime");
      return op === "in" ? found : !found;
    }
    const a = typeof left === "string" && typeof right === "string" ? left : numeric(left);
    const b = typeof left === "string" && typeof right === "string" ? right : numeric(right);
    if (op === "<") return a < b;
    if (op === "<=") return a <= b;
    if (op === ">") return a > b;
    return a >= b;
  }

  function sequence(value) {
    if (Array.isArray(value)) return value;
    if (typeof value === "string") return Array.from(value);
    if (!isRange(value)) throw new TraceError("for 문에 사용할 리스트 또는 range()가 필요해요.", "runtime");
    const {start, end, step} = value;
    const items = [];
    for (let n = start; step > 0 ? n < end : n > end; n += step) {
      if (items.length === MAX_ITEMS) throw new TraceError("반복 범위는 " + MAX_ITEMS + "회까지 추적해요.");
      items.push(n);
    }
    return items;
  }

  function format(value, nested = false) {
    if (value === undefined) return "미정";
    if (value === null) return "None";
    if (value === true) return "True";
    if (value === false) return "False";
    if (isFloat(value)) {
      const n = value.number;
      if (Object.is(n, -0)) return "-0.0";
      const formatted = String(n);
      return Number.isInteger(n) && !formatted.includes("e") ? formatted + ".0" : formatted;
    }
    if (Array.isArray(value)) return "[" + value.map((item) => format(item, true)).join(", ") + "]";
    if (isRange(value)) return "range(" + [value.start, value.end, ...(value.step === 1 ? [] : [value.step])].join(", ") + ")";
    if (nested && typeof value === "string") return JSON.stringify(value);
    return String(value);
  }

  function checkBuiltinName(name, env) {
    if (env.has(name)) {
      throw new TraceError(name + "이 변수로 사용되고 있어서 내장 함수 " + name + "()를 호출할 수 없어요.", "runtime");
    }
  }

  function evaluate(node, env) {
    switch (node.type) {
      case "literal": return node.value;
      case "list": {
        if (node.items.length > MAX_ITEMS) throw new TraceError("리스트가 너무 길어요.");
        const items = node.items.map((item) => evaluate(item, env));
        if (items.some((item) => Array.isArray(item) || isRange(item))) throw new TraceError("중첩 리스트는 AI 설명 범위예요.");
        return items;
      }
      case "variable":
        if (!env.has(node.name)) throw new TraceError(node.name + "의 초기값이나 입력이 선택한 코드에 필요해요.", "incomplete");
        return env.get(node.name);
      case "unary": {
        const value = evaluate(node.value, env);
        if (node.op === "not") return !truth(value);
        return finite(node.op === "-" ? -numeric(value) : numeric(value), isFloat(value));
      }
      case "binary": {
        const a = evaluate(node.left, env);
        if (node.op === "and") return truth(a) ? evaluate(node.right, env) : a;
        if (node.op === "or") return truth(a) ? a : evaluate(node.right, env);
        if (!arithmetic.has(node.op)) throw new TraceError("산술 연산 범위를 벗어났어요.");
        return arith(node.op, a, evaluate(node.right, env));
      }
      case "compare": {
        let left = evaluate(node.left, env);
        for (const {op, right} of node.chain) {
          const next = evaluate(right, env);
          if (!compare(op, left, next)) return false;
          left = next;
        }
        return true;
      }
      case "index": {
        const target = evaluate(node.target, env);
        const list = sequence(target);
        const index = integer(evaluate(node.index, env));
        const adjusted = index < 0 ? list.length + index : index;
        if (adjusted < 0 || adjusted >= list.length) throw new TraceError("인덱스가 범위를 벗어났어요.", "runtime");
        return list[adjusted];
      }
      case "call": {
        const args = node.args.map((arg) => evaluate(arg, env));
        checkBuiltinName(node.name, env);
        if (node.name === "range") {
          if (args.length < 1 || args.length > 3) throw new TraceError("range()의 인자 수는 1~3개예요.", "runtime");
          const n = args.map(integer);
          const [start, end, step] = n.length === 1 ? [0, n[0], 1] : [n[0], n[1], n[2] ?? 1];
          if (step === 0) throw new TraceError("range()의 간격은 0일 수 없어요.", "runtime");
          return {kind: "range", start, end, step};
        }
        if (args.length !== 1) throw new TraceError(node.name + "()의 인자를 확인해 주세요.", "runtime");
        if (node.name === "abs") return finite(Math.abs(numeric(args[0])), isFloat(args[0]));
        if (node.name === "len") return sequence(args[0]).length;
        return sequence(args[0]).reduce((total, item) => {
          numeric(item);
          return arith("+", total, item);
        }, 0);
      }
      default: throw new TraceError("이 식은 추적 범위 밖이에요.");
    }
  }

  function execute(statements) {
    const env = new Map();
    const rows = [];
    const outputs = [];
    const assigned = new Set();
    let steps = 0;
    const snapshot = () => Object.fromEntries([...env].map(([name, value]) => [name, plainValue(value)]));

    function run(block, row) {
      for (const statement of block) {
        if (++steps > MAX_STEPS) throw new TraceError("코드를 짧게 나눠서 선택해 주세요.");
        const {type, name, line} = statement;
        if (type === "assign") {
          const previous = env.get(name);
          if (statement.op !== "=" && !env.has(name)) throw new TraceError(name + "의 초기값을 함께 선택해 주세요.", "incomplete");
          const right = evaluate(statement.value, env);
          const value = statement.op === "=" ? right : arith(statement.op.slice(0, -1), previous, right);
          env.set(name, value);
          assigned.add(name);
          row?.updates.push({name, before: plainValue(previous), after: plainValue(value), source: line.text, line: line.row});
        } else if (type === "if") {
          for (const branch of statement.branches) {
            const passed = branch.condition ? truth(evaluate(branch.condition, env)) : true;
            if (branch.condition) row?.conditions.push({source: branch.line.text, line: branch.line.row, result: passed});
            if (passed) {
              const action = run(branch.body, row);
              if (action) return action;
              break;
            }
          }
        } else if (type === "for") {
          const items = sequence(evaluate(statement.iterable, env));
          if (items.length > MAX_ITEMS) throw new TraceError("반복 범위는 " + MAX_ITEMS + "회까지 추적해요.");
          for (const [index, value] of items.entries()) {
            env.set(name, value);
            const item = {number: index + 1, itemName: name, item: plainValue(value), before: snapshot(), conditions: [], updates: []};
            const action = run(statement.body, item);
            item.after = snapshot();
            rows.push(item);
            if (action === "break") break;
          }
        } else if (type === "print") {
          const values = statement.args.map((arg) => evaluate(arg, env));
          checkBuiltinName("print", env);
          const point = row ? {
            ...row, conditions: row.conditions.slice(), updates: row.updates.slice(), after: snapshot(),
          } : null;
          outputs.push({line: line.row, point, values: values.map(plainValue), variables: snapshot(),
            names: statement.args.map((arg) => arg.type === "variable" ? arg.name : null),
            text: values.map((value) => format(value)).join(" ")});
        } else if (type === "break" || type === "continue") {
          return type;
        }
      }
      return null;
    }

    run(statements);
    return {rows, outputs, variables: snapshot(), assigned: [...assigned]};
  }

  function trace(code) {
    try {
      const text = String(code ?? "").replace(/^\s*\x60{3}(?:python|py)?[ \t]*\r?\n/i, "").replace(/\r?\n[ \t]*\x60{3}\s*$/, "");
      if (text.length > MAX_SOURCE) throw new TraceError("코드를 짧은 구간으로 나눠서 선택해 주세요.");
      return {ok: true, ...execute(parse(logicalLines(text)))};
    } catch (error) {
      if (error instanceof TraceError) return {ok: false, kind: error.kind, message: error.message};
      if (error instanceof RangeError) return {ok: false, kind: "unsupported", message: "식이나 들여쓰기의 깊이가 추적 범위를 넘었어요."};
      throw error;
    }
  }

  const rounds = ["", "첫 번째", "두 번째", "세 번째", "네 번째", "다섯 번째"];
  const roundName = (n) => rounds[n] || n + "번째";
  const ordinal = (row) => roundName(row.number);
  const outputValue = (output) => output.values.length === 1 ? output.values[0] : output.text;

  function outputQuestion(result) {
    const output = result.outputs.at(-1);
    if (!output || !output.values.length) return null;
    return {type: "output", expected: outputValue(output), output, result,
      prompt: (result.outputs.length > 1 ? "마지막으로 출력되는 값은 무엇인가요?" : "이 코드의 최종 출력은 무엇인가요?")};
  }

  function questions(result) {
    if (!result.ok) return [];
    const changed = new Set(result.rows.flatMap((row) => row.updates.map((update) => update.name)));
    const outputName = result.outputs.at(-1)?.names.find((name) => changed.has(name));
    const name = outputName ?? [...changed].at(-1);
    const eligible = name ? result.rows.filter((row) => Object.hasOwn(row.before, name) && Object.hasOwn(row.after, name)) : [];
    const main = eligible.find((row) => row.number === 2) ?? eligible[0];
    const list = [];
    if (main) list.push({type: "value", expected: main.after[name], name, row: main,
      prompt: ordinal(main) + " 반복 직후의 " + name + " 값은 얼마인가요?"});
    const output = outputQuestion(result);
    if (output) list.push(output);
    const boundary = result.rows.find((row) => row.conditions.length && row.number === main?.number)
      ?? result.rows.find((row) => row.conditions.length);
    if (boundary) {
      list.push({type: "condition", expected: boundary.conditions[0].result, row: boundary, condition: boundary.conditions[0],
        prompt: ordinal(boundary) + " 반복에서 " + boundary.conditions[0].line + "행 조건은 참인가요, 거짓인가요?"});
    }
    if (eligible.length > 1) {
      const last = eligible.at(-1);
      if (last !== main) list.push({type: "value", expected: last.after[name], name, row: last,
        prompt: ordinal(last) + " 반복 직후의 " + name + " 값은 얼마인가요?"});
    }
    if (!list.length && result.assigned.length) {
      const last = result.assigned.at(-1);
      list.push({type: "variable", name: last, expected: result.variables[last], prompt: "코드를 실행한 뒤 " + last + " 값은 무엇인가요?"});
    }
    return list;
  }

  function askForSolution(text) {
    const t = text.normalize("NFKC").trim();
    return /모르겠|모르겠어|(?:답|정답|정확한\s*값|풀이|해설|해답)(?:을|를|이)?\s*(?:알려|말해|보여|설명)|어떻게\s*푸는지\s*알려/.test(t);
  }

  function cleanAnswer(text) {
    return text.normalize("NFKC").trim().replace(/\u2212/g, "-")
      .replace(/^\s*(?:정답은|답은|답이|최종\s*출력(?:은|이|값은)?|결과(?:는|가|값은)?|(?:중간\s*|변수\s*)?값(?:은|이)|따라서|그래서)\s*[:=：]?\s*/, "")
      .replace(/^[A-Za-z_]\w*\s*(?:=|:|은|는|이|가|의\s*값(?:은|이))\s*/, "")
      .replace(/^(\x60+)(.*?)\1(?=\s*(?:이|예|일|인|[,.!?]|$))/, "$2")
      .trim();
  }

  function candidateNumber(text) {
    const cleaned = cleanAnswer(text);
    const number = "[+-]?(?:(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?|\\.\\d+)(?:[eE][+-]?\\d+)?";
    const suffix = "(?:원|개|명|회)?\\s*(?:입니다|이에요|예요|이요|이다|인데요|이죠|이네요|이었습니다|이었어요|일\\s*것\\s*같(?:아요|습니다)|인\\s*것\\s*같(?:아요|습니다)|인듯(?:해요|합니다)?|이라고\\s*생각(?:해요|합니다)|라고\\s*생각(?:해요|합니다))?";
    const pattern = new RegExp('^["\\x27\\x60]?(' + number + ')["\\x27\\x60]?\\s*' + suffix + '\\s*[.!。!?]*$');
    const exact = cleaned.match(pattern);
    if (exact) return Number(exact[1].replaceAll(",", ""));
    const equation = cleaned.match(new RegExp("^(?:" + number + "\\s*[+*/%-]\\s*)+" + number + "\\s*=\\s*(" + number + ")\\s*" + suffix + "\\s*[.!。!?]*$"));
    if (equation) return Number(equation[1].replaceAll(",", ""));
    const sentence = cleaned.match(new RegExp("^(" + number + ")\\s*" + suffix + "[.!。]\\s+(?:왜냐하면|이유는|조건이|직전|앞에서|여기서|첫|두|세|반복|코드|그 다음|이는|이 값)"));
    if (sentence) return Number(sentence[1].replaceAll(",", ""));
    const conclusion = [...text.normalize("NFKC").matchAll(new RegExp("(?:따라서|그래서|결과(?:값)?는|정답은|답은|값은)\\s*[:=]?\\s*(" + number + ")\\s*" + suffix + "\\s*[.!。!?]*$", "g"))];
    if (conclusion.length === 1) return Number(conclusion[0][1].replaceAll(",", ""));
    return undefined;
  }

  function candidateBoolean(text) {
    const normal = cleanAnswer(text).toLowerCase().replace(/[.!?。\x60"']/g, "").trim();
    if (/(?:true|참).*(?:false|거짓)|(?:false|거짓).*(?:true|참)/.test(normal)) return undefined;
    if (/^(?:false|거짓|아니요|아니오|아님|아니에요|아닙니다)\s*(?:입니다|이에요|이요|이다)?(?:$|\s)/.test(normal)
      || /^(?:조건(?:을|이)?\s*)?(?:만족하지\s*않|충족하지\s*않|성립하지\s*않)/.test(normal)) return false;
    if (/^(?:true|참|네|예|맞아요|맞습니다)\s*(?:입니다|이에요|이요|이다)?(?:$|\s)/.test(normal)
      || /^(?:조건(?:을|이)?\s*)?(?:만족합니다|만족해요|만족한다|충족합니다|성립합니다)(?:$|\s)/.test(normal)) return true;
    return undefined;
  }

  function grade(expected, answer) {
    const t = answer.trim();
    if (!t || askForSolution(t)) return "unknown";
    if (/\s(?:또는|혹은|아니면)\s|[가-힣](?:거나|인지)\s*[+-]?\d/.test(t)) return "unknown";
    let candidate;
    if (typeof expected === "number") {
      candidate = candidateNumber(t);
      if (candidate === undefined || !Number.isFinite(candidate)) return "unknown";
      const same = Number.isSafeInteger(expected)
        ? candidate === expected
        : Math.abs(expected - candidate) <= Number.EPSILON * 8 * Math.max(Math.abs(expected), Math.abs(candidate), Number.MIN_VALUE);
      return same ? "correct" : "wrong";
    }
    if (typeof expected === "boolean") {
      candidate = candidateBoolean(t);
      return candidate === undefined ? "unknown" : candidate === expected ? "correct" : "wrong";
    }
    const cleaned = cleanAnswer(t)
      .replace(/(?:입니다|이에요|예요|이요|이다|네요)[.!?。]*$/, "").trim();
    if (Array.isArray(expected)) {
      try {
        const parsed = JSON.parse(cleaned);
        return Array.isArray(parsed) ? (equal(parsed, expected) ? "correct" : "wrong") : "unknown";
      } catch {
        return "unknown";
      }
    }
    candidate = cleaned.replace(/^(['"])(.*)\1$/, "$2").trim();
    return candidate ? (candidate === format(expected) ? "correct" : "wrong") : "unknown";
  }

  function suggestVariation(code, original, question) {
    const source = code.replace(/\r\n?/g, "\n").split("\n");
    const seen = new Set();
    const events = [...(question.row?.conditions ?? []), ...original.rows.flatMap((row) => row.conditions)];
    for (const event of events) {
      if (seen.has(event.line)) continue;
      seen.add(event.line);
      const line = source[event.line - 1];
      if (!line) continue;
      const match = line.match(/^(\s*(?:if|elif)\s+[A-Za-z_]\w*\s*)(>=|<=|>|<|==|!=)(\s*)([+-]?\d+)(\s*:\s*(?:#.*)?)$/);
      if (!match) continue;
      const [_, left, op, space, value, right] = match;
      const stricter = {">=": ">", "<=": "<", ">": ">=", "<": "<=", "==": "!=", "!=": "=="}[op];
      const field = left.match(/[A-Za-z_]\w*\s*$/)?.[0].trim();
      const observed = question.row?.before[field];
      const numbers = new Set([Number(value) + 1, Number(value) - 1]);
      if (Number.isSafeInteger(observed)) {
        numbers.add(observed);
        numbers.add(observed + 1);
        numbers.add(observed - 1);
      }
      const candidates = [
        left + stricter + space + value + right,
        ...[...numbers].filter(Number.isSafeInteger).map((n) => left + op + space + n + right),
      ];
      for (const replacement of candidates) {
        const updated = source.slice();
        updated[event.line - 1] = replacement;
        const example = updated.join("\n");
        const next = trace(example);
        if (!next.ok) continue;
        const originalOutput = outputQuestion(original);
        const nextOutput = outputQuestion(next);
        const nextQuestion = questions(next).find((item) => item.type === question.type && item.row?.number === question.row?.number);
        const outputDiffers = originalOutput && nextOutput && !equal(originalOutput.expected, nextOutput.expected);
        const answerDiffers = nextQuestion && !equal(question.expected, nextQuestion.expected);
        if (outputDiffers || answerDiffers) {
          return {code: example, from: line.trim(), to: replacement.trim()};
        }
      }
    }
    return null;
  }

  return {trace, questions, outputQuestion, grade, askForSolution, format, ordinal, suggestVariation};
})();
