import sanitizeHtml from 'sanitize-html';

const WORLD_DOC = /^(JournalEntry\.[A-Za-z0-9]{16}(?:\.JournalEntryPage\.[A-Za-z0-9]{16})?|Actor\.[A-Za-z0-9]{16})$/;
const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Traduz a sintaxe de enriquecimento do Foundry (@UUID, @Embed, [[/r]] etc.) para HTML simples. */
export function convertEnrichers(html: string): string {
  return (
    html
      // @UUID[alvo#âncora]{rótulo} → link para o documento do mundo; outros alvos viram texto
      .replace(/@UUID\[([^\]#]+)(?:#[^\]]*)?\](?:\{([^}]*)\})?/g, (_m, target: string, label?: string) => {
        const text = escapeHtml(label ?? target.split('.').pop() ?? '');
        return WORLD_DOC.test(target) ? `<a href="/doc/${encodeURIComponent(target)}">${text}</a>` : `<span>${text}</span>`;
      })
      .replace(/@Embed\[[^\]]*\](?:\{[^}]*\})?/g, '')
      .replace(/@(?:Check|Damage|Attack|Save|Reference|Lookup|Item)\[([^\]]*)\](?:\{([^}]*)\})?/g, (_m, a: string, b?: string) =>
        escapeHtml(b ?? a.split(/[\s|]/)[0] ?? ''),
      )
      .replace(/&(?:amp;)?Reference\[([^\]]*)\](?:\{([^}]*)\})?/g, (_m, a: string, b?: string) => escapeHtml(b ?? a))
      // [[/r 1d6]]{rótulo} e [[1d6]]
      .replace(/\[\[\/[a-z]+ ([^\]]*)\]\](?:\{([^}]*)\})?/gi, (_m, a: string, b?: string) => escapeHtml(b ?? a))
      .replace(/\[\[([^\]]*)\]\](?:\{([^}]*)\})?/g, (_m, a: string, b?: string) => escapeHtml(b ?? a))
  );
}

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup',
    'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
    'a', 'img', 'span', 'div', 'section', 'figure', 'figcaption', 'code', 'pre', 'dl', 'dt', 'dd',
  ],
  allowedAttributes: { a: ['href'], img: ['src', 'alt'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'] },
  allowedSchemes: ['https'],
  allowedSchemesByTag: { img: [] },
  allowProtocolRelative: false,
  transformTags: {
    img: (_tag, attribs): sanitizeHtml.Tag => {
      const m = /^fvtt-img:([a-f0-9]{64})$/.exec(attribs.src ?? '');
      return m ? { tagName: 'img', attribs: { src: `/img/${m[1]}`, alt: attribs.alt ?? '' } } : { tagName: 'span', attribs: {} };
    },
    a: (_tag, attribs): sanitizeHtml.Tag => {
      const href = attribs.href ?? '';
      return /^\/doc\/[A-Za-z0-9.%]+$/.test(href) || /^https:\/\//.test(href)
        ? { tagName: 'a', attribs: { href } }
        : { tagName: 'span', attribs: {} };
    },
  },
  exclusiveFilter: (frame) => frame.tag === 'span' && !frame.text.trim() && !frame.mediaChildren.length,
};

export function cleanHtml(html: string | null | undefined): string {
  if (!html) return '';
  return sanitizeHtml(convertEnrichers(html), OPTIONS).trim();
}

export function plainText(html: string): string {
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).replace(/\s+/g, ' ').trim();
}

/** Limpa recursivamente todo campo cujo nome termina em "Html". */
export function cleanDeep<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cleanDeep) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = k.endsWith('Html') && typeof v === 'string' ? cleanHtml(v) : cleanDeep(v);
    }
    return out as T;
  }
  return value;
}
