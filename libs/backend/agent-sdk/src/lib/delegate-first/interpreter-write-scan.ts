import path from 'node:path';
import {
  chargeWork,
  skipQuotedSegment,
  type HeredocSpec,
  type WorkBudget,
} from './shell-parser';
import { normalizeGitBashPath } from './write-target';

export interface ScriptTargetSink {
  readonly cwd: string;
  readonly cwdUnparsed: boolean;
  readonly budget: WorkBudget;
  readonly writes: {
    readonly target: string;
    readonly cwd: string;
    readonly lines: number | { readonly linesOfFile: string };
  }[];
  hasUncounted: boolean;
}

const MAX_INTERPRETER_MATCHES = 1000;

export const NULL_DEVICES: ReadonlySet<string> = new Set([
  '/dev/null',
  'nul',
  '\\\\.\\nul',
  '$null',
]);

const NODE_LIKE_COMMANDS: ReadonlySet<string> = new Set([
  'node',
  'nodejs',
  'bun',
  'tsx',
  'ts-node',
]);

export const isNullDevice = (target: string): boolean =>
  NULL_DEVICES.has(target.toLowerCase());

export const stripExe = (cmdLower: string): string =>
  cmdLower.endsWith('.exe') ? cmdLower.slice(0, -4) : cmdLower;

function isSimpleQuotedLiteral(rawArg: string): string | null {
  const trimmed = rawArg.trim();
  if (trimmed.length < 2) return null;
  const quote = trimmed[0];
  if (!'\'"`'.includes(quote) || trimmed[trimmed.length - 1] !== quote)
    return null;
  const inner = trimmed.slice(1, -1);
  if (quote === '`' && inner.includes('${')) return null;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '\\') {
      i++;
      continue;
    }
    if (inner[i] === quote) return null;
  }
  return inner;
}

function readBalancedParenArgs(
  code: string,
  openParenPos: number,
  budget: WorkBudget,
): { readonly argsText: string; readonly endPos: number } | null {
  let depth = 1;
  let i = openParenPos + 1;
  while (i < code.length && depth > 0) {
    if (!chargeWork(budget)) return null;
    const ch = code[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipQuotedSegment(code, i, true, '\\', budget);
      if (i === -1) return null;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    i++;
  }
  return depth === 0
    ? { argsText: code.slice(openParenPos + 1, i - 1), endPos: i }
    : null;
}

function splitTopLevelCommas(argsText: string, budget: WorkBudget): string[] {
  const out: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < argsText.length; i++) {
    if (!chargeWork(budget)) break;
    const ch = argsText[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const next = skipQuotedSegment(argsText, i, true, '\\', budget);
      if (next === -1) break;
      i = next - 1;
      continue;
    }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) {
      out.push(argsText.slice(start, i));
      start = i + 1;
    }
  }
  out.push(argsText.slice(start));
  return out;
}

function addScriptTarget(
  literalPath: string | null,
  lines: number,
  ctx: ScriptTargetSink,
): void {
  if (literalPath === null || literalPath.length === 0) {
    ctx.hasUncounted = true;
    return;
  }
  if (isNullDevice(literalPath)) return;
  const normPath = normalizeGitBashPath(literalPath);
  if (!path.isAbsolute(normPath) && ctx.cwdUnparsed) {
    ctx.hasUncounted = true;
    return;
  }
  ctx.writes.push({ target: normPath, cwd: ctx.cwd, lines });
}

export function analyzeInterpreterScript(
  code: string,
  lines: number,
  ctx: ScriptTargetSink,
): void {
  if (!chargeWork(ctx.budget, Math.max(1, code.length))) {
    ctx.hasUncounted = true;
    return;
  }
  const writeCallRe =
    /\b(?:open|writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|Path)\s*\(/g;
  const handledDotOffsets = new Set<number>();
  let match: RegExpExecArray | null;
  let matchCount = 0;

  while ((match = writeCallRe.exec(code)) !== null) {
    matchCount++;
    if (matchCount > MAX_INTERPRETER_MATCHES || !chargeWork(ctx.budget)) {
      ctx.hasUncounted = true;
      break;
    }
    const callName = match[0].slice(0, match[0].indexOf('(')).trim();
    const balanced = readBalancedParenArgs(
      code,
      match.index + match[0].length - 1,
      ctx.budget,
    );
    if (!balanced || ctx.budget.exhausted) {
      ctx.hasUncounted = true;
      break;
    }
    const callArgs = splitTopLevelCommas(balanced.argsText, ctx.budget);
    if (ctx.budget.exhausted) {
      ctx.hasUncounted = true;
      break;
    }
    const literalFirst = isSimpleQuotedLiteral(callArgs[0] ?? '');

    if (callName === 'Path') {
      const after = code.slice(balanced.endPos, balanced.endPos + 40);
      if (
        /^\s*\.(?:write_text|write_bytes)\s*\(/.test(after) ||
        /^\s*\.open\s*\(\s*(?:mode\s*=\s*)?['"][wax+]/i.test(after)
      ) {
        const dotIdx = after.indexOf('.');
        if (dotIdx !== -1) handledDotOffsets.add(balanced.endPos + dotIdx);
        addScriptTarget(literalFirst, lines, ctx);
      }
      continue;
    }
    if (callName === 'open') {
      if (match.index > 0 && code[match.index - 1] === '.') {
        const prefix = code.slice(Math.max(0, match.index - 16), match.index);
        if (!/(?:^|[^A-Za-z0-9_.])(?:io|codecs)\.$/.test(prefix)) continue;
        handledDotOffsets.add(match.index - 1);
      }
      const explicitMode = callArgs.find((a) => /^\s*mode\s*=/.test(a));
      const positionalMode =
        callArgs[1] && !/^\s*\w+\s*=/.test(callArgs[1])
          ? callArgs[1]
          : undefined;
      const modeArg = explicitMode
        ? explicitMode.replace(/^\s*mode\s*=\s*/, '')
        : positionalMode;
      if (!modeArg) continue;
      const modeLit = isSimpleQuotedLiteral(modeArg);
      if (modeLit === null) ctx.hasUncounted = true;
      else if (/[wax+]/.test(modeLit))
        addScriptTarget(literalFirst, lines, ctx);
      continue;
    }
    addScriptTarget(literalFirst, lines, ctx);
  }

  if (!ctx.hasUncounted) {
    const unchainedRe =
      /\.(?:(?:write_text|write_bytes)\s*\(|open\s*\(\s*(?:mode\s*=\s*)?['"][wax])/gi;
    let m: RegExpExecArray | null;
    while ((m = unchainedRe.exec(code)) !== null) {
      if (!handledDotOffsets.has(m.index)) {
        ctx.hasUncounted = true;
        break;
      }
    }
  }

  if (
    /\b(?:copyFileSync|renameSync|truncateSync|shutil\.copy|shutil\.copyfile|shutil\.move|os\.replace|os\.rename|File\.write)\s*\(/.test(
      code,
    )
  ) {
    ctx.hasUncounted = true;
  }
}

export const isPythonCommand = (cmdLower: string): boolean =>
  /^python(\d+(\.\d+)*)?(\.exe)?$/.test(cmdLower);

export const isNodeLikeCommand = (cmdLower: string): boolean =>
  NODE_LIKE_COMMANDS.has(stripExe(cmdLower));

export function extractHeredocScripts(
  heredocs: readonly HeredocSpec[],
): { code: string; lines: number }[] {
  return heredocs
    .filter((h): h is HeredocSpec & { bodyLines: string[] } =>
      Boolean(h.bodyLines),
    )
    .map((h) => ({ code: h.bodyLines.join('\n'), lines: h.bodyLines.length }));
}
