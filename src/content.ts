import sanitizeHtml from 'sanitize-html';

const WORLD_DOC = /^(JournalEntry\.[A-Za-z0-9]{16}(?:\.JournalEntryPage\.[A-Za-z0-9]{16})?|Actor\.[A-Za-z0-9]{16})$/;
const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const ABILITY: Record<string, string> = { str: 'Força', dex: 'Destreza', con: 'Constituição', int: 'Inteligência', wis: 'Sabedoria', cha: 'Carisma' };

/** `[[/save dex dc=15 format=long]]` → "CD 15 de Destreza"; `[[/damage 2d6 fire average=true]]` → "2d6 fire". */
function commandText(cmd: string, args: string): string {
  const words = args.trim().split(/\s+/);
  const opts = Object.fromEntries(words.filter((w) => /^[a-z]+=/i.test(w)).map((w) => [w.slice(0, w.indexOf('=')).toLowerCase(), w.slice(w.indexOf('=') + 1)]));
  const plain = words.filter((w) => !/^[a-z]+=/i.test(w));
  if (/^(save|check|skill|tool|concentration)$/i.test(cmd)) {
    const dc = opts.dc ?? plain.find((w) => /^\d+$/.test(w));
    const who = [opts.ability, opts.skill, ...plain].filter((w) => w && !/^\d+$/.test(w)).map((w) => ABILITY[w!.toLowerCase()] ?? w).join(' ');
    return [dc ? `CD ${dc}` : cmd.toLowerCase() === 'save' ? 'resistência' : 'teste', who ? `de ${who}` : ''].filter(Boolean).join(' ');
  }
  return [...plain, opts.type].filter(Boolean).join(' ');
}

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
      .replace(/\[\[\/([a-z]+) ([^\]]*)\]\](?:\{([^}]*)\})?/gi, (_m, cmd: string, a: string, b?: string) => escapeHtml(b ?? commandText(cmd, a)))
      .replace(/\[\[([^\]]*)\]\](?:\{([^}]*)\})?/g, (_m, a: string, b?: string) => escapeHtml(b ?? a))
      // @spell[Fireball|XPHB|rótulo] e parecidos, deixados por importadores de livros
      .replace(/@[a-z][A-Za-z]*\[((?:[^\[\]|]|\[[^\]]*\])+)(?:\|[^\]|]*)?(?:\|([^\]]*))?\](?:\{([^}]*)\})?/g, (_m, name: string, l?: string, b?: string) =>
        b || l || name.replace(/\s*\[[^\]]*\]/g, ''),
      )
  );
}

const emptySpan = (f: sanitizeHtml.IFrame) => f.tag === 'span' && !f.text.trim() && !f.mediaChildren.length;

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup',
    'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
    'a', 'img', 'span', 'div', 'section', 'figure', 'figcaption', 'code', 'pre', 'dl', 'dt', 'dd',
  ],
  allowedAttributes: { a: ['href'], img: ['src', 'alt'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'] },
  allowedClasses: { '*': ['readaloud', 'secret', 'revealed'] },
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
  exclusiveFilter: (frame) => emptySpan(frame),
};

/** Trechos marcados como secretos no Foundry (e não revelados). */
const isSecret = (cls = '') => /(^|\s)secret(\s|$)/.test(cls) && !/(^|\s)revealed(\s|$)/.test(cls);

/** `keepSecrets` só vale para documentos que apenas o mestre lê. */
export function cleanHtml(html: string | null | undefined, keepSecrets = false): string {
  if (!html) return '';
  const options = keepSecrets ? OPTIONS : {
    ...OPTIONS,
    exclusiveFilter: (f: sanitizeHtml.IFrame) => isSecret(f.attribs.class) || emptySpan(f),
  };
  return sanitizeHtml(convertEnrichers(html), options).trim();
}

export function plainText(html: string): string {
  return sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).replace(/\s+/g, ' ').trim();
}

/** Limpa recursivamente todo campo cujo nome termina em "Html". */
export function cleanDeep<T>(value: T, keepSecrets = false): T {
  if (Array.isArray(value)) return value.map((v) => cleanDeep(v, keepSecrets)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = k.endsWith('Html') && typeof v === 'string' ? cleanHtml(v, keepSecrets) : cleanDeep(v, keepSecrets);
    }
    return out as T;
  }
  return value;
}

/** Tira blocos secretos de um conteúdo já limpo, quando ele deixa de ser só do mestre. */
export function stripSecrets<T>(value: T): T {
  if (typeof value === 'string') {
    if (!/class="[^"]*secret/.test(value)) return value;
    return sanitizeHtml(value, { allowedTags: false, allowedAttributes: false, exclusiveFilter: (f) => isSecret(f.attribs.class) }) as T;
  }
  if (Array.isArray(value)) return value.map((v) => stripSecrets(v)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stripSecrets(v)])) as T;
  return value;
}
