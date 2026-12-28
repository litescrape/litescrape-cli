import { isDeepStrictEqual } from 'node:util';

const blank = (text) => text.replace(/[^\r\n]/g, ' ');

/** The text with comments and trailing commas blanked out, so that every place in it stays the same. */
const plain = (text) =>
  text
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\r\n]*|\/\*[^]*?\*\//g, (all, string) => string ?? blank(all))
    .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (all, string) => string ?? ' ');

/** Reads JSON that may have comments and trailing commas. */
export const parse = (text) => JSON.parse(plain(text.replace(/^\uFEFF/, ' ')));

/** The places of the members of the object that opens at `open`. */
function members(text, open) {
  const found = [];
  let depth = 0;
  let member;
  for (const token of text.slice(open).matchAll(/"(?:\\.|[^"\\])*"|[{}[\]:,]|[^\s{}[\]:,"]+/g)) {
    const [word] = token;
    const start = open + token.index;
    if (word === '}' || word === ']') depth--;
    if (depth === 0 && start !== open) return found;
    if (depth === 1 && word !== ',') {
      if (!member) found.push((member = { key: JSON.parse(word), start }));
      else if (word !== ':') {
        member.value ??= start;
        member.end = start + word.length;
      }
    }
    if (depth === 1 && word === ',') member = undefined;
    if (word === '{' || word === '[') depth++;
  }
  throw new SyntaxError('The object does not end.');
}

/** Removes config[name][key] with its line and comma. The rest of the text is not touched. */
export function remove(text, name, key) {
  const expected = parse(text);
  delete expected[name][key];
  const clean = plain(text);
  const group = members(clean, clean.indexOf('{')).find((one) => one.key === name);
  const member = members(clean, group.value).find((one) => one.key === key);
  const comma = /^\s*,/.exec(text.slice(member.end));
  const lineStart = /(\r?\n)?[ \t]*$/.exec(text.slice(0, member.start))[0].length;
  let before = text.slice(0, member.start - lineStart);
  if (!comma) {
    // The last member: the comma that separated it from the one before goes too.
    const last = clean.slice(0, before.length).trimEnd().length - 1;
    if (clean[last] === ',') before = before.slice(0, last) + before.slice(last + 1);
  }
  const after = before + text.slice(member.end + (comma?.[0].length ?? 0));
  if (!isDeepStrictEqual(parse(after), expected)) throw new SyntaxError('This file cannot be edited safely.');
  return after;
}
