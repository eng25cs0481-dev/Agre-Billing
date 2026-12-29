/**
 * Pure TypeScript, zero-dependency XML tree parser designed for TallyPrime exports.
 * Handles:
 *  - UTF-8 / UTF-16LE / UTF-16BE BOM decoding
 *  - TallyPrime's illegal XML 1.0 numeric control character refs (e.g. `&#4;`)
 *  - Standard XML entities (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&#N;`, `&#xH;`)
 *  - Self-closing tags, attributes, comments, CDATA sections
 */

export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlNode[];
}

function decodeWith(encoding: string, bytes: Uint8Array): string {
  const TD = (globalThis as unknown as { TextDecoder?: new (enc: string) => { decode(input: Uint8Array): string } }).TextDecoder;
  if (TD) return new TD(encoding).decode(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

export function decodeXmlBytes(input: string | Uint8Array): string {
  if (typeof input === 'string') {
    return input.replace(/^\uFEFF/, '');
  }
  if (input.length >= 2 && input[0] === 0xff && input[1] === 0xfe) {
    return decodeWith('utf-16le', input.subarray(2));
  }
  if (input.length >= 2 && input[0] === 0xfe && input[1] === 0xff) {
    return decodeWith('utf-16be', input.subarray(2));
  }
  return decodeWith('utf-8', input).replace(/^\uFEFF/, '');
}

function decodeEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return code >= 0x20 || code === 9 || code === 10 || code === 13 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = parseInt(dec, 10);
      return code >= 0x20 || code === 9 || code === 10 || code === 13 ? String.fromCodePoint(code) : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function stripIllegalControlChars(xml: string): string {
  // Remove raw ASCII control chars TallyPrime sometimes embeds (keep \t \n \r)
  return xml.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z0-9_.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    attrs[m[1].toUpperCase()] = decodeEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

export function parseXml(input: string | Uint8Array): XmlNode {
  const xml = stripIllegalControlChars(decodeXmlBytes(input));
  const root: XmlNode = { tag: '__ROOT__', attrs: {}, text: '', children: [] };
  const stack: XmlNode[] = [root];

  const tokenRe = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([A-Za-z0-9_.:-]+)\s*>|<([A-Za-z0-9_.:-]+)([\s\S]*?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(xml)) !== null) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) {
      top.text += m[1];
    } else if (m[2] !== undefined) {
      const closing = m[2].toUpperCase();
      // Pop until matching tag (tolerant to minor Tally quirks)
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === closing) {
          stack.length = i;
          break;
        }
      }
    } else if (m[3] !== undefined) {
      const node: XmlNode = {
        tag: m[3].toUpperCase(),
        attrs: parseAttributes(m[4] || ''),
        text: '',
        children: [],
      };
      top.children.push(node);
      if (m[5] !== '/') {
        stack.push(node);
      }
    } else if (m[6] !== undefined) {
      top.text += decodeEntities(m[6]);
    }
  }

  return root;
}

export function childText(node: XmlNode, tag: string): string | undefined {
  const upper = tag.toUpperCase();
  const child = node.children.find((c) => c.tag === upper);
  if (!child) return undefined;
  const trimmed = child.text.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function findAll(node: XmlNode, tag: string): XmlNode[] {
  const upper = tag.toUpperCase();
  const out: XmlNode[] = [];
  const walk = (cur: XmlNode) => {
    for (const ch of cur.children) {
      if (ch.tag === upper) out.push(ch);
      walk(ch);
    }
  };
  walk(node);
  return out;
}

export function childNodes(node: XmlNode, tag: string): XmlNode[] {
  const upper = tag.toUpperCase();
  return node.children.filter((c) => c.tag === upper);
}
