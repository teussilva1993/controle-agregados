/* Recebimento de materiais em campo: grava em "lancamentos" no Firestore. O sincronizador do computador passa cada um para a planilha. */
(() => {
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const pad = n => String(n).padStart(2, '0');
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const fdata = s => s ? s.split('-').reverse().join('/') : '';
const fmt = (n, d = 3) => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: d });
// aceita 49,42 · 49.42 · 1.234,5 · 1.234
function numero(s) {
  s = String(s ?? '').trim();
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

// ---------- listas (as mesmas da planilha) ----------
const USINAS = { asfalto: 'KM 841 (Asfalto)', concreto: 'KM 825 (Concreto)' };
const FORN = { asfalto: ['Santa Helena', 'Transterra', 'Roma', 'Almeida mineraçao', 'betunel'],
  concreto: ['USI-KM 841', 'Santa Helena', 'Transterra', 'Roma', 'Almeida mineraçao', 'betunel'] };
const MAT = { asfalto: ['Pedrisco', 'Brita 1', 'Pó de Pedra', 'Areia', 'Cal/filer', 'CAP'],
  concreto: ['Cimento', 'Areia', 'Brita 1', 'Pedrisco', 'Aditivo 1', 'Aditivo 2'] };
const unidade = m => /^aditivo/.test(norm(m)) ? 'L' : 't';
let db, usuario = null, membro = false, dono = false, tela = 'lancar';
let lancamentos = [], equipe = [], cancelar = [];
const vazio = () => ({ usina: 'asfalto', data: hoje(), fornecedor: '', material: '', nf: '', transporte: '', qtd: '', obs: '' });
let form = vazio();

// ---------- telas ----------
const opc = (lista, v, vazio = 'Escolha…') => `<option value="">${vazio}</option>` + lista.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
const campoNum = (k, rot, un, v, extra = '') => `<label>${rot}<input data-k="${k}" data-un="${un}" inputmode="decimal" autocomplete="off" value="${esc(v)}" ${extra}><span class="dica">${dica(v, un)}</span></label>`;
const dica = (v, un) => { if (String(v ?? '').trim() === '') return ''; const n = numero(v); return isNaN(n) ? 'Número inválido' : `= ${fmt(n)} ${un}`; };

function desenhar() {
  $('#sair').hidden = !usuario;
  $('#menu').hidden = !membro;
  if (!usuario) {
    $('#tela').innerHTML = '<div class="card centro"><p>Entre com a conta Google autorizada para lançar os dados da obra.</p><button class="btn" data-a="entrar" type="button">Entrar com Google</button></div>';
    return;
  }
  if (!membro) {
    $('#tela').innerHTML = `<div class="card centro"><p><b>${esc(usuario.email)}</b> ainda não tem autorização para lançar.</p><p>Peça ao responsável para incluir este e-mail na aba Equipe.</p><button class="btn" data-a="tentar" type="button">Tentar de novo</button></div>`;
    return;
  }
  const abas = { lancar: 'Lançar', enviados: 'Enviados', ...(dono ? { equipe: 'Equipe' } : {}) };
  $('#menu').innerHTML = Object.entries(abas).map(([k, t]) => `<button type="button" data-tela="${k}" ${k === tela ? 'aria-current="page"' : ''}>${t}</button>`).join('');
  $('#tela').innerHTML = { lancar: telaLancar, enviados: telaEnviados, equipe: telaEquipe }[tela]();
}

function telaLancar() {
  const f = form;
  const usina = `<div class="seg">${Object.entries(USINAS).map(([k, t]) => `<button type="button" data-usina="${k}" aria-pressed="${k === f.usina}">${t}</button>`).join('')}</div>`;
  const data = `<label>Data do recebimento<input type="date" data-k="data" max="${hoje()}" value="${esc(f.data)}"></label>`;
  return `<h2>Material recebido</h2><form class="card" id="form" novalidate>${usina}${data}${campos(f)}<div id="erro" class="erro" role="alert" hidden></div><button class="btn" type="submit">Enviar lançamento</button></form>`;
}
function campos(f) {
  const un = f.material ? unidade(f.material) : 't';
  return `<label>Fornecedor<select data-k="fornecedor">${opc(FORN[f.usina], f.fornecedor)}</select></label>
    <label>Material<select data-k="material" data-redesenha>${opc(MAT[f.usina], f.material)}</select></label>
    ${campoNum('qtd', `Quantidade (${un === 't' ? 'toneladas' : 'litros'})`, un, f.qtd)}
    ${f.usina === 'asfalto' ? `<label>Nota fiscal<input data-k="nf" maxlength="40" value="${esc(f.nf)}"></label>` : ''}
    <label>Transporte<input data-k="transporte" maxlength="60" value="${esc(f.transporte)}"></label>
    <label>Observação<input data-k="obs" maxlength="200" value="${esc(f.obs)}"></label>`;
}
function resumo(l) {
  const d = l.dados;
  return [`${d.material} · ${fmt(d.qtd)} ${unidade(d.material)}`, d.fornecedor];
}
function situacao(l) {
  if (l.noCelular) return ['warn', 'No celular, sem sinal'];
  return { pendente: ['warn', 'Aguardando planilha'], gravado: ['ok', 'Na planilha'], erro: ['bad', 'Recusado'] }[l.status] || ['warn', l.status];
}
function telaEnviados() {
  if (!lancamentos.length) return '<p class="centro">Nenhum lançamento enviado ainda.</p>';
  return '<h2>Últimos lançamentos</h2>' + lancamentos.map(l => {
    const [a, b] = resumo(l), [c, t] = situacao(l);
    const pode = l.status !== 'gravado' && (dono || l.criadoPor === usuario.email);
    return `<div class="card"><div class="lanc"><div><b>${esc(a)}</b><small>${esc(b)}</small><small>${fdata(l.dados.data)} · ${esc(USINAS[l.dados.usina])}</small><small>${esc(l.criadoPor)}</small></div><span class="tag ${c}">${esc(t)}</span></div>
      ${l.status === 'erro' ? `<p class="erro">${esc(l.mensagem || 'A planilha não aceitou este lançamento.')}</p>` : ''}
      ${pode ? `<button type="button" class="liso perigo" data-a="apagar" data-id="${esc(l.id)}">Apagar</button>` : ''}</div>`;
  }).join('') + '<p class="nota">Depois que entra na planilha, a correção é feita direto na planilha.</p>';
}
function telaEquipe() {
  return `<h2>Quem pode lançar</h2><form class="card" id="formEquipe" novalidate><label>E-mail Google<input id="novoEmail" type="email" autocapitalize="none" autocomplete="off"></label><div id="erro" class="erro" role="alert" hidden></div><button class="btn" type="submit">Autorizar</button></form>
    ${equipe.map(e => `<div class="card lanc"><span style="overflow-wrap:anywhere">${esc(e)}</span><button type="button" class="liso perigo" data-a="remover" data-id="${esc(e)}">Remover</button></div>`).join('') || '<p class="centro">Por enquanto, só você lança.</p>'}`;
}

// ---------- validar e enviar ----------
function montar() {
  const f = form, falta = m => { throw new Error(m); };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.data)) falta('Informe a data.');
  if (f.data > hoje()) falta('A data não pode ser no futuro.');
  if (!f.fornecedor && !/^(cimento|cal|aditivo)/.test(norm(f.material))) falta('Escolha o fornecedor.');
  if (!f.material) falta('Escolha o material.');
  const qtd = numero(f.qtd);
  if (isNaN(qtd) || qtd <= 0) falta('Informe a quantidade com um número maior que zero.');
  return { tipo: 'entrada', dados: { usina: f.usina, data: f.data, fornecedor: f.fornecedor, material: f.material, nf: f.usina === 'asfalto' ? f.nf.trim() : '', transporte: f.transporte.trim(), qtd, obs: f.obs.trim() } };
}
function confirmar(l) {
  const chave = x => JSON.stringify([x.dados.usina, x.dados.data, x.dados.fornecedor, x.dados.material, x.dados.qtd]);
  return !lancamentos.some(x => x.status !== 'erro' && chave(x) === chave(l)) || confirm('Já existe um lançamento igual a este.\n\nEnviar mesmo assim?');
}
function enviar() {
  let l;
  try { l = montar(); } catch (e) { mostrarErro(e.message); return; }
  if (!confirmar(l)) return;
  // sem "await": sem sinal, o Firestore guarda no celular e envia depois
  db.collection('lancamentos').add({ ...l, status: 'pendente', criadoPor: usuario.email, criadoEmLocal: new Date().toISOString(), criadoEm: firebase.firestore.FieldValue.serverTimestamp() })
    .catch(e => recado('Não foi enviado: ' + traduz(e)));
  form = { ...vazio(), usina: form.usina, data: form.data };
  desenhar(); scrollTo(0, 0);
  recado(navigator.onLine ? 'Lançamento enviado.' : 'Sem sinal: ficou salvo no celular e será enviado quando a internet voltar.');
}
const traduz = e => e.code === 'permission-denied' ? 'este e-mail não tem autorização.' : (e.message || e);
function mostrarErro(m) { const e = $('#erro'); e.textContent = m; e.hidden = false; e.scrollIntoView({ block: 'center' }); }
let tempo;
function recado(m) { const r = $('#recado'); r.textContent = m; r.hidden = false; clearTimeout(tempo); tempo = setTimeout(() => { r.hidden = true; }, 5000); }
function rede() { $('#rede').textContent = navigator.onLine ? 'Com internet' : 'Sem internet: os lançamentos ficam salvos no celular'; }

// ---------- eventos ----------
document.addEventListener('input', e => {
  const k = e.target.dataset.k; if (!k) return;
  form[k] = e.target.value;
  if (e.target.dataset.un) e.target.parentElement.querySelector('.dica').textContent = dica(e.target.value, e.target.dataset.un);
  if ('redesenha' in e.target.dataset) desenhar();
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  if (e.target.id === 'form') return enviar();
  const email = $('#novoEmail').value.trim().toLowerCase();
  if (!/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(email)) return mostrarErro('Digite um e-mail válido.');
  db.collection('equipe').doc(email).set({ em: firebase.firestore.FieldValue.serverTimestamp() }).then(() => recado('Autorizado: ' + email), x => recado('Não foi possível: ' + traduz(x)));
});
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const { a, id } = b.dataset;
  if (b.id === 'sair') return void firebase.auth().signOut();
  if (b.dataset.tela) { tela = b.dataset.tela; desenhar(); scrollTo(0, 0); }
  else if (b.dataset.usina) { Object.assign(form, { usina: b.dataset.usina, fornecedor: '', material: '' }); desenhar(); }
  else if (a === 'entrar') firebase.auth().signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(x => recado('Não foi possível entrar: ' + traduz(x)));
  else if (a === 'tentar') autorizar();
  else if (a === 'apagar' && confirm('Apagar este lançamento?')) db.collection('lancamentos').doc(id).delete().catch(x => recado('Não foi apagado: ' + traduz(x)));
  else if (a === 'remover' && confirm(`Tirar a autorização de ${id}?`)) db.collection('equipe').doc(id).delete().catch(x => recado('Não foi possível: ' + traduz(x)));
});
addEventListener('online', rede); addEventListener('offline', rede);

// ---------- acesso ----------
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
  cancelar.forEach(f => f()); cancelar = [];
  if (membro) ouvir();
  desenhar();
}
function ouvir() {
  const falha = e => console.error(e);
  cancelar.push(db.collection('lancamentos').orderBy('criadoEmLocal', 'desc').limit(60).onSnapshot({ includeMetadataChanges: true }, s => {
    lancamentos = s.docs.map(d => ({ id: d.id, noCelular: d.metadata.hasPendingWrites, ...d.data() }));
    if (tela === 'enviados') desenhar();
  }, falha));
  if (dono) cancelar.push(db.collection('equipe').onSnapshot(s => { equipe = s.docs.map(d => d.id).sort(); if (tela === 'equipe') desenhar(); }, falha));
}

rede();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(e => console.error(e));
if (!window.firebase) { $('#tela').innerHTML = '<p class="centro">Abra o app uma vez com internet para ele ficar salvo no celular.</p>'; return; }
firebase.initializeApp(window.FB_CONFIG);
db = firebase.firestore();
db.enablePersistence({ synchronizeTabs: true }).catch(e => console.warn('Sem armazenamento offline:', e.code));
firebase.auth().onAuthStateChanged(u => {
  usuario = u; membro = dono = false; tela = 'lancar'; lancamentos = []; equipe = [];
  cancelar.forEach(f => f()); cancelar = [];
  if (u) { $('#tela').innerHTML = '<p class="centro">Verificando acesso…</p>'; $('#sair').hidden = false; autorizar(); } else desenhar();
});
})();
