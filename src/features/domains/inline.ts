export type InlinePart = { kind: 'text' | 'code' | 'bold'; value: string };

function parseBold(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  const re = /\*\*([^*]+)\*\*/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    if (match.index > last) parts.push({ kind: 'text', value: text.slice(last, match.index) });
    parts.push({ kind: 'bold', value: match[1] });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ kind: 'text', value: text.slice(last) });
  return parts;
}

// Code spans are taken first, so a backtick value is never read as bold.
export function parseInline(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  const re = /`([^`]*)`/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    if (match.index > last) parts.push(...parseBold(text.slice(last, match.index)));
    parts.push({ kind: 'code', value: match[1] });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(...parseBold(text.slice(last)));
  return parts;
}

export function plainText(text: string): string {
  return parseInline(text).map((part) => part.value).join('');
}

/** Split on ". " before a capital letter. The full stop stays on the sentence it closes. */
export function sentences(text: string): string[] {
  const parts: string[] = [];
  const re = /\. (?=[A-Z])/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    parts.push(text.slice(last, match.index + 1));
    last = match.index + 2;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}
