/**
 * Exportar campanha (macro de script do Foundry VTT, sistema dnd5e).
 *
 * Gera um retrato do mundo e envia para a API. O que é de jogadores específicos e o que só o
 * mestre vê vão cifrados; só quem tem acesso no Foundry (ou a conta de mestre) abre no site.
 *
 * Dá para enviar o mundo todo ou só as pastas marcadas; a última escolha fica lembrada.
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

  // ---------- seletor de pastas: cada caixa vale pelos itens que estão direto naquela pasta
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const groups = [
    { type: 'JournalEntry', title: 'Diários', docs: game.journal.contents },
    { type: 'Actor', title: 'Fichas', docs: game.actors.contents },
  ];
  const keyOf = (type, folder) => `${type}:${folder?.id ?? 'raiz'}`;
  // A escolha anterior fica marcada; pasta criada depois dela aparece desmarcada.
  const before = Array.isArray(saved.folders) ? new Set(saved.folders) : null;
  const box = (key, label, count, children = '') => `
    <li><div class="ec-line">${children ? '<button type="button" class="ec-abrir" aria-label="Abrir pasta">▸</button>' : '<span class="ec-vazio"></span>'}<label class="ec-row"><input type="checkbox" name="pasta" value="${key}" ${!before || before.has(key) ? 'checked' : ''}>
      <span>${esc(label)}</span><small>${count}</small></label></div>${children ? `<ul>${children}</ul>` : ''}</li>`;
  const inside = (type, docs, folder) =>
    docs.filter((d) => d.folder?.id === folder.id).length +
    game.folders.filter((f) => f.type === type && f.folder?.id === folder.id).reduce((n, f) => n + inside(type, docs, f), 0);
  const branch = (type, docs, parent) => game.folders
    .filter((f) => f.type === type && (f.folder?.id ?? null) === parent)
    .sort((x, y) => x.name.localeCompare(y.name, 'pt-BR', { numeric: true }))
    .map((f) => box(keyOf(type, f), f.name, inside(type, docs, f), branch(type, docs, f.id))).join('');
  const treeHtml = groups.map(({ type, title, docs }) => {
    const loose = docs.filter((d) => !d.folder).length;
    return `<div class="ec-group"><b>${title}</b><ul>${branch(type, docs, null)}${loose ? box(keyOf(type, null), 'Sem pasta', loose) : ''}</ul></div>`;
  }).join('');

  const read = (mode) => (_e, b) => ({
    mode,
    api: b.form.elements.api.value.trim(),
    token: b.form.elements.token.value.trim(),
    folders: [...b.form.querySelectorAll('input[name="pasta"]:checked')].map((i) => i.value),
    everything: !b.form.querySelector('input[name="pasta"]:not(:checked)'),
  });
  // O Foundry descarta <style> dentro do conteúdo do diálogo, por isso ele entra depois de aberto.
  const CSS = `
    .ec-tree { max-height: 320px; overflow: auto; border: 1px solid rgb(128 128 128 / .4); border-radius: 6px; padding: 8px 10px; }
    .ec-tree ul { list-style: none; margin: 0; padding: 0 0 0 24px; }
    .ec-tree .ec-group > ul { padding-left: 0; }
    .ec-tree .ec-group + .ec-group { margin-top: 12px; }
    .ec-tree li { margin: 0; padding: 0; list-style: none; }
    .ec-tree .ec-line { display: flex; align-items: center; gap: 4px; }
    .ec-tree .ec-row { display: flex; align-items: center; gap: 6px; flex: 1; cursor: pointer; line-height: 1.5; margin: 0; }
    .ec-tree .ec-row input { margin: 0; flex: none; width: 18px; height: 18px; }
    .ec-tree .ec-row small { opacity: .6; font-size: .85em; vertical-align: baseline; position: static; }
    .ec-tree .ec-abrir, .ec-tree .ec-vazio { width: 20px; min-width: 20px; height: 24px; min-height: 0; padding: 0; margin: 0; border: 0; background: none; box-shadow: none; cursor: pointer; line-height: 1; color: inherit; }
    .ec-tree li.ec-fechada > ul { display: none; }
    .ec-bar { display: flex; align-items: center; gap: 8px; margin: 10px 0 6px; }
    .ec-bar b { flex: 1; }
    .ec-bar button { width: auto; min-height: 0; height: 28px; padding: 0 12px; }
    .ec-status { font-size: .9em; opacity: .85; margin: 8px 0 0; min-height: 2.8em; }`;
  const wire = (_event, dialog) => {
    const root = dialog?.element ?? dialog;
    root.append(Object.assign(document.createElement('style'), { textContent: CSS }));
    for (const btn of root.querySelectorAll('.ec-abrir')) {
      const li = btn.closest('li');
      const show = (open) => { li.classList.toggle('ec-fechada', !open); btn.textContent = open ? '▾' : '▸'; };
      const marks = [...li.querySelectorAll('input[name="pasta"]')].map((i) => i.checked);
      show(marks.some((m) => m !== marks[0])); // só abre sozinha a pasta com escolha misturada
      btn.addEventListener('click', (e) => { e.preventDefault(); show(li.classList.contains('ec-fechada')); });
    }
    const boxes = [...root.querySelectorAll('input[name="pasta"]')];
    const refresh = () => {
      for (const i of boxes) {
        const kids = [...i.closest('li').querySelectorAll('ul input[name="pasta"]')];
        i.indeterminate = kids.length > 0 && kids.some((k) => k.checked !== i.checked);
      }
      const all = boxes.every((i) => i.checked);
      root.querySelector('.ec-status').textContent = all
        ? 'Tudo marcado: o site inteiro é refeito.'
        : 'Só as pastas marcadas são enviadas. O resto do site fica como está, mas permissões e itens apagados são atualizados em tudo.';
    };
    for (const i of boxes) i.addEventListener('change', () => {
      for (const k of i.closest('li').querySelectorAll('ul input[name="pasta"]')) k.checked = i.checked;
      refresh();
    });
    for (const btn of root.querySelectorAll('[data-marcar]')) btn.addEventListener('click', (e) => {
      e.preventDefault();
      for (const i of boxes) i.checked = btn.dataset.marcar === 'tudo';
      refresh();
    });
    refresh();
  };

  const choice = await foundry.applications.api.DialogV2.wait({
    window: { title: 'Exportar campanha' },
    position: { width: 520 },
    content: `
      <div class="form-group"><label>Endereço da API</label>
        <input name="api" type="url" value="${esc(saved.api ?? '')}" placeholder="https://sua-api.onrender.com"></div>
      <div class="form-group"><label>Token de administrador</label>
        <input name="token" type="password" value="${esc(saved.token ?? '')}"></div>
      <div class="ec-bar"><b>O que enviar</b><button type="button" data-marcar="tudo">Tudo</button><button type="button" data-marcar="nada">Nada</button></div>
      <div class="ec-tree">${treeHtml}</div>
      <p class="ec-status"></p>`,
    render: wire,
    buttons: [
      { action: 'send', label: 'Enviar', default: true, callback: read('send') },
      { action: 'invite', label: 'Convite da minha conta de mestre', callback: read('invite') },
      { action: 'preview', label: 'Só baixar o arquivo', callback: read('preview') },
    ],
    rejectClose: false,
  });
  if (!choice) return;
  localStorage.setItem(STORE, JSON.stringify({ api: choice.api, token: choice.token, folders: choice.everything ? undefined : choice.folders }));
  const partial = choice.everything === false;
  const chosen = new Set(choice.folders ?? []);
  const selected = (type, doc) => !partial || chosen.has(keyOf(type, doc.folder));
  if (choice.mode !== 'invite' && partial && !chosen.size) return ui.notifications.warn('Marque pelo menos uma pasta para enviar.');

  // Gera o link para criar a conta de mestre no site (os demais convites saem do painel do mestre).
  if (choice.mode === 'invite') {
    if (!choice.api || !choice.token) return ui.notifications.error('Preencha o endereço da API e o token.');
    const res = await fetch(`${choice.api.replace(/\/$/, '')}/v1/admin/invites`, {
      method: 'POST',
      headers: { authorization: `Bearer ${choice.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ foundryUserId: game.user.id }),
    }).catch((e) => ({ ok: false, json: async () => ({ error: String(e) }) }));
    const body = await res.json().catch(() => ({}));
    if (res.status === 400 && partial && (body.issues ?? []).some((i) => i.startsWith('version'))) {
    return ui.notifications.error('A API no ar ainda não aceita envio por pasta. Espere o Render publicar a versão nova; nada foi alterado.', { permanent: true });
  }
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

  // ---------- textos: o próprio Foundry resolve testes, danos e referências antes do envio
  const TE = foundry.applications.ux.TextEditor.implementation;
  async function rich(source, relativeTo) {
    if (!source) return '';
    let out = source;
    try {
      out = await TE.enrichHTML(source, { secrets: true, embeds: false, relativeTo, rollData: relativeTo?.getRollData?.() ?? {} });
    } catch (e) {
      console.warn('Exportar campanha: texto enviado sem tratamento', relativeTo?.name, e);
    }
    const tpl = document.createElement('template');
    tpl.innerHTML = out;
    // Botões e ícones só fazem sentido dentro do Foundry.
    for (const el of tpl.content.querySelectorAll('.enricher-action, button, i[class*="fa-"]')) el.remove();
    // Links do mundo voltam para @UUID, que a API transforma em link do site.
    for (const a of tpl.content.querySelectorAll('a[data-uuid]')) a.replaceWith(`@UUID[${a.dataset.uuid}]{${a.textContent.trim().replace(/[{}]/g, '')}}`);
    return tpl.innerHTML;
  }

  // ---------- diários
  const journals = [];
  const keep = []; // envio parcial: o que existe fora da seleção, só com a permissão
  for (const j of game.journal) {
    if (matches(NUNCA_ENVIAR, j)) continue;
    const locked = matches(SOMENTE_JOGADORES, j);
    const rawJo = own(j);
    const jo = locked ? playersOnly(rawJo) : rawJo;
    const pageOwn = (p) => (locked ? playersOnly(own(p), rawJo) : own(p));
    if (!selected('JournalEntry', j)) {
      keep.push({ id: j.uuid, ownership: jo }, ...j.pages.map((p) => ({ id: p.uuid, ownership: pageOwn(p) })));
      continue;
    }
    const pages = [];
    for (const p of j.pages) {
      const po = pageOwn(p);
      const base = { id: p.uuid, name: p.name, sort: Math.round(p.sort ?? 0), ownership: po };
      if (p.type === 'text') pages.push({ ...base, type: 'text', html: await withImages(await rich(p.text?.content ?? '', p)) });
      else if (p.type === 'image') {
        const image = await addImage(p.src);
        if (image) pages.push({ ...base, type: 'image', image, caption: p.image?.caption ?? '' });
      }
    }
    journals.push({ id: j.uuid, name: j.name, folderPath: folderPath(j), sort: Math.round(j.sort ?? 0), ownership: jo, pages });
  }

  // ---------- fichas (dnd5e)
  const html = (v) => (typeof v === 'string' ? v : '');
  async function sheetOf(a) {
    const s = a.system;
    const cfg = CONFIG.DND5E;
    const label = (obj, k) => {
      const v = obj?.[k];
      return typeof v === 'string' ? v : v?.label ?? v?.name ?? k;
    };
    const classes = a.items.filter((i) => i.type === 'class').map((c) => ({
      name: c.name, levels: c.system.levels, subclass: c.subclass?.name ?? null,
    }));
    /** Ataques, danos e testes de um item, já calculados com os bônus do personagem. */
    const actionsOf = (i) => (i.system.activities?.contents ?? []).map((x) => {
      const l = x.labels ?? {};
      const damage = (l.damages ?? []).map((d) => ({ formula: d.formula ?? '', type: d.damageType ?? null, label: d.label ?? '' })).filter((d) => d.formula);
      const abilities = x.save?.ability ? [...x.save.ability] : [];
      return {
        name: x.name, type: x.type,
        toHit: x.type === 'attack' ? l.toHit || null : null,
        save: x.type === 'save' && x.save?.dc?.value ? { dc: x.save.dc.value, abilities } : null,
        damage,
        activation: x.activation?.type || null,
        range: (i.type === 'weapon' && i.system.range?.long ? `${i.system.range.value}/${i.system.range.long} ${i.system.range.units || 'ft'}` : null) || l.range || (i.labels?.reach ?? '').replace(/^reach /, '') || null,
      };
    }).filter((x) => x.toHit || x.save || x.damage.length);
    const itemOut = async (i) => {
      // Item não identificado sai como os jogadores o veem no Foundry.
      const hidden = i.system.identified === false;
      const spell = i.type === 'spell';
      const L = i.labels ?? {};
      return {
        name: hidden ? i.system.unidentified?.name || i.name : i.name,
        type: i.type,
        quantity: i.system.quantity ?? null,
        equipped: i.system.equipped ?? null,
        uses: !hidden && i.system.uses?.max ? `${i.system.uses.value ?? 0}/${i.system.uses.max}` : null,
        recovery: hidden ? [] : (i.system.uses?.recovery ?? []).map((r) => r.period).filter(Boolean),
        level: spell ? i.system.level : null,
        actions: hidden ? [] : actionsOf(i),
        properties: hidden || spell ? [] : (L.properties ?? []).map((p) => p.label),
        spell: spell ? {
          school: i.system.school ?? null, components: L.components?.full ?? '', time: i.system.activation?.type ?? null,
          range: L.range ?? '', duration: L.duration ?? '', target: L.target ?? '',
          concentration: i.system.properties?.has('concentration') ?? false, ritual: i.system.properties?.has('ritual') ?? false,
          prepared: i.system.prepared ?? null,
        } : null,
        descriptionHtml: await rich(html(hidden ? i.system.unidentified?.description : i.system.description?.value), i),
      };
    };
    const by = (types) => Promise.all(a.items.filter((i) => types.includes(i.type)).sort((x, y) => (x.sort ?? 0) - (y.sort ?? 0)).map(itemOut));
    const keys = (t) => [...(s.traits?.[t]?.value ?? [])];
    const over0 = (o, list) => Object.fromEntries(list.filter((k) => o?.[k] > 0).map((k) => [k, o[k]]));
    const slots = Object.values(s.spells ?? {}).filter((x) => x.max > 0).map((x) => ({ level: x.level ?? 0, pact: x.type === 'pact', value: x.value, max: x.max }));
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
      resistanceKeys: keys('dr'),
      immunityKeys: keys('di'),
      vulnerabilityKeys: keys('dv'),
      conditionImmunities: keys('ci'),
      speeds: over0(s.attributes?.movement, ['walk', 'fly', 'swim', 'climb', 'burrow']),
      senses: over0(s.attributes?.senses, ['darkvision', 'blindsight', 'tremorsense', 'truesight']),
      passivePerception: s.skills?.prc?.passive ?? null,
      size: s.traits?.size ?? null,
      cr: a.type === 'npc' ? s.details?.cr ?? null : null,
      creatureType: a.type === 'npc' ? s.details?.type?.value ?? null : null,
      casting: a.items.some((i) => i.type === 'spell') && s.attributes?.spell?.dc
        ? { dc: s.attributes.spell.dc, attack: s.attributes.spell.attack ?? null } : null,
      slots,
      currency: s.currency ?? {},
      features: await by(['feat', 'class', 'subclass', 'race', 'background']),
      weapons: await by(['weapon']),
      inventory: await by(['equipment', 'consumable', 'tool', 'loot', 'container']),
      spells: await by(['spell']),
      biographyHtml: await rich(html(s.details?.biography?.value), a),
    };
  }
  const actors = [];
  for (const a of game.actors) {
    if (matches(NUNCA_ENVIAR, a)) continue;
    const ao = matches(SOMENTE_JOGADORES, a) ? playersOnly(own(a)) : own(a);
    if (!selected('Actor', a)) {
      keep.push({ id: a.uuid, ownership: ao });
      continue;
    }
    const sheet = await sheetOf(a);
    sheet.biographyHtml = await withImages(sheet.biographyHtml);
    actors.push({ id: a.uuid, name: a.name, type: a.type, folderPath: folderPath(a), ownership: ao, img: await addImage(a.img, 600) ?? undefined, sheet });
  }

  const snapshot = {
    version: partial ? 2 : 1,
    ...(partial ? { keep } : {}),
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
  if (res.status === 400 && partial && (body.issues ?? []).some((i) => i.startsWith('version'))) {
    return ui.notifications.error('A API no ar ainda não aceita envio por pasta. Espere o Render publicar a versão nova; nada foi alterado.', { permanent: true });
  }
  if (!res.ok) return ui.notifications.error(`A API recusou o retrato: ${body.error ?? res.statusText} ${(body.issues ?? []).join('; ')}`, { permanent: true });
  const st = body.stats;
  if (st.partial) {
    if (st.partial.missing) ui.notifications.warn(`${st.partial.missing} itens de outras pastas nunca foram enviados e não estão no site. Marque as pastas deles quando quiser incluir.`, { permanent: true });
    return ui.notifications.info(`Pastas publicadas: ${st.partial.journals} diários e ${st.partial.actors} fichas atualizados, ${st.partial.removed} itens apagados. O resto ficou como estava.`, { permanent: true });
  }
  ui.notifications.info(`Campanha publicada: ${st.public} públicos, ${st.restricted} restritos (${st.gmOnly} só do mestre), ${st.images} imagens.`, { permanent: true });
})();
