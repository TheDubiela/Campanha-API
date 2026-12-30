/**
 * Exportar campanha (macro de script do Foundry VTT, sistema dnd5e).
 *
 * Gera um retrato do mundo e envia para a API. O que é de jogadores específicos e o que só o
 * mestre vê vão cifrados; só quem tem acesso no Foundry (ou a conta de mestre) abre no site.
 *
 * Como usar: crie uma macro do tipo "Script", cole este arquivo e execute como mestre.
 * Na primeira vez ela pede o endereço da API e o token de administrador, e guarda os dois
 * só neste navegador (localStorage), nunca no mundo.
 */
(async () => {
  if (!game.user.isGM) return ui.notifications.error('Só o mestre pode exportar a campanha.');

  // Conteúdo de livros pagos: os jogadores com acesso no Foundry leem depois de entrar,
  // mas nunca fica aberto para visitantes. Compara com o nome do diário e com as pastas dele.
  const SOMENTE_JOGADORES = [/^Heliana's Guide/i];
  // Nunca sai do Foundry, nem para jogadores.
  const NUNCA_ENVIAR = [];

  const OBSERVER = 2, OWNER = 3, INHERIT = -1;
  const STORE = 'campanha-grecia-export';
  const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}');

  const choice = await foundry.applications.api.DialogV2.wait({
    window: { title: 'Exportar campanha' },
    content: `
      <p>Envia o mundo para a API. Público para visitantes só o que está como Observador para todos; o resto vai cifrado.</p>
      <div class="form-group"><label>Endereço da API</label>
        <input name="api" type="url" value="${saved.api ?? ''}" placeholder="https://sua-api.onrender.com"></div>
      <div class="form-group"><label>Token de administrador</label>
        <input name="token" type="password" value="${saved.token ?? ''}"></div>`,
    buttons: [
      { action: 'send', label: 'Enviar', default: true, callback: (_e, b) => ({ mode: 'send', api: b.form.elements.api.value.trim(), token: b.form.elements.token.value.trim() }) },
      { action: 'invite', label: 'Convite da minha conta de mestre', callback: (_e, b) => ({ mode: 'invite', api: b.form.elements.api.value.trim(), token: b.form.elements.token.value.trim() }) },
      { action: 'preview', label: 'Só baixar o arquivo', callback: (_e, b) => ({ mode: 'preview', api: b.form.elements.api.value.trim(), token: b.form.elements.token.value.trim() }) },
    ],
    rejectClose: false,
  });
  if (!choice) return;
  localStorage.setItem(STORE, JSON.stringify({ api: choice.api, token: choice.token }));

  // Gera o link para criar a conta de mestre no site (os demais convites saem do painel do mestre).
  if (choice.mode === 'invite') {
    if (!choice.api || !choice.token) return ui.notifications.error('Preencha o endereço da API e o token.');
    const res = await fetch(`${choice.api.replace(/\/$/, '')}/v1/admin/invites`, {
      method: 'POST',
      headers: { authorization: `Bearer ${choice.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ foundryUserId: game.user.id }),
    }).catch((e) => ({ ok: false, json: async () => ({ error: String(e) }) }));
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return ui.notifications.error(`Não deu para gerar o convite: ${body.error ?? 'erro'}. Envie um retrato antes.`, { permanent: true });
    return foundry.applications.api.DialogV2.prompt({
      window: { title: 'Convite da conta de mestre' },
      content: `<p>Abra este link no celular para criar sua conta. Vale uma vez, por 7 dias.</p>
        <input type="text" readonly value="${body.url}" style="width:100%" onfocus="this.select()">`,
      ok: { label: 'Fechar' },
    });
  }

  const players = game.users.filter((u) => !u.isGM);
  const levelFor = (own, userId, parent) => {
    let lvl = userId !== null && own[userId] !== undefined ? own[userId] : (own.default ?? 0);
    if (lvl === INHERIT) lvl = parent ? levelFor(parent, userId) : 0;
    return lvl;
  };
  const folderPath = (doc) => {
    const out = [];
    for (let f = doc.folder; f; f = f.folder) out.unshift(f.name);
    return out;
  };
  const own = (doc) => foundry.utils.deepClone(doc._source.ownership ?? doc.ownership);
  const matches = (list, doc) => [doc.name, ...folderPath(doc)].some((n) => list.some((re) => re.test(n)));
  /** Tira o acesso de visitante e dá a cada jogador o nível que ele já tem no Foundry. */
  const playersOnly = (o, parent) => {
    const out = { default: 0 };
    for (const u of players) out[u.id] = Math.max(0, levelFor(o, u.id, parent));
    return out;
  };

  // ---------- imagens: reduz, converte para webp e identifica pelo sha256
  const images = new Map();
  const bytesToB64 = (buf) => {
    let s = '';
    const a = new Uint8Array(buf);
    for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000));
    return btoa(s);
  };
  async function addImage(src, maxSide = 1600) {
    if (!src || /^(data:|blob:)/.test(src) || /\.(svg|webm|mp4)$/i.test(src)) return null;
    try {
      const blob = await (await fetch(src)).blob();
      const bmp = await createImageBitmap(blob);
      const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
      const canvas = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale));
      canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const out = await (await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 })).arrayBuffer();
      const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', out))].map((b) => b.toString(16).padStart(2, '0')).join('');
      if (!images.has(id)) images.set(id, { id, mime: 'image/webp', data: bytesToB64(out) });
      return id;
    } catch (e) {
      console.warn('Exportar campanha: imagem ignorada', src, e);
      return null;
    }
  }
  async function withImages(html) {
    if (!html) return '';
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    for (const img of tpl.content.querySelectorAll('img')) {
      const id = await addImage(img.getAttribute('src'));
      if (id) img.setAttribute('src', `fvtt-img:${id}`);
      else img.remove();
    }
    return tpl.innerHTML;
  }

  // ---------- diários
  const journals = [];
  for (const j of game.journal) {
    if (matches(NUNCA_ENVIAR, j)) continue;
    const locked = matches(SOMENTE_JOGADORES, j);
    const rawJo = own(j);
    const jo = locked ? playersOnly(rawJo) : rawJo;
    const pages = [];
    for (const p of j.pages) {
      const po = locked ? playersOnly(own(p), rawJo) : own(p);
      const base = { id: p.uuid, name: p.name, sort: Math.round(p.sort ?? 0), ownership: po };
      if (p.type === 'text') pages.push({ ...base, type: 'text', html: await withImages(p.text?.content ?? '') });
      else if (p.type === 'image') {
        const image = await addImage(p.src);
        if (image) pages.push({ ...base, type: 'image', image, caption: p.image?.caption ?? '' });
      }
    }
    journals.push({ id: j.uuid, name: j.name, folderPath: folderPath(j), sort: Math.round(j.sort ?? 0), ownership: jo, pages });
  }

  // ---------- fichas (dnd5e)
  const html = (v) => (typeof v === 'string' ? v : '');
  function sheetOf(a) {
    const s = a.system;
    const cfg = CONFIG.DND5E;
    const label = (obj, k) => obj?.[k]?.label ?? obj?.[k] ?? k;
    const classes = a.items.filter((i) => i.type === 'class').map((c) => ({
      name: c.name, levels: c.system.levels, subclass: c.subclass?.name ?? null,
    }));
    const itemOut = (i) => ({
      name: i.name,
      type: i.type,
      quantity: i.system.quantity ?? null,
      equipped: i.system.equipped ?? null,
      uses: i.system.uses?.max ? `${i.system.uses.value ?? 0}/${i.system.uses.max}` : null,
      level: i.type === 'spell' ? i.system.level : null,
      descriptionHtml: html(i.system.description?.value),
    });
    const by = (types) => a.items.filter((i) => types.includes(i.type)).sort((x, y) => (x.sort ?? 0) - (y.sort ?? 0)).map(itemOut);
    return {
      level: s.details?.level ?? null,
      classes,
      species: a.items.find((i) => i.type === 'race')?.name ?? s.details?.race?.name ?? null,
      background: a.items.find((i) => i.type === 'background')?.name ?? null,
      alignment: s.details?.alignment ?? '',
      ac: s.attributes?.ac?.value ?? null,
      hp: { value: s.attributes?.hp?.value ?? null, max: s.attributes?.hp?.max ?? null, temp: s.attributes?.hp?.temp ?? 0 },
      speed: s.attributes?.movement?.walk ?? null,
      speedUnits: s.attributes?.movement?.units ?? 'ft',
      prof: s.attributes?.prof ?? null,
      initiative: s.attributes?.init?.total ?? null,
      abilities: Object.fromEntries(Object.entries(s.abilities ?? {}).map(([k, v]) => [k, {
        label: label(cfg.abilities, k), value: v.value, mod: v.mod, save: v.save?.value ?? v.save, proficient: !!v.proficient,
      }])),
      skills: Object.entries(s.skills ?? {}).map(([k, v]) => ({
        key: k, label: label(cfg.skills, k), total: v.total, proficient: v.value > 0,
      })),
      languages: [...(s.traits?.languages?.value ?? [])].map((k) => label(cfg.languages, k)),
      resistances: [...(s.traits?.dr?.value ?? [])].map((k) => label(cfg.damageTypes, k)),
      currency: s.currency ?? {},
      features: by(['feat', 'class', 'subclass', 'race', 'background']),
      weapons: by(['weapon']),
      inventory: by(['equipment', 'consumable', 'tool', 'loot', 'container']),
      spells: by(['spell']),
      biographyHtml: html(s.details?.biography?.value),
    };
  }
  const actors = [];
  for (const a of game.actors) {
    if (matches(NUNCA_ENVIAR, a)) continue;
    const ao = matches(SOMENTE_JOGADORES, a) ? playersOnly(own(a)) : own(a);
    const sheet = sheetOf(a);
    sheet.biographyHtml = await withImages(sheet.biographyHtml);
    actors.push({ id: a.uuid, name: a.name, type: a.type, folderPath: folderPath(a), ownership: ao, img: await addImage(a.img, 600) ?? undefined, sheet });
  }

  const snapshot = {
    version: 1,
    world: { title: game.world.title },
    exportedAt: new Date().toISOString(),
    users: game.users.map((u) => ({ id: u.id, name: u.name, isGM: u.isGM })),
    journals,
    actors,
    images: [...images.values()],
  };
  const resume = `${journals.length} diários, ${journals.reduce((n, j) => n + j.pages.length, 0)} páginas, ${actors.length} fichas, ${images.size} imagens`;
  const gz = await new Response(new Blob([JSON.stringify(snapshot)]).stream().pipeThrough(new CompressionStream('gzip'))).blob();

  if (choice.mode === 'preview') {
    const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 1)], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href: url, download: `retrato-${game.world.id}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return ui.notifications.info(`Retrato baixado: ${resume}.`);
  }
  if (!choice.api || !choice.token) return ui.notifications.error('Preencha o endereço da API e o token.');
  ui.notifications.info(`Enviando ${resume} (${(gz.size / 1048576).toFixed(1)} MB)...`);
  const res = await fetch(`${choice.api.replace(/\/$/, '')}/v1/admin/snapshot`, {
    method: 'POST',
    headers: { authorization: `Bearer ${choice.token}`, 'content-type': 'application/gzip' },
    body: gz,
  }).catch((e) => ({ ok: false, statusText: String(e), json: async () => ({}) }));
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return ui.notifications.error(`A API recusou o retrato: ${body.error ?? res.statusText} ${(body.issues ?? []).join('; ')}`, { permanent: true });
  const st = body.stats;
  ui.notifications.info(`Campanha publicada: ${st.public} públicos, ${st.restricted} restritos (${st.gmOnly} só do mestre), ${st.images} imagens.`, { permanent: true });
})();
