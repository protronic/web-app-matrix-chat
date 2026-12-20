/** A piece of a message text: plain text, or an address that shows as a link. */
export type TextPart = {type: 'text'; text: string} | {type: 'link'; text: string; href: string};

// An address starts at `http://` or `https://` that is not the tail of another
// word (`xhttp://…`, `view-source:https://…` stay text) and ends at white space
// or a character that can't be part of an address.
const candidate = /(?<![\w+.:-])https?:\/\/[^\s<>"'`]+/gi;

const closing: Record<string, string> = {')': '(', ']': '[', '}': '{'};

/** Punctuation after an address belongs to the sentence, not to the address. */
function trimEnd(address: string): string {
  let end = address.length;
  while (end > 0) {
    const last = address[end - 1];
    if ('.,;:!?…«»„“”‚‘’*_~|'.includes(last)) {
      end--;
    } else if (last in closing) {
      // A closing bracket stays if it has its opening one inside the address.
      const part = address.slice(0, end);
      if (part.split(closing[last]).length > part.split(last).length - 1) break;
      end--;
    } else {
      break;
    }
  }
  return address.slice(0, end);
}

/** The address as the browser understands it, null if it is no `http` or `https` address with a host. */
export function httpAddress(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return url.hostname === '' ? null : url.href;
}

/**
 * Splits a plain message text into text and links. Only `http` and `https`
 * addresses become links; everything else (`javascript:`, `data:`, `mailto:`,
 * HTML, …) stays text. Joining the `text` of all parts gives the input again.
 */
export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let position = 0;
  const pushText = (until: number) => {
    if (until > position) parts.push({type: 'text', text: text.slice(position, until)});
  };
  for (const match of text.matchAll(candidate)) {
    const address = trimEnd(match[0]);
    const href = httpAddress(address);
    if (href === null) continue;
    pushText(match.index);
    parts.push({type: 'link', text: address, href});
    position = match.index + address.length;
  }
  pushText(text.length);
  return parts;
}
