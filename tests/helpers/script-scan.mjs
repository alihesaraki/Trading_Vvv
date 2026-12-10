/*
 * Lightweight static scanner for classic-script fragments (no parser dependency).
 *
 * It answers two questions about one file, and nothing else:
 *   1. Which names does it declare at its top level? (let / const / class / var / function)
 *   2. Which top-level names does code that runs WHILE THE FILE LOADS read? Function bodies, arrow-function
 *      bodies and class bodies run later, so they are ignored; object/array literals and call arguments run now.
 *
 * Together these let a test prove the order contract of scripts/manifest.mjs: a `let`/`const`/`class` read at
 * load time before its declaration throws "Cannot access X before initialization" in the browser.
 *
 * Deliberately conservative: when unsure whether code runs at load time it is treated as deferred, so a
 * reported hazard is a real one and silence is not a proof. The browser smoke test (tests/e2e) covers the rest.
 */

const IDENTIFIER_PART = /[\w$]/;
const REGEX_PRECEDERS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do']);
const BODY_KEYWORDS = new Set(['else', 'try', 'finally', 'do']);
const NOT_REFERENCES = new Set([
  'let', 'const', 'var', 'function', 'class', 'async', 'await', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case',
  'break', 'continue', 'new', 'typeof', 'instanceof', 'in', 'of', 'delete', 'void', 'throw', 'try', 'catch', 'finally', 'this',
  'null', 'undefined', 'true', 'false', 'NaN', 'Infinity', 'default', 'extends', 'super', 'yield', 'static', 'get', 'set',
]);

/** Replaces comments with spaces and string/template/regex contents with `""` placeholders, keeping offsets and line breaks. */
function blankNoise(source) {
  const out = source.split('');
  const blank = (from, to) => { for (let i = from; i < to; i++) if (out[i] !== '\n') out[i] = ' '; };
  let lastSignificant = '';
  let i = 0;

  const skipQuoted = (quote) => {
    const start = i;
    i++;
    while (i < source.length && source[i] !== quote) i += source[i] === '\\' ? 2 : 1;
    i++;
    blank(start + 1, i - 1);
  };
  const skipTemplate = () => {
    const start = i;
    i++;
    while (i < source.length && source[i] !== '`') {
      if (source[i] === '\\') { i += 2; continue; }
      if (source[i] === '$' && source[i + 1] === '{') {
        blank(start + 1, i + 2); /* the text before the placeholder and the "${" delimiter itself */
        let depth = 1;
        i += 2;
        while (i < source.length && depth > 0) {
          if (source[i] === '{') depth++;
          else if (source[i] === '}') { depth--; if (depth === 0) out[i] = ' '; }
          else if (source[i] === '`') { skipTemplate(); continue; }
          else if (source[i] === '"' || source[i] === "'") { skipQuoted(source[i]); continue; }
          i++;
        }
        /* the expression text stays visible: it runs when the template is evaluated */
        return skipTemplateRest(i);
      }
      i++;
    }
    i++;
    blank(start + 1, i - 1);
  };
  const skipTemplateRest = (resumeAt) => {
    /* after a ${...} the template continues; keep scanning for more ${ } until the closing backtick */
    const start = resumeAt;
    i = resumeAt;
    while (i < source.length && source[i] !== '`') {
      if (source[i] === '\\') { i += 2; continue; }
      if (source[i] === '$' && source[i + 1] === '{') {
        blank(start, i + 2);
        let depth = 1;
        i += 2;
        while (i < source.length && depth > 0) {
          if (source[i] === '{') depth++;
          else if (source[i] === '}') { depth--; if (depth === 0) out[i] = ' '; }
          else if (source[i] === '`') { skipTemplate(); continue; }
          else if (source[i] === '"' || source[i] === "'") { skipQuoted(source[i]); continue; }
          i++;
        }
        return skipTemplateRest(i);
      }
      i++;
    }
    blank(start, i);
    i++;
  };

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (char === '/' && next === '/') { const start = i; while (i < source.length && source[i] !== '\n') i++; blank(start, i); continue; }
    if (char === '/' && next === '*') { const start = i; i = source.indexOf('*/', i + 2); i = i < 0 ? source.length : i + 2; blank(start, i); continue; }
    if (char === '"' || char === "'") { skipQuoted(char); lastSignificant = '"'; continue; }
    if (char === '`') { skipTemplate(); lastSignificant = '"'; continue; }
    if (char === '/') {
      const previousWord = /([A-Za-z_$][\w$]*)\s*$/.exec(source.slice(Math.max(0, i - 12), i))?.[1];
      const startsRegex = lastSignificant === '' || REGEX_PRECEDERS.has(lastSignificant) || REGEX_KEYWORDS.has(previousWord);
      if (startsRegex) {
        const start = i;
        let inClass = false;
        i++;
        while (i < source.length && (source[i] !== '/' || inClass) && source[i] !== '\n') {
          if (source[i] === '\\') i++;
          else if (source[i] === '[') inClass = true;
          else if (source[i] === ']') inClass = false;
          i++;
        }
        i++;
        while (i < source.length && IDENTIFIER_PART.test(source[i])) i++; /* flags */
        blank(start + 1, i);
        lastSignificant = '"';
        continue;
      }
    }
    if (!/\s/.test(char)) lastSignificant = char;
    i++;
  }
  return out.join('');
}

/** Splits cleaned source into top-level statements; each holds its text with deferred bodies removed. */
function splitTopLevel(clean) {
  const statements = [];
  let depth = 0;
  let current = { start: 0, text: '', deferredDepth: null };
  const bodyStack = []; /* depths at which a deferred body (function/class/block) was opened */
  const flush = (end) => {
    if (current.text.trim()) statements.push({ start: current.start, end, text: current.text });
    current = { start: end, text: '', deferredDepth: null };
  };
  const previousSignificant = (index) => {
    let j = index - 1;
    while (j >= 0 && /\s/.test(clean[j])) j--;
    return j;
  };
  const wordEndingAt = (index) => {
    let j = index;
    while (j >= 0 && IDENTIFIER_PART.test(clean[j])) j--;
    return clean.slice(j + 1, index + 1);
  };

  for (let i = 0; i < clean.length; i++) {
    const char = clean[i];
    if (char === '{') {
      const p = previousSignificant(i);
      const before = p >= 0 ? clean[p] : '';
      const isBody = before === ')' || (before === '>' && clean[p - 1] === '=') || BODY_KEYWORDS.has(wordEndingAt(p)) ||
        (IDENTIFIER_PART.test(before) && /\bclass\b[^;{}]*$/.test(clean.slice(Math.max(0, i - 200), i)));
      if (bodyStack.length === 0 && isBody) bodyStack.push(depth);
      depth++;
      if (bodyStack.length === 0) current.text += char;
      continue;
    }
    if (char === '}') {
      depth--;
      if (bodyStack.length && bodyStack[bodyStack.length - 1] === depth) {
        bodyStack.pop();
        if (bodyStack.length === 0) {
          current.text += ' {} ';
          /* a block statement or function declaration ends here when nothing else continues it */
          const rest = /^\s*([^\s])/.exec(clean.slice(i + 1));
          const continues = rest && (rest[1] === ')' || rest[1] === ',' || rest[1] === '.' || rest[1] === '(' || rest[1] === ';');
          if (depth === 0 && !continues && !/^\s*(else|catch|finally)\b/.test(clean.slice(i + 1, i + 12))) flush(i + 1);
        }
        continue;
      }
      if (bodyStack.length === 0) current.text += char;
      continue;
    }
    if (bodyStack.length) continue;
    if (char === '=' && clean[i + 1] === '>') {
      /* arrow with an expression body: it runs later, so drop it up to the end of the enclosing argument */
      let j = i + 2;
      while (j < clean.length && /\s/.test(clean[j])) j++;
      if (clean[j] === '{') { current.text += '=>'; i++; continue; }
      let nesting = 0;
      while (j < clean.length) {
        const c = clean[j];
        if ('([{'.includes(c)) nesting++;
        else if (')]}'.includes(c)) { if (nesting === 0) break; nesting--; }
        else if ((c === ',' || c === ';') && nesting === 0) break;
        else if (c === '\n' && nesting === 0 && /^\s*(?:[;)\]}]|(?:const|let|var|function|class|if|for|while|return)\b|\/\*|$)/.test(clean.slice(j + 1, j + 15))) break;
        j++;
      }
      current.text += '=> () ';
      i = j - 1;
      continue;
    }
    if (char === ';' && depth === 0) { current.text += char; flush(i + 1); continue; }
    current.text += char;
    if (char === '\n' && depth === 0 && /^\s*(?:const|let|var|function|async\s+function|class)\b/.test(clean.slice(i + 1, i + 40))) flush(i + 1);
  }
  flush(clean.length);
  return statements;
}

function declaredNames(statementText) {
  const text = statementText.trim();
  const keywordMatch = /^(?:async\s+)?(let|const|var|function\*?|class)\b/.exec(text);
  if (!keywordMatch) return [];
  const keyword = keywordMatch[1].replace('*', '');
  if (keyword === 'function' || keyword === 'class') {
    const name = /^(?:async\s+)?(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/.exec(text)?.[1];
    return name ? [{ name, kind: keyword }] : [];
  }
  const body = text.slice(keywordMatch[0].length);
  const names = [];
  let nesting = 0, token = '', expectingName = true;
  const collect = () => { token = token.trim(); if (token) { for (const m of token.matchAll(/[A-Za-z_$][\w$]*/g)) names.push({ name: m[0], kind: keyword }); } token = ''; };
  for (const char of body) {
    if ('([{'.includes(char)) nesting++;
    else if (')]}'.includes(char)) nesting--;
    if (expectingName) {
      if (char === ',' && nesting === 0) { collect(); continue; }
      if (char === '=' && nesting === 0) { collect(); expectingName = false; continue; }
      token += char;
    } else if (char === ',' && nesting === 0) expectingName = true;
  }
  if (expectingName) collect();
  return names;
}

/**
 * @param {string} source one fragment
 * @returns {{ declarations: {name:string, kind:string, offset:number}[], loadTimeReads: {name:string, offset:number}[] }}
 */
export function scanFragment(source) {
  const clean = blankNoise(source);
  const declarations = [];
  const loadTimeReads = [];
  for (const statement of splitTopLevel(clean)) {
    const declared = declaredNames(statement.text);
    const declaredHere = new Set(declared.map((entry) => entry.name));
    for (const entry of declared) declarations.push({ ...entry, offset: statement.start });
    const isFunctionDeclaration = /^\s*(?:async\s+)?function\b/.test(statement.text);
    if (isFunctionDeclaration) continue; /* the whole body is deferred */
    const scanText = statement.text
      .replace(/^\s*(?:let|const|var|class)\b/, ' ')
      .replace(/\([^()]*\)\s*=>\s*(?:\(\)|\{\})/g, ' ()=>() ') /* arrow functions: parameters are not reads, the body is deferred */
      .replace(/[A-Za-z_$][\w$]*\s*=>\s*(?:\(\)|\{\})/g, ' ()=>() ')
      .replace(/function\s*[\w$]*\s*\([^()]*\)\s*\{\}/g, ' function() ') /* function expressions */
      .replace(/catch\s*\([^()]*\)/g, ' catch ');
    for (const match of scanText.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)(?![\w$])(?!\s*:(?!:))/g)) {
      const name = match[1];
      if (NOT_REFERENCES.has(name) || declaredHere.has(name)) continue;
      loadTimeReads.push({ name, offset: statement.start });
    }
  }
  return { declarations, loadTimeReads };
}

const TEMPORAL_DEAD_ZONE_KINDS = new Set(['let', 'const', 'class']);

/**
 * Checks the order contract of one bundle.
 * @param {{ name: string, source: string }[]} fragments in load order
 * @returns {{ duplicates: string[], earlyReads: string[] }}
 *   duplicates: a name declared by more than one fragment (let/const/class: a SyntaxError once concatenated;
 *               var/function: the later one silently replaces the earlier one)
 *   earlyReads: code that runs at load time reads a let/const/class that a LATER fragment (or a later line) declares
 */
export function findLoadOrderHazards(fragments) {
  const scans = fragments.map(({ name, source }) => ({ name, ...scanFragment(source) }));
  const firstDeclaration = new Map();
  const duplicates = [];
  scans.forEach((scan, index) => {
    for (const declaration of scan.declarations) {
      const earlier = firstDeclaration.get(declaration.name);
      if (!earlier) firstDeclaration.set(declaration.name, { ...declaration, index, file: scan.name });
      else if (earlier.file !== scan.name || earlier.offset !== declaration.offset) {
        const redeclares = TEMPORAL_DEAD_ZONE_KINDS.has(declaration.kind) || TEMPORAL_DEAD_ZONE_KINDS.has(earlier.kind) || declaration.kind !== earlier.kind || earlier.kind === 'function';
        if (redeclares) duplicates.push(`${declaration.name}: ${earlier.kind} in ${earlier.file} and ${declaration.kind} in ${scan.name}`);
      }
    }
  });
  const earlyReads = [];
  scans.forEach((scan, index) => {
    for (const read of scan.loadTimeReads) {
      const declaration = firstDeclaration.get(read.name);
      if (!declaration || !TEMPORAL_DEAD_ZONE_KINDS.has(declaration.kind)) continue;
      const declaredLater = declaration.index > index || (declaration.index === index && declaration.offset > read.offset);
      if (declaredLater) earlyReads.push(`${scan.name} reads "${read.name}" at load time, but it is declared (${declaration.kind}) later in ${declaration.file}`);
    }
  });
  return { duplicates: [...new Set(duplicates)], earlyReads: [...new Set(earlyReads)] };
}
