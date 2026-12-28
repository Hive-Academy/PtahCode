/**
 * Generate `training-pairs.jsonl` from the recorded intern attempts.
 *
 *   node .ptah/specs/TASK_2026_2492_b6ba/make-training-pairs.mjs
 *
 * Every `bad` entry below is copied from the lane transcripts under
 * `~/.claude/projects/<worktree-slug>/<cliSessionId>.jsonl`, read with the
 * extractor in the ledger. Transcript CONTENT is never copied into the
 * repository: only the failing call head, its error, and the corrected call.
 *
 * Re-run after each attempt. The file is rewritten from this array, so this
 * script is the source of truth and the `.jsonl` is the artefact.
 */
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const rows = [
  // ---------------------------------------------------------------- V1
  {
    kind: 'tool-call',
    variant: 'v1',
    attempt: 1,
    timestamp: '2026-12-15T18:42:58.047Z',
    bad: {
      tool: 'Bash',
      args_head:
        '{"command":"python3 -I -c \'\\nimport re, pathlib as p\\nd=p.Path(".ptah/specs/TASK_2026_2492_b6ba/prototypes")\\nh=(d/"v1.intern.html").read_text(); tok=(d/"tokens.css").read_text(); sp=(d/"provider-marks.svg.html").read_text()\\nstyle=h.split("<style>")[1].split("</style>")[0]\\nbody=h.split',
      args_bytes: 1490,
      error: 'Exit code 1\n/bin/bash: line 1: use: No such file or directory',
    },
    good: {
      tool: 'mcp__ptah__ptah_grep',
      args: {
        pattern: '\\.pill-(run|review|blocked|done|missing)',
        path: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v1.intern.html',
        regex: true,
      },
    },
    lesson:
      'To check whether a pattern exists in a file, call ptah_grep. Never write a shell script to read a file.',
  },
  {
    kind: 'tool-call',
    variant: 'v1',
    attempt: 1,
    timestamp: '2026-12-15T18:43:48.078Z',
    bad: {
      tool: 'Bash',
      args_head:
        '{"__unparsedToolInput":{"raw":"{\\"command\\":\\"python3 -I - <<\'PY\'\\\\nimport re, pathlib as p\\\\nd = p","len":63}}',
      args_bytes: 111,
      error:
        'InputValidationError: Bash was called with input that could not be parsed as JSON. You sent (first 63 of 63 bytes): {"command":"python3 -I - ‹‹\'PY\'\\nimport re, pathlib as p\\nd = p Common causes: unescaped backslashes in file paths (use / or \\\\), unescaped control characters, or truncated output. Retry with valid JSON.',
      note:
        'The heredoc operator "<<" was emitted as "‹‹" (U+2039 twice) and the payload truncated at 63 bytes. One decoding failure produced both. This was the last call of the run: the lane then hung and lost its remaining budget.',
    },
    good: {
      tool: 'Bash',
      args: {
        command:
          'node .ptah/specs/TASK_2026_2492_b6ba/review.mjs .ptah/specs/TASK_2026_2492_b6ba/prototypes/v1.intern.html',
        description: 'Run the senior review gate',
      },
    },
    lesson:
      'Never put a heredoc or a multi-line script in Bash. A Bash command is one short single line.',
  },
  // ------------------------------------------------------------ V1 fix
  {
    kind: 'tool-call',
    variant: 'v1',
    attempt: '1b',
    timestamp: '2026-12-15T18:53:38.689Z',
    bad: {
      tool: 'Edit',
      args_head:
        '{"replace_all":false,"file_path":".../prototypes/v1.intern.html","old_string":"            <span class=\\"task-fact\\">4m ago</span></span>\\n        </button>","new_string":"        ',
      args_bytes: 368,
      error:
        'String to replace not found in file. String:             <span class="task-fact">4m ago</span></span>         </button>',
      note:
        'An earlier edit in the same run had already changed </button> to </div>, so this anchor was stale.',
    },
    good: {
      tool: 'mcp__ptah__ptah_read_symbol',
      args: {
        file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v1.intern.html',
        startLine: 396,
        endLine: 412,
      },
      then: {
        tool: 'Edit',
        args: {
          file_path: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v1.intern.html',
          old_string: '<span class="task-fact">4m ago</span></span>\n        </div>',
          new_string: '<span class="task-fact">4m ago</span></span>\n        </div>',
        },
      },
    },
    lesson:
      'After you change a tag or a line, re-read that region before you anchor the next edit on it.',
  },
  // ---------------------------------------------------------------- V2
  {
    kind: 'tool-call',
    variant: 'v2',
    attempt: 2,
    timestamp: '2026-12-15T19:00:16.135Z',
    bad: {
      tool: 'Write',
      args_head:
        '{"__unparsedToolInput":{"raw":"{\\"file_path\\":\\".../prototypes/v2.intern.html\\",\\"content\\":\\"<!doctype html>\\\\n<html lang=\\\\\\"en\\\\\\" data-theme-mode=\\\\\\"light\\\\\\">\\\\n<head>\\\\n<met',
      args_bytes: 17748,
      error:
        'InputValidationError: Write was called with input that could not be parsed as JSON. You sent (first 200 of 17748 bytes): {"file_path":"/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_ Common causes: unescaped backslashes in file paths (use / or \\\\), unescaped control characters, or truncated output. Retry with valid JSON.',
      note:
        'The whole prototype was attempted in one 17,748-byte Write. The payload did not survive encoding.',
    },
    good: {
      tool: 'Write',
      args: {
        file_path: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.intern.html',
        content:
          '<!doctype html>\n<html lang="en" data-theme-mode="light">\n<head>\n<meta charset="utf-8" />\n<title>Inspector concept V2</title>\n<style>\n/*TOKENS*/\n/*CONCEPT_CSS*/\n</style>\n</head>\n<body>\n<!--SPRITE-->\n<header class="harness-bar"><!--CONTROLS--></header>\n<main class="harness-stage"><aside class="inspector" aria-label="Session inspector"><!--SEC_LIMITS--><!--SEC_TASKS--></aside></main>\n<div id="tooltip" role="tooltip" class="tooltip" hidden></div>\n<script>\n/*SCRIPT*/\n</script>\n</body>\n</html>\n',
      },
      then:
        'One Edit per unique placeholder, each under 3000 bytes, filling /*TOKENS*/, /*CONCEPT_CSS*/, <!--SPRITE-->, <!--CONTROLS-->, <!--SEC_LIMITS-->, <!--SEC_TASKS--> and /*SCRIPT*/ in turn.',
    },
    lesson:
      'Write long files as a small shell of unique placeholders, then fill one placeholder per edit of at most 3 KB.',
  },
  {
    kind: 'tool-call',
    variant: 'v2',
    attempt: 2,
    timestamp: '2026-12-15T19:01:10.308Z',
    bad: {
      tool: 'Edit',
      args_head:
        '{"__unparsedToolInput":{"raw":"{\\"file_path\\":\\".../prototypes/v2.intern.html\\",\\"old_string\\":\\"<!--S1-->\\",\\"new_string\\":\\"    <symbol id=\\\\\\"mark-claude\\\\\\" viewBox=\\\\\\"0 0 24 ',
      args_bytes: 1024,
      error:
        'InputValidationError: Edit was called with input that could not be parsed as JSON. You sent (first 200 of 1024 bytes): {"file_path":"/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_20 Common causes: unescaped backslashes in file paths (use / or \\\\), unescaped control characters, or truncated output. Retry with valid JSON.',
      note:
        'It was retyping the vendored SVG symbol artwork by hand instead of copying provider-marks.svg.html. The sprite ended with 6 of 9 symbols. Note the failure at only 1,024 bytes: the limit is not a clean byte count, and dense escaped content fails sooner.',
    },
    good: {
      tool: 'Read',
      args: {
        file_path: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/provider-marks.svg.html',
      },
      then:
        'Copy the file contents verbatim into the <!--SPRITE--> placeholder, in chunks of at most 3 KB, two or three <symbol> elements per edit. Never retype vendored path data.',
    },
    lesson:
      'Never retype vendored artwork or token values. Read the source file and copy it verbatim in chunks.',
  },
  {
    kind: 'tool-call',
    variant: 'v2',
    attempt: 2,
    timestamp: '2026-12-15T19:05:32.385Z',
    bad: {
      tool: 'Edit',
      args_head:
        '{"replace_all":false,"file_path":".../prototypes/v2.intern.html","old_string":"<!--S3-->","new_string":"    <symbol id=\\"mark-antigravity-google\\" viewBox=\\"0 0 24 24\\">\\n      <pa',
      args_bytes: 2013,
      error:
        'Found 2 matches of the string to replace, but replace_all is false. To replace all occurrences, set replace_all to true. To replace only one occurrence, please provide more context to uniquely identify the instance. String: <!--S3-->',
      note:
        'It had written the marker <!--S3--> twice, so its own placeholder was ambiguous.',
    },
    good: {
      tool: 'Edit',
      args: {
        file_path: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.intern.html',
        old_string: '<!--SPRITE_3-->',
        new_string:
          '    <symbol id="mark-antigravity-google" viewBox="0 0 24 24">...</symbol>\n<!--SPRITE_4-->',
      },
      note:
        'Each placeholder name is used exactly once, and each edit writes the next unique placeholder after its content.',
    },
    lesson:
      'Give every placeholder a unique name and use it once. A repeated marker makes Edit fail with "Found 2 matches".',
  },
  {
    kind: 'tool-call',
    variant: 'v2',
    attempt: 2,
    timestamp: '2026-12-15T19:07:46.840Z',
    bad: {
      tool: 'Edit',
      args_head:
        '{"replace_all":false,"file_path":".../prototypes/v2.intern.html","old_string":"d=\\"m4.71 15.96 4.72-2.65.08-.23-.08-.13H9.2l-.79-.05-2.7-.07-2.33-.1-2.27-.12-.57-.12-.53-.7.05-.36.',
      args_bytes: 2145,
      error:
        'String to replace not found in file. String: d="m4.71 15.96 4.72-2.65.08-.23-.08-.13H9.2l-.79-.05-2.7-.07-2.33-.1-2.27-.12-.57-.12-.53-.7.05-.36.48-.32.69.06 1.52.1 2.27.16 1.66.1 2.44.25h.4l.05-.15-.14-.1-.1-.1-2.36-1.6-2.55-1.68-1.33-.97-.73-',
      note:
        'It anchored an edit on 2,000 characters of SVG path data that it had retyped, so the anchor never matched the file.',
    },
    good: {
      tool: 'Edit',
      args: {
        file_path: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.intern.html',
        old_string: '<!--SPRITE_5-->',
        new_string: '<!-- next symbol here -->\n<!--SPRITE_6-->',
      },
      note:
        'Anchor on a short unique marker, never on long generated content.',
    },
    lesson:
      'Anchor an edit on a short unique marker, never on a long string such as SVG path data.',
  },

  // ------------------------------------------------------------ V2 fix
  {
    kind: 'tool-call',
    variant: 'v2',
    attempt: '2b',
    timestamp: '2026-12-15T19:15:50.004Z',
    bad: {
      tool: 'mcp__ptah__ptah_read_symbol',
      args_head: '{"file":".ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.intern.html"}',
      args_bytes: 68,
      error: 'Error: pass "name" (a declaration to read) or "startLine" (a line range).',
      note:
        'Well-formed JSON and the right tool, but a required argument was missing. It made the same mistake twice within half a second. This is schema misuse, a third failure category beside malformed encoding and wrong tool choice.',
    },
    good: {
      tool: 'mcp__ptah__ptah_read_symbol',
      args: {
        file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.intern.html',
        startLine: 1,
        endLine: 60,
      },
    },
    lesson:
      'ptah_read_symbol needs "name" or "startLine" as well as "file". Supply every required argument.',
  },
  {
    kind: 'tool-call',
    variant: 'v2',
    attempt: '2b',
    timestamp: '2026-12-15T19:19:37.784Z',
    bad: {
      tool: 'Edit',
      args_head:
        '{"__unparsedToolInput":{"raw":"{\\"file_path\\":\\".../prototypes/v2.intern.html\\",\\"old_string\\":\\"        <!-- CELLS -->\\",\\"new_string\\":\\" ',
      args_bytes: 556,
      error:
        'InputValidationError: Edit was called with input that could not be parsed as JSON. You sent (first 200 of 556 bytes): {"file_path":"/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_',
      note:
        'KEY DATA POINT. This payload was only 556 bytes and still failed to encode, under a 3 KB chunking rule the lane was following. Smallest malformed payloads so far: 63 B, 556 B, 1024 B, 17748 B. Payload size correlates with the failure but does not cause it. Chunking limits the damage of a failure; it does not prevent it. The cause is a decoding defect, which is what constrained decoding and nudge_tool_calls target.',
    },
    good: {
      tool: 'Edit',
      args: {
        file_path: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.intern.html',
        old_string: '        <!-- CELLS -->',
        new_string: '        <!--CELL_1--><!--CELL_2-->',
      },
      note:
        'The call shape was already correct. The right response to this error is to retry the same small edit, then verify with ptah_grep that it landed.',
    },
    lesson:
      'If a tool call is rejected as malformed, retry it unchanged, then verify the result with ptah_grep before moving on.',
  },
  {
    kind: 'tool-call',
    variant: 'v2',
    attempt: '2b',
    timestamp: '2026-12-15T19:25:40.481Z',
    bad: {
      tool: 'Edit',
      args_head:
        '{"replace_all":false,"file_path":".../prototypes/v2.intern.html","old_string":"  function scheduleHide() {\\n    if (overPanel) return;\\n    clearTimer();\\n    timer = setTimeout(function () { hide(); }, LEAVE_GRACE);\\n  }"',
      args_bytes: 1300,
      error:
        'String to replace not found in file. String:   function scheduleHide() {     if (overPanel) return;     clearTimer();     timer = setTimeout(function () { hide(); }, LEAVE_GRACE);   }',
      note:
        'It anchored on a function body it had paraphrased rather than on the text actually in the file.',
    },
    good: {
      tool: 'mcp__ptah__ptah_grep',
      args: {
        pattern: 'scheduleHide',
        path: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.intern.html',
      },
      then:
        'Read the matched lines with ptah_read_symbol, then anchor the Edit on the exact text returned.',
    },
    lesson:
      'Anchor an edit on text you have just read from the file, never on text you remember or paraphrase.',
  },

  // ---------------------------------------------------------------- V3
  {
    kind: 'tool-call',
    variant: 'v3',
    attempt: 3,
    timestamp: '2026-12-15T19:45:00Z',
    bad: {
      tool: 'Edit',
      args_head: '{"file_path":"/home',
      args_bytes: 19,
      error:
        'InputValidationError: Edit was called with input that could not be parsed as JSON.\nYou sent (first 19 of 19 bytes): {"file_path":"/home',
    },
    good: {
      tool: 'Write',
      args: {
        file_path:
          '.ptah/specs/TASK_2026_2492_b6ba/prototypes/parts-v3/07-limits.html',
        content: '<section class="chips" aria-label="Plan limits">…</section>\n',
      },
    },
    lesson:
      'When an Edit call is rejected as malformed, write the content to a small separate file with Write instead; Write carries two fields where Edit carries three, and this model truncates the larger object.',
  },
  {
    kind: 'tool-call',
    variant: 'v3',
    attempt: 3,
    timestamp: '2026-12-15T19:47:00Z',
    bad: {
      tool: 'Edit',
      args_head:
        '{"file_path":"/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_2026_2492_b6ba/prototypes/v3.intern.html","old_string":"<!--SEC_LIMITS-->","new_string":"<section class=',
      args_bytes: 598,
      error:
        'InputValidationError: Edit was called with input that could not be parsed as JSON.\nYou sent (first 200 of 598 bytes)',
    },
    good: {
      tool: 'Write',
      args: {
        file_path:
          '.ptah/specs/TASK_2026_2492_b6ba/prototypes/parts-v3/07-limits.html',
        content: '<section class="chips" aria-label="Plan limits">…</section>\n',
      },
    },
    lesson:
      'Build a long file as several small complete files written with Write, then join them with one cat command. Do not fill placeholders in place.',
  },
  {
    kind: 'tool-call',
    variant: 'v3',
    attempt: 3,
    timestamp: '2026-12-15T19:56:00Z',
    bad: {
      tool: 'Bash',
      args_head:
        '{"command":"ls .ptah/specs/TASK_2026_2492_b6ba .ptah/specs/TASK_2026_2492_b6ba/prototypes","description":"List task spec and prototype files"}',
      args_bytes: 142,
      error:
        'No error. This was the only Bash call of a 53-call run, so the mandatory gate never ran and an empty scaffold was reported as finished.',
    },
    good: {
      tool: 'Bash',
      args: {
        command:
          'node .ptah/specs/TASK_2026_2492_b6ba/review.mjs .ptah/specs/TASK_2026_2492_b6ba/prototypes/v3.intern.html',
        description: 'Run the senior gate on the prototype',
      },
    },
    lesson:
      'Spend your Bash calls on the gate, not on listing files. Run the gate before you plan and after every step, and finish only when it prints PASS.',
  },

  // -------------------------------------------------------------- V2.1
  {
    kind: 'tool-call',
    variant: 'v2.1',
    attempt: 4,
    timestamp: '2026-12-15T20:06:40Z',
    bad: {
      tool: 'Bash',
      args_head:
        '{"command":"node .ptah/specs/TASK_2026_2492_b6ba/review.mjs .ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.1.intern.html","description":"Run the gate script as instructed"}',
      args_bytes: 168,
      error:
        "Exit code 1\nError: Cannot find module '/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_2026_2492_b6ba/.ptah/specs/TASK_2026_2492_b6ba/review.mjs'\n  code: 'MODULE_NOT_FOUND'",
      note:
        'The command itself is the correct gate command. It failed because the working directory was already the task folder, so the relative path was applied twice. The brief supplied the relative form.',
    },
    good: {
      tool: 'Bash',
      args: {
        command:
          'node /home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_2026_2492_b6ba/review.mjs /home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.1.intern.html',
        description: 'Run the senior gate on the prototype',
      },
      note: 'Write every path in absolute form. A relative path depends on a working directory you did not set.',
    },
    lesson:
      'Give every file path to a tool in absolute form. Five of the seven failed calls in this round were one relative path applied against the wrong directory.',
  },
  {
    kind: 'tool-call',
    variant: 'v2.1',
    attempt: 4,
    timestamp: '2026-12-15T20:08:10Z',
    bad: {
      tool: 'Write',
      args_head:
        '{"file_path":"/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_2026_2492_b6ba/prototypes/parts-v21/06-limits.html","content":"<!-- data-model: v2 -->\\n<section class=\\"panel\\" ...',
      args_bytes: 0,
      error: 'File has not been read yet. Read it first before writing to it.',
      note:
        'The lane had written this same file successfully earlier in the run, then rewrote it to fix its own state counts. The host still demanded a fresh Read. It took two refusals and one Read before the rewrite landed.',
    },
    good: {
      tool: 'Read',
      args: {
        file_path:
          '/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_2026_2492_b6ba/prototypes/parts-v21/06-limits.html',
      },
      then: 'Write the same file with the full corrected content.',
      note: 'Read the file, then write it whole in the next call.',
    },
    lesson:
      'To write a file a second time, read it first. Writing a file that does not exist yet needs no read.',
  },
  {
    kind: 'tool-call',
    variant: 'v2.1',
    attempt: 4,
    timestamp: '2026-12-15T20:11:20Z',
    bad: {
      tool: 'Write',
      args_head:
        '{"__unparsedToolInput":{"raw":"{\\"file_path\\":\\"/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_202',
      args_bytes: 1051,
      error:
        'InputValidationError: Write was called with input that could not be parsed as JSON.',
      note:
        'The eighth rejected payload of the run, and the second on Write. The argument object truncates inside the file_path string, before any content. Payload size is not the cause.',
    },
    good: {
      tool: 'Write',
      args: {
        file_path:
          '/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_2026_2492_b6ba/prototypes/parts-v21/06-limits.html',
        content: '<!-- data-model: v2 -->\n<section class="panel" ...',
      },
      note: 'Emit the same call again. A rejected call is a decoding failure, not a wrong plan.',
    },
    lesson:
      'A rejected tool call means the argument object was truncated. Send the same call again instead of changing the plan.',
  },
  {
    kind: 'tool-call',
    variant: 'v2.1',
    attempt: 4,
    timestamp: '2026-12-15T20:12:05Z',
    bad: {
      tool: 'mcp__ptah__ptah_read_symbol',
      args_head:
        '{"file":"/home/<user>/.../prototypes/parts-v21/06-limits.html","startLine":328,"maxLines":30}',
      args_bytes: 180,
      error:
        'Error: startLine 328 is past the end of .ptah/specs/TASK_2026_2492_b6ba/prototypes/parts-v21/06-limits.html (255 lines).',
      note: 'It guessed the line count of a file it had written itself.',
    },
    good: {
      tool: 'mcp__ptah__ptah_grep',
      args: {
        pattern: 'Concept: Dials',
        path:
          '/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_2026_2492_b6ba/prototypes/parts-v21/06-limits.html',
      },
      note: 'To find a region, search for it. Read a line range only once you know the line number.',
    },
    lesson:
      'Do not guess a line number. Find the line with ptah_grep, then read the range around the line it reports.',
  },

  // ---------------------------------------------------------------- V4
  {
    kind: 'tool-call',
    variant: 'v4',
    attempt: 5,
    timestamp: '2026-12-15T20:28:40Z',
    bad: {
      tool: 'Write',
      args_head:
        '{"file_path":"/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_2026_2492_b6ba/prototypes/parts-v4/06-limits.html","content":"‹!-- data-model',
      args_bytes: 749,
      error:
        'InputValidationError: Write was called with input that could not be parsed as JSON. You sent (first 200 of 749 bytes) ... Common causes: unescaped backslashes in file paths (use / or \\\\), unescaped control characters, or truncated output. Retry with valid JSON.',
      note:
        'The opening "<" of the content arrived as "‹" (U+2039), the same substitution that corrupted the V1 heredoc. The lane re-sent the identical call and it succeeded. Eighth rejected payload of the run, third distinct tool.',
    },
    good: {
      tool: 'Write',
      args: {
        file_path:
          '/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_2026_2492_b6ba/prototypes/parts-v4/06-limits.html',
        content: '<!-- data-model: v2 -->\n<section class="panel" ...',
      },
      note: 'Send the same call again. Do not rewrite the content and do not switch tool.',
    },
    lesson:
      'A rejected payload is a decoding failure. Re-send the identical call; the retry usually succeeds.',
  },
  {
    kind: 'tool-call',
    variant: 'v4',
    attempt: 5,
    timestamp: '2026-12-15T20:26:10Z',
    bad: {
      tool: 'mcp__ptah__ptah_inspect',
      args_head:
        '{"ops":[{"op":"list","path":".ptah/specs/TASK_2026_2492_b6ba/prototypes/parts-v4"}]}',
      args_bytes: 86,
      error: 'ptah_inspect root=<worktree> ops=1 ok=0 failed=1',
      note:
        'The only real failure of the round. The same relative-path fault as attempt 4, and the only one left after the brief demanded absolute paths.',
    },
    good: {
      tool: 'mcp__ptah__ptah_inspect',
      args: {
        workspaceRoot:
          '/home/<user>/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a',
        ops: [{ op: 'list', path: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/parts-v4' }],
      },
      note: 'Name the root, or give the path in full.',
    },
    lesson:
      'A relative path needs a root you set in the same call. Give the absolute path, or pass workspaceRoot with it.',
  },

  // ------------------------------------------------------- markup pairs
  {
    kind: 'markup',
    variant: 'v2.1',
    attempt: 4,
    rule: 'A <button> takes phrasing content only.',
    bad: '<button type="button" class="cell-main" aria-label="Antigravity plan limits">\n  <div class="family-row" data-family="Gemini Models">...</div>\n</button>',
    good: '<button type="button" class="cell-main" aria-label="Antigravity plan limits. ...">\n  <span class="family-row" data-family="Gemini Models">...</span>\n</button>',
    lesson:
      'Inside a button, use span for every wrapper. A div, p, section, list or table inside a button makes the browser move it out of the button and break the control.',
  },
  {
    kind: 'markup',
    variant: 'v2.1',
    attempt: 4,
    rule: 'The accessible name carries the status; the tooltip adds detail.',
    bad: '<button class="cell-main" data-tip="Claude · 5 Hour ok (18%), Weekly ok (41%)." aria-label="Claude plan limits">',
    good: '<button class="cell-main" data-tip="Claude · 5 Hour ok (18%), Weekly ok (41%)." aria-label="Claude plan limits. 5 Hour ok, 18 percent. Weekly ok, 41 percent.">',
    lesson:
      'An aria-label replaces the inner text of the element for an accessibility API. If the status value lives only in the inner text or in data-tip, the label must repeat it.',
  },
  {
    kind: 'markup',
    variant: 'v2.1',
    attempt: 4,
    rule: 'An icon-only button needs a name.',
    bad: '<button type="button" class="disclose" aria-expanded="false" aria-controls="det-kimi" data-tip="Show every window">\n  <svg class="chev-ic" aria-hidden="true">...</svg>\n</button>',
    good: '<button type="button" class="disclose" aria-expanded="false" aria-controls="det-kimi" data-tip="Show every window" aria-label="Show every plan window for Kimi">\n  <svg class="chev-ic" aria-hidden="true">...</svg>\n</button>',
    lesson:
      'A button whose only content is an aria-hidden SVG is announced as "button" with no name. Give it an aria-label that names the action and its subject.',
  },

  // ------------------------------------------------------------ artifacts
  {
    kind: 'artifact',
    variant: 'v1',
    intern_file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v1.intern.html',
    final_file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v1.html',
    summary_of_changes:
      'One senior change, and it corrects a senior error rather than an intern error: all three :focus-visible rules changed from outline 2px solid var(--primary) to var(--base-content). Measured against the light surface base-100, anubis-light primary is 1.40:1, below the 3:1 that WCAG 1.4.11 requires for a focus indicator; base-content is 15.91:1. The design brief had specified primary, so the intern followed it correctly. Nothing else differs.',
    caveat:
      'v1.intern.html is the state AFTER the intern applied one round of senior feedback in attempt 1b. The pre-feedback state (39,055 bytes, with six undefined CSS classes, the in_review row rendered as "Run", and a focusable span inside a button) was not snapshotted and is recoverable only by replaying the transcript. From V2 onward a pre-feedback copy is kept.',
  },
  {
    kind: 'artifact',
    variant: 'v2',
    intern_file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.intern.html',
    final_file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.html',
    summary_of_changes:
      'One senior change: the closing HTML comment said "six task rows" where the file has five, and its own rendered header correctly says "5 tasks". Corrected to "five task rows". Nothing else differs. The intern had already applied the focus-ring token and the chunked-write method, so no other correction was needed.',
    caveat:
      'v2.intern.html is the state after one round of senior feedback. An intermediate snapshot taken during that round is kept as v2.intern.midfix.html: it is a PARTIALLY repaired state, not the original empty scaffold. The original 20,706-byte scaffold (inspector frame holding only "<!-- SECTIONS -->" and a script block holding only "/*SCRIPT*/") was not snapshotted before the resume began writing, and is recoverable only by replaying the transcript.',
  },
  {
    kind: 'artifact',
    variant: 'v3',
    intern_file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v3.intern.html',
    final_file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v3.html',
    summary_of_changes:
      'The intern delivered a 9,082-byte shell with three unfilled placeholders and an empty script block, and its fix round wrote nothing before it exhausted its context window. The senior wrote the final prototype from the same parts method the fix brief had prescribed: two new parts (parts-v3/03-css-new.html and parts-v3/06-limits.html) joined with eight parts cut from the finished V2, so the token block, the marks, the harness, the tooltip script and the whole Tasks section are byte-identical to V2. The final file also moves the concept onto the v2 data model: eleven chips for ten windows plus one no-window provider, family lines driven by the window group field, and a section disclosure listing every window with its reset and source. It passes the gate including the data-model checks.',
    caveat:
      'v3.intern.html is the genuine untouched first attempt: it was copied at completion and the fix round never wrote to it. Unlike V1 and V2, no senior edit was ever applied to the intern file.',
  },
  {
    kind: 'artifact',
    variant: 'v2.1',
    intern_file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.1.intern.html',
    final_file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v2.1.html',
    summary_of_changes:
      'Three senior changes, all accessibility or markup, none about data. (1) The two family rows inside the Antigravity cell button changed from div to span, because a button takes phrasing content only and a browser moves a div out of the button. (2) The six cell aria-labels now carry their window status, for example "Claude plan limits. 5 Hour ok, 18 percent. Weekly ok, 41 percent.", because an aria-label replaces the inner text and no percentage was announced before. (3) The six icon-only disclosure buttons received aria-label="Show every plan window for <provider>", because their only content is an aria-hidden SVG. The data is untouched: ten windows, two families, six providers and every state and tooltip come from the intern and match sample-data.v2.json exactly. Three further changes came from the screenshots, not from the markup: the cell content is left-aligned so the corner disclosure no longer sits on the right gauge, the Zed cell states "No source" where its gauges would be, and an open cell takes the whole grid row so a detail line does not wrap over six lines in a third of the sidebar.',
    caveat:
      'v2.1.intern.html is the genuine untouched first attempt, copied at lane completion with no fix round. It passed the gate as the gate stood at that moment. review.mjs then gained check 3b (every button has an accessible name) and check 4b (no flow content inside a button), which were written before the corrections were applied: the intern file now fails on exactly those two lines and v2.1.html passes.',
  },
  {
    kind: 'artifact',
    variant: 'v4',
    intern_file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v4.intern.html',
    final_file: '.ptah/specs/TASK_2026_2492_b6ba/prototypes/v4.html',
    summary_of_changes:
      'Six senior changes, two of them the intern\'s own faults. Intern faults: the four Antigravity rows carried the generic window keys five_hour and weekly instead of the other:cli-... keys the dataset holds, and the Zed row was labelled "All windows" where the data says there is no window at all. Brief faults, corrected in the final file: the fixed 44 px task-row height and its three-column line broke on the blocked row, which carries a fourth child, so the row drew over its neighbour; ten dashed segment outlines per not-confirmed bar read as noise and became one dashed track around the bar; and the 46 px window column could not hold the "No source" label the same brief prescribed. One more came from neither: a grid item keeps min-width auto, so the two task lines could not shrink and the age clipped at the panel edge. The accessibility of the intern file needed no correction at all: every row states provider, family, window, number and state in words, every icon-only button is named, and no div sits inside a button.',
    caveat:
      'v4.intern.html is the genuine untouched first attempt, copied at lane completion with no fix round. It passes the gate, including the two checks added after V2.1, which is why the remaining defects had to be found by eye in the screenshots.',
  },
];

const file = join(here, 'training-pairs.jsonl');
await writeFile(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(`wrote ${rows.length} rows to ${file}`);
