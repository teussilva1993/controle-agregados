/* Recebimento de materiais: o funcionário registra a viagem com fotos, o responsável confere e aprova,
   e o sincronizador do computador grava a viagem aprovada na planilha RELATORIO DIARIO. */
(() => {
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const limpa = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const pad = n => String(n).padStart(2, '0');
const dia = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hoje = () => dia(new Date());
const agora = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fdata = s => s ? s.split('-').reverse().join('/') : '';
const fmt = n => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const fmtCampo = n => fmt(n).replace(/\./g, '');
// aceita 49,42 · 49.42 · 1.234,5 · 1.234
function numero(s) {
  s = String(s ?? '').trim();
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

// ---------- listas ----------
const USINAS = { asfalto: 'KM 841 (Asfalto)', concreto: 'KM 825 (Concreto)' };
const FORN = { asfalto: ['Santa Helena', 'Transterra', 'Roma', 'Almeida mineraçao', 'betunel'],
  concreto: ['USI-KM 841', 'Santa Helena', 'Transterra', 'Roma', 'Almeida mineraçao', 'betunel'] };
const MAT = { asfalto: ['Pedrisco', 'Brita 1', 'Pó de Pedra', 'Areia', 'Cal/filer', 'CAP'],
  concreto: ['Cimento', 'Areia', 'Brita 1', 'Pedrisco', 'Aditivo 1', 'Aditivo 2'] };
const MOTIVOS = ['Foto da nota ilegível', 'Foto do caminhão sem placa', 'Peso errado', 'Material ou fornecedor errado', 'Motorista ou empresa errado'];
const OUTRO = 'Outro';
const FOTOS = [['fotoNota', 'Nota fiscal'], ['fotoCaminhao', 'Caminhão']];
const unidade = m => /^aditivo/.test(norm(m)) ? 'L' : 't';
const PESO_MIN = 5, PESO_MAX = 80; // toneladas em uma viagem; fora disso o app avisa
const DIAS_FUNC = 15;

let db, usuario = null, membro = false, dono = false, tela = 'inicio', aba = 'conferir';
let fontes = {}, lancamentos = [], equipe = [], cancelar = [], diaOuvido = '';
let passo = 0, v = null;                               // viagem sendo preenchida
let aberto = null, edicao = null, devolvendo = false;  // viagem aberta

// ---------- avisos sobre os dados ----------
function avisoPeso(q, material) {
  if (isNaN(q) || unidade(material) === 'L') return null;
  if (q > PESO_MAX) return { texto: 'Peso muito alto para uma viagem.', sugestao: [10, 100, 1000].map(x => q / x).find(x => x >= 10 && x <= PESO_MAX) };
  if (q < PESO_MIN && !/^cal/.test(norm(material))) return { texto: 'Peso muito baixo para uma viagem.' };
  return null;
}
const placaOk = p => /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(p);
const arrumaPlaca = s => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const codigo = s => norm(s).replace(/[^a-z0-9]/g, '').replace(/^0+/, '');
function repetida(d, id) {
  const outros = lancamentos.filter(x => x.id !== id && x.status !== 'devolvido');
  if (d.nf && outros.some(x => codigo(x.dados.nf) === codigo(d.nf) && norm(x.dados.fornecedor) === norm(d.fornecedor))) return 'Nota repetida';
  if (d.placa && outros.some(x => x.dados.data === d.data && x.dados.qtd === d.qtd && x.dados.placa === d.placa)) return 'Viagem repetida';
  return '';
}
function alertas(l) {
  const d = l.dados, r = [], rep = repetida(d, l.id);
  if (l.status === 'erro') r.push('Não entrou no relatório');
  if (d.semNota) r.push('Sem nota');
  if (rep) r.push(rep);
  if (avisoPeso(d.qtd, d.material)) r.push('Peso fora do comum');
  return r;
}

// ---------- rascunho: se o celular fechar o app ao abrir a câmera, nada se perde ----------
const chaveRasc = () => 'campo-rascunho-' + usuario.email;
function guardarRascunho() {
  try { if (passo) localStorage.setItem(chaveRasc(), JSON.stringify({ passo, v })); else localStorage.removeItem(chaveRasc()); }
  catch (e) { console.warn('Rascunho não guardado:', e.name); }
}
function lerRascunho() {
  try { const r = JSON.parse(localStorage.getItem(chaveRasc()) || 'null'); if (r && r.v) ({ passo, v } = r); } catch (e) { console.warn(e); }
}
const lerLista = k => { try { return JSON.parse(localStorage.getItem('campo-' + k) || '[]'); } catch { return []; } };
function lembrar(k, x) {
  const l = [x, ...lerLista(k).filter(y => norm(y) !== norm(x))].slice(0, 40);
  try { localStorage.setItem('campo-' + k, JSON.stringify(l)); } catch { /* sem espaço: só perde a sugestão */ }
}
const datalist = (id, lista) => `<datalist id="${id}">${lista.map(x => `<option value="${esc(x)}">`).join('')}</datalist>`;
function sugestoes(k) {
  const vistos = new Map();
  [...lerLista(k), ...lancamentos.map(l => l.dados[k])].forEach(x => { if (x && !vistos.has(norm(x))) vistos.set(norm(x), x); });
  return datalist('lista-' + k, [...vistos.values()]);
}

// ---------- desenho ----------
const paraConferir = () => lancamentos.filter(l => l.status === 'conferir' || l.status === 'erro');
function desenhar() {
  $('#sair').hidden = !usuario || passo > 0;
  $('#menu').hidden = !dono || passo > 0 || !!aberto;
  if (!usuario) {
    $('#tela').innerHTML = '<div class="card centro"><p>Entre com a conta Google autorizada para registrar as viagens.</p><button class="btn" data-a="entrar" type="button">Entrar com Google</button></div>';
    return;
  }
  if (!membro) {
    $('#tela').innerHTML = `<div class="card centro"><p><b>${esc(usuario.email)}</b> ainda não tem autorização.</p><p>Peça ao responsável para incluir este e-mail na aba Equipe.</p><button class="btn" data-a="tentar" type="button">Tentar de novo</button></div>`;
    return;
  }
  const n = paraConferir().length;
  const abas = { inicio: 'Início', ...(dono ? { conferir: 'Conferir', equipe: 'Equipe' } : {}) };
  $('#menu').innerHTML = Object.entries(abas).map(([k, t]) => `<button type="button" data-tela="${k}" ${k === tela ? 'aria-current="page"' : ''}>${t}${k === 'conferir' && n ? ` <span class="conta">${n}</span>` : ''}</button>`).join('');
  $('#tela').innerHTML = passo ? telaPasso() : aberto ? telaViagem() : { inicio: telaInicio, conferir: telaConferir, equipe: telaEquipe }[tela]();
  document.querySelectorAll('img[data-foto]').forEach(carregarImagem);
}
const ir = () => { desenhar(); scrollTo(0, 0); };

function situacao(l) {
  if (l.noCelular) return ['warn', 'Aguardando sinal'];
  const s = { conferir: ['warn', 'Em conferência'], devolvido: ['bad', 'Corrigir'], aprovado: ['ok', 'Aprovada'], gravado: ['ok', 'Aprovada'], erro: ['warn', 'Em conferência'] };
  if (dono) Object.assign(s, { devolvido: ['bad', 'Devolvida'], aprovado: ['warn', 'Aguardando computador'], gravado: ['ok', 'No relatório'], erro: ['bad', 'Não gravada'] });
  return s[l.status] || ['warn', l.status];
}
function linha(l, extra = '') {
  const d = l.dados, [c, t] = situacao(l);
  return `<button type="button" class="card lanc" data-abrir="${esc(l.id)}"><span><b>${esc(d.material)} · ${fmt(d.qtd)} ${unidade(d.material)}</b>
    <small>${esc([d.fornecedor, d.placa].filter(Boolean).join(' · '))}</small><small>${fdata(d.data)}${d.hora ? ', ' + esc(d.hora) : ''}${dono ? ' · ' + esc(l.criadoNome || l.criadoPor) : ''}</small>${extra}</span><span class="tag ${c}">${esc(t)}</span></button>`;
}
function telaInicio() {
  const minhas = lancamentos.filter(l => l.criadoPor === usuario.email);
  const corrigir = minhas.filter(l => l.status === 'devolvido'), outras = minhas.filter(l => l.status !== 'devolvido');
  return `<button type="button" class="btn grande" data-a="nova">Chegou viagem</button>
    ${corrigir.length ? '<h2>Para corrigir</h2>' + corrigir.map(l => linha(l, `<small class="motivo">${esc(l.mensagem)}</small>`)).join('') : ''}
    <h2>Minhas viagens</h2>${outras.map(l => linha(l)).join('') || '<p class="centro">As viagens que você enviar aparecem aqui.</p>'}`;
}
function telaConferir() {
  const fila = paraConferir().reverse(); // a mais antiga primeiro
  const seg = `<div class="seg">${[['conferir', `Para conferir (${fila.length})`], ['historico', 'Histórico']].map(([k, t]) => `<button type="button" data-aba="${k}" aria-pressed="${k === aba}">${t}</button>`).join('')}</div>`;
  const marca = l => alertas(l).map(a => `<span class="tag bad">${esc(a)}</span> `).join('');
  if (aba === 'conferir') return seg + (fila.map(l => linha(l, marca(l))).join('') || '<p class="centro">Nenhuma viagem esperando conferência.</p>') + (fila.length ? '<p class="nota">Só entra no relatório o que você aprovar.</p>' : '');
  return seg + (lancamentos.filter(l => !fila.includes(l)).map(l => linha(l)).join('') || '<p class="centro">As viagens conferidas aparecem aqui.</p>');
}
function telaEquipe() {
  return `<h2>Quem pode registrar viagens</h2><form class="card" id="formEquipe" novalidate><label>E-mail Google<input id="novoEmail" type="email" autocapitalize="none" autocomplete="off"></label><div id="erro" class="erro" role="alert" hidden></div><button class="btn" type="submit">Autorizar</button></form>
    ${equipe.map(e => `<div class="card lanc"><span class="quebra">${esc(e)}</span><button type="button" class="liso perigo" data-a="remover" data-id="${esc(e)}">Remover</button></div>`).join('') || '<p class="centro">Por enquanto, só você registra viagens.</p>'}`;
}

// ---------- registrar viagem, passo a passo ----------
const nova = () => ({ id: '', usina: lerLista('usina')[0] in USINAS ? lerLista('usina')[0] : '', data: hoje(), hora: agora(), material: '', outroMaterial: '', fornecedor: '', outroFornecedor: '',
  semNota: false, motivoSemNota: '', nf: '', qtd: '', motorista: '', empresa: '', placa: '', obs: '', fotoNota: '', fotoCaminhao: '' });
const botoes = (k, lista, atual) => `<div class="opcoes">${lista.map(([x, t]) => `<button type="button" data-op="${k}" data-v="${esc(x)}" aria-pressed="${x === atual}">${esc(t)}</button>`).join('')}</div>`;
const comOutro = l => [...l, OUTRO].map(x => [x, x]);
const entrada = (k, rot, val, extra = '') => `<label>${rot}<input data-k="${k}" autocomplete="off" value="${esc(val)}" ${extra}></label>`;
const matDe = x => x.material === OUTRO ? limpa(x.outroMaterial) : x.material;
const fornDe = x => x.fornecedor === OUTRO ? limpa(x.outroFornecedor) : x.fornecedor;

function dicaPeso(val, material, sug) {
  if (!String(val ?? '').trim()) return '';
  const n = numero(val); if (isNaN(n)) return '<span class="aviso ruim">Digite só o número. Exemplo: 47,28</span>';
  const a = avisoPeso(n, material);
  if (!a) return `= ${fmt(n)} ${unidade(material)}`;
  return `<span class="aviso">${a.texto}${a.sugestao ? ` Não seria ${fmt(a.sugestao)}?` : ' Confira na balança.'}</span>${sug && a.sugestao ? `<button type="button" class="liso" data-usar="${fmtCampo(a.sugestao)}">Usar ${fmt(a.sugestao)}</button>` : ''}`;
}
const dicaPlaca = p => p && !placaOk(p) ? '<span class="aviso">Confira a placa. Exemplo: ABC1D23</span>' : '';
// a foto nova está em v[q]; "@" quer dizer que continua a que já foi enviada
const miniatura = (id, q, rot, src) => `<button type="button" class="mini" data-ampliar aria-label="Ampliar: ${rot}"><img alt="${rot}" ${src === '@' ? `data-foto="${esc(id)}|${q}"` : `src="${src}"`}></button>`;
const caixaFoto = (q, rot) => `<div class="foto"><b>${rot}</b>${v[q] ? miniatura(v.id, q, rot, v[q]) : ''}
    <label class="camera ${v[q] ? 'outra' : ''}">${v[q] ? 'Tirar outra' : 'Tirar foto'}<input type="file" accept="image/*" capture="environment" data-camera="${q}" aria-label="${rot}: ${v[q] ? 'tirar outra foto' : 'tirar foto'}"></label></div>`;

const PASSOS = [null,
  ['O que chegou?', () => `<h3>Onde você está?</h3>${botoes('usina', Object.entries(USINAS), v.usina)}
    ${v.usina ? `<h3>Material</h3>${botoes('material', comOutro(MAT[v.usina]), v.material)}${v.material === OUTRO ? entrada('outroMaterial', 'Qual material?', v.outroMaterial, 'maxlength="60"') : ''}
    <h3>Fornecedor</h3>${botoes('fornecedor', comOutro(FORN[v.usina]), v.fornecedor)}${v.fornecedor === OUTRO ? entrada('outroFornecedor', 'Qual fornecedor?', v.outroFornecedor, 'maxlength="60"') : ''}` : ''}`],
  ['Tire as fotos', () => `${v.semNota ? '' : caixaFoto('fotoNota', 'Nota fiscal') + '<p class="nota">Dá para ler o número da nota? Se não, tire outra.</p>' + entrada('nf', 'Número da nota', v.nf, 'inputmode="numeric" maxlength="40"')}
    <label class="marca"><input type="checkbox" data-k="semNota" ${v.semNota ? 'checked' : ''}> Chegou sem nota fiscal</label>
    ${v.semNota ? entrada('motivoSemNota', 'Por que está sem nota?', v.motivoSemNota, 'maxlength="150"') : ''}
    ${caixaFoto('fotoCaminhao', 'Caminhão')}<p class="nota">A placa precisa aparecer na foto.</p>`],
  ['Peso e transporte', () => { const m = matDe(v);
    return `${entrada('qtd', unidade(m) === 'L' ? 'Quantidade recebida (litros)' : 'Peso líquido da balança (toneladas)', v.qtd, 'class="peso" inputmode="decimal"')}<div class="dica" id="dicaPeso">${dicaPeso(v.qtd, m, true)}</div>
    ${entrada('motorista', 'Nome do motorista', v.motorista, 'maxlength="60" autocapitalize="words" list="lista-motorista"')}${sugestoes('motorista')}
    ${entrada('empresa', 'Empresa que transportou', v.empresa, 'maxlength="60" autocapitalize="words" list="lista-empresa"')}${sugestoes('empresa')}
    ${entrada('placa', 'Placa do caminhão', v.placa, 'maxlength="8" autocapitalize="characters"')}<div class="dica" id="dicaPlaca">${dicaPlaca(v.placa)}</div>`; }],
  ['Está tudo certo?', () => { const d = montar(), a = avisoPeso(d.qtd, d.material);
    return `<div class="card resumo"><span>${esc(d.material)} · ${esc(d.fornecedor)}</span><strong>${fmt(d.qtd)} ${unidade(d.material)}</strong><span>${esc(USINAS[d.usina])}</span><span>${d.semNota ? 'Sem nota: ' + esc(d.motivoSemNota) : 'Nota ' + esc(d.nf)}</span></div>
    ${a ? `<p class="aviso">${a.texto} Confira antes de enviar.</p>` : ''}
    <div class="card resumo"><b>${esc(d.motorista)}</b><span>${esc(d.empresa)} · ${esc(d.placa)}</span></div>
    <div class="fotos">${FOTOS.filter(([q]) => d[q]).map(([q, r]) => miniatura(v.id, q, r, v[q])).join('')}</div>
    <div class="linha">${entrada('data', 'Data', v.data, `type="date" max="${hoje()}"`)}${entrada('hora', 'Hora', v.hora, 'type="time"')}</div>
    ${entrada('obs', 'Observação (se precisar)', v.obs, 'maxlength="200"')}`; }]];

function telaPasso() {
  const ult = passo === 4;
  return `<div class="progresso" aria-hidden="true">${[1, 2, 3, 4].map(i => `<i class="${i <= passo ? 'feito' : ''}"></i>`).join('')}</div>
    <p class="nota">Passo ${passo} de 4</p><h2>${PASSOS[passo][0]}</h2>${PASSOS[passo][1]()}
    <div id="erro" class="erro" role="alert" hidden></div>
    <button type="button" class="btn" data-a="${ult ? 'enviar' : 'continuar'}">${ult ? (v.id ? 'Enviar de novo' : 'Enviar viagem') : 'Continuar'}</button>
    <div class="linha rodape">${passo > 1 ? '<button type="button" class="liso" data-a="voltar">Voltar</button>' : '<span></span>'}<button type="button" class="liso perigo" data-a="cancelar">Cancelar</button></div>`;
}
function faltando(p) {
  if (p === 1) {
    if (!v.usina) return 'Escolha onde você está.';
    if (!matDe(v)) return v.material === OUTRO ? 'Escreva qual é o material.' : 'Escolha o material.';
    if (!fornDe(v)) return v.fornecedor === OUTRO ? 'Escreva qual é o fornecedor.' : 'Escolha o fornecedor.';
  } else if (p === 2) {
    if (v.semNota) { if (limpa(v.motivoSemNota).length < 3) return 'Escreva por que está sem nota.'; }
    else { if (!v.fotoNota) return 'Tire a foto da nota fiscal.'; if (!limpa(v.nf)) return 'Digite o número da nota.'; }
    if (!v.fotoCaminhao) return 'Tire a foto do caminhão.';
  } else if (p === 3) {
    const q = numero(v.qtd);
    if (isNaN(q) || q <= 0 || q >= 1e6) return 'Digite o peso com um número maior que zero. Exemplo: 47,28';
    if (limpa(v.motorista).length < 3) return 'Digite o nome do motorista.';
    if (limpa(v.empresa).length < 2) return 'Digite a empresa que transportou.';
    if (v.placa.length < 5) return 'Digite a placa do caminhão.';
  } else {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.data)) return 'Informe a data.';
    if (v.data > hoje()) return 'A data não pode ser no futuro.';
    if (!/^\d{2}:\d{2}/.test(v.hora)) return 'Informe a hora.';
  }
  return '';
}
const montar = () => ({ usina: v.usina, data: v.data, hora: v.hora.slice(0, 5), fornecedor: fornDe(v), material: matDe(v), qtd: numero(v.qtd), nf: v.semNota ? '' : limpa(v.nf), semNota: v.semNota,
  motivoSemNota: v.semNota ? limpa(v.motivoSemNota) : '', motorista: limpa(v.motorista), empresa: limpa(v.empresa), placa: v.placa, obs: limpa(v.obs), fotoNota: !v.semNota && !!v.fotoNota, fotoCaminhao: !!v.fotoCaminhao });

function enviar() {
  for (let p = 1; p <= 4; p++) { const f = faltando(p); if (f) { if (p !== passo) { passo = p; ir(); } return mostrarErro(f); } }
  const d = montar(), rep = repetida(d, v.id);
  if (rep && !confirm(`${rep}: você já enviou uma viagem com estes dados.\n\nEnviar mesmo assim?`)) return;
  const F = firebase.firestore.FieldValue, lote = db.batch();
  const ref = v.id ? db.collection('lancamentos').doc(v.id) : db.collection('lancamentos').doc();
  if (v.id) lote.update(ref, { dados: d, status: 'conferir', mensagem: '', reenviadoEm: F.serverTimestamp() });
  else lote.set(ref, { tipo: 'viagem', dados: d, status: 'conferir', mensagem: '', dia: hoje(), criadoPor: usuario.email, criadoNome: limpa(usuario.displayName || usuario.email).slice(0, 80), criadoEmLocal: new Date().toISOString(), criadoEm: F.serverTimestamp() });
  for (const [q] of FOTOS) if (d[q] && v[q] !== '@') {
    lote.set(db.collection('fotos').doc(`${ref.id}_${q}`), { lancamento: ref.id, qual: q, criadoPor: usuario.email, dia: hoje(), imagem: firebase.firestore.Blob.fromBase64String(v[q].split(',')[1]) });
    urls.delete(`${ref.id}|${q}`);
  }
  // sem "await": sem sinal, o Firestore guarda no celular e envia depois
  lote.commit().catch(e => recado('A viagem não foi enviada: ' + traduz(e)));
  lembrar('motorista', d.motorista); lembrar('empresa', d.empresa); lembrar('usina', d.usina);
  passo = 0; v = null; tela = 'inicio'; guardarRascunho(); ir();
  recado(navigator.onLine ? 'Viagem enviada para conferência.' : 'Sem sinal: a viagem ficou salva no celular e será enviada quando a internet voltar.');
}

// ---------- fotos ----------
const urls = new Map();
async function reduzir(arquivo) {
  const url = URL.createObjectURL(arquivo);
  try {
    const img = new Image(); img.src = url; await img.decode();
    for (const [lado, q] of [[1800, 0.72], [1600, 0.6], [1280, 0.55], [1000, 0.5]]) {
      const e = Math.min(1, lado / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * e); c.height = Math.round(img.naturalHeight * e);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      const s = c.toDataURL('image/jpeg', q);
      if (s.length < 560000) return s; // cerca de 420 KB
    }
    throw new Error('foto grande demais');
  } finally { URL.revokeObjectURL(url); }
}
async function carregarImagem(img) {
  const k = img.dataset.foto, [id, q] = k.split('|');
  try {
    if (!urls.has(k)) {
      const s = await db.collection('fotos').doc(`${id}_${q}`).get();
      if (!s.exists) throw new Error('sem foto');
      urls.set(k, URL.createObjectURL(new Blob([s.data().imagem.toUint8Array()], { type: 'image/jpeg' })));
    }
    img.src = urls.get(k);
  } catch (e) {
    const p = document.createElement('span'); p.className = 'semfoto';
    p.textContent = navigator.onLine ? 'Foto guardada só no computador' : 'Sem sinal para abrir a foto';
    img.closest('.mini').replaceWith(p);
  }
}
function ampliar(src) {
  const z = $('#zoom');
  z.innerHTML = `<p>Toque na foto para aproximar</p><div class="rolar"><img alt="Foto ampliada" src="${src}"></div><button type="button" class="btn" data-a="fecharZoom">Fechar</button>`;
  z.hidden = false; z.querySelector('button').focus();
}

// ---------- viagem aberta: conferência do responsável ou consulta de quem enviou ----------
function telaViagem() {
  const l = aberto, d = l.dados, meu = l.criadoPor === usuario.email;
  if (devolvendo) return `<h2>O que está errado?</h2><div class="opcoes uma">${MOTIVOS.map(m => `<button type="button" data-motivo="${esc(m)}" aria-pressed="false">${esc(m)}</button>`).join('')}</div>
    <label>Explicação para o funcionário<textarea id="motivo" rows="3" maxlength="300"></textarea></label><div id="erro" class="erro" role="alert" hidden></div>
    <button type="button" class="btn vermelho" data-a="confirmarDevolucao">Devolver</button><button type="button" class="liso meio" data-a="desistir">Voltar</button>`;
  const [c, t] = situacao(l);
  const fotos = `<div class="fotos">${FOTOS.map(([q, r]) => `<figure>${d[q] ? miniatura(l.id, q, r, '@') : '<span class="semfoto">Sem foto</span>'}<figcaption>${r}</figcaption></figure>`).join('')}</div>`;
  const topo = `<button type="button" class="liso volta" data-a="fechar">Voltar</button><div class="lanc"><h2>${esc(d.material)} · ${esc(d.fornecedor || 'sem fornecedor')}</h2><span class="tag ${c}">${esc(t)}</span></div><p class="nota">Enviada por ${esc(l.criadoNome || l.criadoPor)}</p>`;
  const erro = l.mensagem && ['erro', 'devolvido'].includes(l.status) ? `<p class="erro"><b>Motivo:</b> ${esc(l.mensagem)}</p>` : '';
  const podeApagar = dono ? !['gravado', 'aprovado'].includes(l.status) : meu && ['conferir', 'devolvido'].includes(l.status);
  const apagarBtn = podeApagar ? '<button type="button" class="liso perigo meio" data-a="apagar">Apagar viagem</button>' : '';
  if (dono && (l.status === 'conferir' || l.status === 'erro')) {
    const e = edicao, marcas = alertas(l).filter(a => l.status !== 'erro' || !/relatório/.test(a)).map(a => `<span class="tag bad">${esc(a)}</span> `).join('');
    return `${topo}${erro}${marcas ? `<p>${marcas}</p>` : ''}${fotos}
      <form id="formConferir" class="card" novalidate>${entrada('qtd', `${unidade(e.material) === 'L' ? 'Quantidade (litros)' : 'Peso da balança (toneladas)'}`, e.qtd, 'inputmode="decimal" class="peso"')}<div class="dica" id="dicaPeso">${dicaPeso(e.qtd, e.material, false)}</div>
      ${d.semNota ? `<p class="aviso">Sem nota: ${esc(d.motivoSemNota)}</p>` : ''}${entrada('nf', 'Número da nota', e.nf, 'maxlength="40"')}
      ${entrada('motorista', 'Motorista', e.motorista, 'maxlength="60"')}${entrada('empresa', 'Empresa que transportou', e.empresa, 'maxlength="60"')}${entrada('placa', 'Placa', e.placa, 'maxlength="8"')}
      ${entrada('material', 'Material', e.material, 'maxlength="60" list="lm"')}${datalist('lm', MAT[e.usina] || [])}
      ${entrada('fornecedor', 'Fornecedor', e.fornecedor, 'maxlength="60" list="lf"')}${datalist('lf', FORN[e.usina] || [])}
      <label>Usina<select data-k="usina">${Object.entries(USINAS).map(([k, r]) => `<option value="${k}" ${k === e.usina ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
      <div class="linha">${entrada('data', 'Data', e.data, `type="date" max="${hoje()}"`)}${entrada('hora', 'Hora', e.hora, 'type="time"')}</div>${entrada('obs', 'Observação', e.obs, 'maxlength="200"')}
      <div id="erro" class="erro" role="alert" hidden></div><button type="submit" class="btn verde">Aprovar e mandar ao relatório</button></form>
      <button type="button" class="btn contorno" data-a="devolver">Devolver ao funcionário</button>${apagarBtn}`;
  }
  const item = (r, x) => x ? `<dt>${r}</dt><dd>${esc(x)}</dd>` : '';
  return `${topo}${erro}${l.tipo === 'viagem' ? fotos : ''}<dl class="card">${item('Peso', `${fmt(d.qtd)} ${unidade(d.material)}`)}${item('Nota', d.semNota ? 'Sem nota: ' + d.motivoSemNota : d.nf)}${item('Motorista', d.motorista)}${item('Empresa', d.empresa || d.transporte)}${item('Placa', d.placa)}${item('Usina', USINAS[d.usina])}${item('Recebida em', fdata(d.data) + (d.hora ? ', ' + d.hora : ''))}${item('Observação', d.obs)}</dl>
    ${l.status === 'devolvido' && meu ? '<button type="button" class="btn" data-a="corrigir">Corrigir viagem</button>' : ''}
    ${dono && l.status === 'aprovado' ? '<button type="button" class="btn contorno" data-a="reabrir">Voltar para conferência</button>' : ''}${apagarBtn}
    ${dono && l.status === 'gravado' && l.tipo === 'viagem' ? '<p class="nota">Esta viagem já está no relatório. Para corrigir, altere direto na planilha RELATORIO DIARIO.</p>' : ''}`;
}
function abrir(id) {
  aberto = lancamentos.find(l => l.id === id); if (!aberto) return;
  const d = aberto.dados; devolvendo = false;
  edicao = { nf: '', motorista: '', empresa: '', placa: '', hora: '', obs: '', fornecedor: '', ...d, qtd: fmtCampo(d.qtd) };
  ir();
}
const fechar = () => { aberto = null; edicao = null; devolvendo = false; ir(); };
const mudar = (id, campos) => db.collection('lancamentos').doc(id).update(campos).catch(e => recado('Não foi salvo: ' + traduz(e)));
function aprovar() {
  const e = edicao, qtd = numero(e.qtd);
  const falta = isNaN(qtd) || qtd <= 0 || qtd >= 1e6 ? 'Confira o peso.' : !limpa(e.material) ? 'Informe o material.' : !/^\d{4}-\d{2}-\d{2}$/.test(e.data) || e.data > hoje() ? 'Confira a data.' : '';
  if (falta) return mostrarErro(falta);
  const d = { ...aberto.dados, usina: e.usina, data: e.data, hora: e.hora.slice(0, 5), qtd, placa: arrumaPlaca(e.placa) };
  for (const k of ['nf', 'motorista', 'empresa', 'material', 'fornecedor', 'obs']) d[k] = limpa(e[k]);
  if (d.nf) { d.semNota = false; d.motivoSemNota = ''; }
  const rep = repetida(d, aberto.id);
  if (rep && !confirm(`${rep}: já existe outra viagem com estes dados.\n\nAprovar mesmo assim?`)) return;
  mudar(aberto.id, { dados: d, status: 'aprovado', mensagem: '', aprovadoPor: usuario.email, aprovadoEm: firebase.firestore.FieldValue.serverTimestamp() });
  fechar(); recado('Aprovada. Entra no RELATORIO DIARIO quando o computador estiver ligado.');
}
function apagar() {
  if (!confirm('Apagar esta viagem e as fotos dela?\n\nNão dá para desfazer.')) return;
  const lote = db.batch();
  for (const [q] of FOTOS) if (aberto.dados[q]) lote.delete(db.collection('fotos').doc(`${aberto.id}_${q}`));
  lote.delete(db.collection('lancamentos').doc(aberto.id));
  lote.commit().catch(e => recado('Não foi apagada: ' + traduz(e))); fechar();
}
function corrigir() {
  const d = aberto.dados, m = MAT[d.usina].includes(d.material), f = FORN[d.usina].includes(d.fornecedor);
  v = { ...nova(), ...d, id: aberto.id, qtd: fmtCampo(d.qtd), material: m ? d.material : OUTRO, outroMaterial: m ? '' : d.material, fornecedor: f ? d.fornecedor : OUTRO, outroFornecedor: f ? '' : d.fornecedor,
    fotoNota: d.fotoNota ? '@' : '', fotoCaminhao: d.fotoCaminhao ? '@' : '' };
  // abre direto na parte que o responsável apontou
  passo = /foto|nota/i.test(aberto.mensagem) ? 2 : /material|fornecedor/i.test(aberto.mensagem) ? 1 : 3;
  aberto = null; guardarRascunho(); ir();
}

// ---------- avisos na tela ----------
const traduz = e => e.code === 'permission-denied' ? 'sem autorização para isso.' : (e.message || e);
function mostrarErro(m) { const e = $('#erro'); e.textContent = m; e.hidden = false; e.scrollIntoView({ block: 'center' }); }
let tempo;
function recado(m) { const r = $('#recado'); r.textContent = m; r.hidden = false; clearTimeout(tempo); tempo = setTimeout(() => { r.hidden = true; }, 6000); }
function rede() { $('#rede').textContent = navigator.onLine ? 'Com internet' : 'Sem internet: as viagens ficam salvas no celular'; }

// ---------- eventos ----------
document.addEventListener('input', e => {
  const k = e.target.dataset.k, alvo = passo ? v : edicao; if (!k || !alvo) return;
  if (k === 'placa') e.target.value = arrumaPlaca(e.target.value);
  alvo[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
  if ($('#erro')) $('#erro').hidden = true;
  if (k === 'qtd' && $('#dicaPeso')) $('#dicaPeso').innerHTML = dicaPeso(alvo.qtd, passo ? matDe(v) : alvo.material, !!passo);
  if (k === 'placa' && $('#dicaPlaca')) $('#dicaPlaca').innerHTML = dicaPlaca(alvo.placa);
  if (k === 'semNota') desenhar();
  if (passo) guardarRascunho();
});
document.addEventListener('change', async e => {
  const q = e.target.dataset.camera; if (!q || !e.target.files[0]) return;
  const viagem = v;
  try { const s = await reduzir(e.target.files[0]); if (v !== viagem) return; v[q] = s; guardarRascunho(); desenhar(); }
  catch (x) { console.error(x); mostrarErro('Não foi possível usar esta foto. Tire outra.'); }
});
document.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id === 'formConferir') return aprovar();
  if (e.target.id !== 'formEquipe') return;
  const email = $('#novoEmail').value.trim().toLowerCase();
  if (!/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(email)) return mostrarErro('Digite um e-mail válido.');
  db.collection('equipe').doc(email).set({ em: firebase.firestore.FieldValue.serverTimestamp() }).then(() => recado('Autorizado: ' + email), x => recado('Não foi possível: ' + traduz(x)));
});
const ACOES = {
  entrar: () => firebase.auth().signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(x => recado('Não foi possível entrar: ' + traduz(x))),
  tentar: () => autorizar(),
  nova: () => { v = nova(); passo = 1; ir(); },
  continuar: () => { const f = faltando(passo); if (f) return mostrarErro(f); passo++; guardarRascunho(); ir(); },
  voltar: () => { passo--; guardarRascunho(); ir(); },
  cancelar: () => { if ((v.material || v.fotoCaminhao || v.fotoNota) && !confirm('Cancelar e perder o que foi preenchido?')) return; passo = 0; v = null; guardarRascunho(); ir(); },
  enviar, corrigir, apagar, fechar,
  devolver: () => { devolvendo = true; ir(); },
  desistir: () => { devolvendo = false; ir(); },
  confirmarDevolucao: () => {
    const m = limpa($('#motivo').value); if (m.length < 3) return mostrarErro('Escolha ou escreva o motivo.');
    mudar(aberto.id, { status: 'devolvido', mensagem: m }); fechar(); recado('Devolvida ao funcionário.');
  },
  reabrir: () => { mudar(aberto.id, { status: 'conferir', mensagem: '' }); fechar(); },
  fecharZoom: () => { $('#zoom').hidden = true; $('#zoom').innerHTML = ''; },
  remover: b => { if (confirm(`Tirar a autorização de ${b.dataset.id}?`)) db.collection('equipe').doc(b.dataset.id).delete().catch(x => recado('Não foi possível: ' + traduz(x))); }
};
document.addEventListener('click', e => {
  const z = e.target.closest('#zoom .rolar'); if (z) { z.classList.toggle('perto'); return; }
  const b = e.target.closest('button'); if (!b) return;
  const s = b.dataset;
  if (b.id === 'sair') return void firebase.auth().signOut();
  if (s.tela) { tela = s.tela; ir(); }
  else if (s.aba) { aba = s.aba; ir(); }
  else if (s.abrir) abrir(s.abrir);
  else if (s.op) {
    if (s.op === 'usina' && v.usina !== s.v) Object.assign(v, { material: '', fornecedor: '' });
    v[s.op] = s.v; guardarRascunho(); desenhar();
  }
  else if (s.usar) { v.qtd = s.usar; guardarRascunho(); desenhar(); }
  else if (s.motivo) { document.querySelectorAll('[data-motivo]').forEach(x => x.setAttribute('aria-pressed', x === b)); $('#motivo').value = s.motivo; }
  else if ('ampliar' in s) { const i = b.querySelector('img'); if (i && i.src) ampliar(i.src); }
  else if (s.a && ACOES[s.a]) ACOES[s.a](b);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#zoom').hidden) ACOES.fecharZoom(); });
addEventListener('online', rede); addEventListener('offline', rede);
document.addEventListener('visibilitychange', () => { if (!document.hidden && membro && diaOuvido !== hoje()) ouvir(); });

// ---------- acesso e dados ----------
const CHAVE = 'campo-acesso';
async function autorizar() {
  const eu = usuario, guardado = JSON.parse(localStorage.getItem(CHAVE) || 'null');
  let acesso;
  try {
    // só o dono consegue listar a equipe; os demais só enxergam o próprio cadastro
    await db.collection('equipe').get({ source: 'server' }); acesso = { dono: true, membro: true };
  } catch (e1) {
    try { acesso = { dono: false, membro: (await db.collection('equipe').doc(eu.email.toLowerCase()).get({ source: 'server' })).exists }; }
    catch (e2) { acesso = e2.code !== 'permission-denied' && guardado && guardado.email === eu.email ? guardado : { dono: false, membro: false }; } // sem sinal: vale o último acesso
  }
  if (usuario !== eu) return;
  ({ dono, membro } = acesso);
  localStorage.setItem(CHAVE, JSON.stringify({ email: eu.email, dono, membro }));
  if (dono) tela = 'conferir';
  if (membro) { lerRascunho(); ouvir(); } else parar();
  desenhar();
}
function parar() { cancelar.forEach(f => f()); cancelar = []; fontes = {}; }
function ouvir() {
  parar(); diaOuvido = hoje();
  const falha = e => console.error(e);
  const juntar = (nome, consulta) => cancelar.push(consulta.onSnapshot({ includeMetadataChanges: true }, s => {
    fontes[nome] = s.docs.map(d => ({ id: d.id, noCelular: d.metadata.hasPendingWrites, ...d.data() }));
    const m = new Map(); Object.values(fontes).flat().forEach(l => m.set(l.id, l));
    lancamentos = [...m.values()].sort((a, b) => a.criadoEmLocal < b.criadoEmLocal ? 1 : -1);
    if (dono && 'setAppBadge' in navigator) navigator.setAppBadge(paraConferir().length).catch(() => {});
    if (!passo && !aberto && tela !== 'equipe') desenhar(); // não redesenha por cima do que está sendo digitado
  }, falha));
  const c = db.collection('lancamentos');
  if (dono) {
    juntar('abertos', c.where('status', 'in', ['conferir', 'erro', 'aprovado', 'devolvido']));
    juntar('ultimos', c.orderBy('criadoEmLocal', 'desc').limit(80));
    cancelar.push(db.collection('equipe').onSnapshot(s => { equipe = s.docs.map(d => d.id).sort(); if (tela === 'equipe' && !passo && !aberto) desenhar(); }, falha));
  } else {
    // cada funcionário só enxerga as próprias viagens
    const dias = Array.from({ length: DIAS_FUNC }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - i); return dia(d); });
    juntar('meus', c.where('criadoPor', '==', usuario.email).where('dia', 'in', dias));
    juntar('devolvidos', c.where('criadoPor', '==', usuario.email).where('status', '==', 'devolvido'));
  }
}

rede();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.error(e));
if (!window.firebase) { $('#tela').innerHTML = '<p class="centro">Abra o app uma vez com internet para ele ficar salvo no celular.</p>'; return; }
firebase.initializeApp(window.FB_CONFIG);
db = firebase.firestore();
db.enablePersistence({ synchronizeTabs: true }).catch(e => console.warn('Sem armazenamento offline:', e.code));
firebase.auth().onAuthStateChanged(u => {
  usuario = u; membro = dono = false; tela = 'inicio'; lancamentos = []; equipe = []; passo = 0; v = null; aberto = null;
  parar();
  if (u) { $('#tela').innerHTML = '<p class="centro">Verificando acesso…</p>'; $('#sair').hidden = false; autorizar(); } else desenhar();
});
})();
