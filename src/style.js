import { stripVTControlCharacters } from 'node:util';

// The blue of our logo, and a gray that reads well on light and on dark, as few colors as the terminal has.
const COLORS = {
  blue: { 24: '38;2;47;107;246', 8: '38;5;27', 4: '34' },
  gray: { 24: '38;2;120;130;150', 8: '38;5;244', 4: '2' },
  green: { 24: '38;2;22;160;96', 8: '38;5;35', 4: '32' },
  red: { 24: '38;2;220;60;60', 8: '38;5;167', 4: '31' },
};

/** Whether a person is looking at this stream, in a terminal that can do more than print lines. */
export const fancy = (stream) => Boolean(stream.isTTY) && process.env.TERM !== 'dumb';

/** Functions that color text for one stream. They change nothing in a file, a pipe or with NO_COLOR. */
export function paint(stream) {
  // 1, 4, 8 or 24 bits. Node reads NO_COLOR and TERM for this.
  const depth = fancy(stream) ? stream.getColorDepth() : 1;
  const wrap = (code, end) => (text) => (depth > 1 ? `\x1b[${code}m${text}\x1b[${end}m` : text);
  const colors = Object.entries(COLORS).map(([name, codes]) => [
    name,
    wrap(codes[depth], name === 'gray' ? '22;39' : 39),
  ]);
  return { ...Object.fromEntries(colors), bold: wrap(1, 22) };
}

/** A page or an answer could hold codes that control the terminal. Only line breaks and tabs are kept. */
export const harmless = (text) => stripVTControlCharacters(text).replace(/[^\P{Cc}\n\t]/gu, '');

/** Breaks lines between words, and indents all but the first. */
function fold(text, width, indent) {
  const lines = [''];
  let used = 0;
  for (const word of text.split(' ')) {
    const length = stripVTControlCharacters(word).length;
    if (used && used + 1 + length > width) {
      lines.push(' '.repeat(indent));
      used = indent;
    } else if (used) {
      lines[lines.length - 1] += ' ';
      used++;
    }
    lines[lines.length - 1] += word;
    used += length;
  }
  return lines.join('\n');
}

// How results look. Each takes the text and the colors, and is only used in a terminal.

/** Messages: links, our own commands and codes stand out. */
export const message = (text, { blue, bold, gray }) =>
  text
    .replace(/^- /gm, `${gray('•')} `)
    .replace(/https?:\/\/[^\s"'<>]*[^\s"'<>.,:)]/g, blue)
    .replace(/^(Next: |.*: )((?:npx )?litescrape .+)$/gm, (all, before, command) => before + blue(command))
    .replace(/^(Code: )(\S+)$/gm, (all, before, code) => before + bold(code));

export const good = (text, colors) => `${colors.green('✓')} ${message(text, colors)}`;

export const json = (text, { blue, gray }) =>
  text.replace(/("(?:\\.|[^"\\])*")(:)?|[{}[\],]/g, (all, string, colon) =>
    colon ? blue(string) + gray(colon) : string ? all : gray(all),
  );

/** What changed, as Git shows it. */
export const difference = (text, { green, red }) => text.replace(/^\+.*/gm, green).replace(/^-.*/gm, red);

/** Help: titles in bold, commands and options in blue. */
export const help = (text, { blue, bold, gray }) =>
  text
    .replace(/^Usage: (.*)$/m, (all, usage) => `${gray('Usage')}  ${bold(usage)}`)
    .replace(/^( +)(\S.*?)(?= {2,}\S)/gm, (all, space, name) => space + blue(name))
    .replace(/^\S.*:$/gm, bold);

export const table = (text, { green, gray }) =>
  text
    .replace(/^.*/, gray)
    .replace(/not installed|not added|(?<= )(?:no|yes|installed|added)(?= |,|$)/gm, (state) =>
      /^no/.test(state) ? gray(state) : green(state),
    );

/** Markdown for reading: without its marks, and a result with its title, address and text on lines of their own. */
export function markdown(text, { blue, bold, gray }, columns = 80) {
  const width = Math.min(columns, 100) - 1;
  const inline = (part) =>
    part
      .replace(/!?\[((?:\\.|[^\]\\])*)\]\((\S*?)\)/g, (all, title, url) =>
        title ? `${blue(title)} ${gray(url)}` : gray(url),
      )
      .replace(/<(https?:[^>\s]+)>/g, (all, url) => gray(url))
      .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, (all, strong) => bold(strong))
      .replace(/\\([\\`*_[\]()#+.!~|<>-])/g, '$1');
  let code = false;
  const lines = [];
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      code = !code;
      lines.push(gray(line));
      continue;
    }
    if (code || /^\s*\|/.test(line)) {
      lines.push(line);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      lines.push(gray('─'.repeat(width)));
      continue;
    }
    const heading = /^#{1,6}\s+(.*)/.exec(line);
    if (heading) {
      if (lines.at(-1)) lines.push('');
      lines.push(bold(blue(inline(heading[1]))));
      continue;
    }
    const [, mark = '', rest] = /^(\s*(?:[-*+]|\d+[.)])\s+)?(.*)$/.exec(line);
    const indent = mark.length;
    const bullet = gray(mark.replace(/[-*+]/, '•'));
    const found = mark && /^\[((?:\\.|[^\]\\])*)\]\((\S+?)\)(?: · )?(.*)$/.exec(rest);
    if (found) {
      const [, title, url, about] = found;
      const space = ' '.repeat(indent);
      lines.push(fold(bullet + bold(inline(title)), width, indent), space + blue(url));
      if (about) lines.push(space + fold(inline(about), width - indent, 0).replaceAll('\n', `\n${space}`));
      lines.push('');
    } else lines.push(fold(bullet + inline(rest), width, indent));
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}
