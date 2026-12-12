/* Painel de Materiais e Produção — Usinas KM 841 (asfalto) e KM 825 (concreto)
   Dados: Firebase Firestore (ao vivo) ou, sem Firebase configurado, a planilha .xlsx aberta no navegador. */
(() => {
'use strict';

// ---------- utilidades ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm = s => String(s ?? '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const eq = (a, b) => norm(a) === norm(b);
const num = x => { if (x == null || x === '') return 0; if (typeof x === 'number') return x; const n = parseFloat(String(x).replace(/\./g, '').replace(',', '.')); return isNaN(n) ? 0 : n; };
const fmt = (n, d = 1) => (n == null || !isFinite(n)) ? '–' : Number(n).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const fdata = iso => iso ? iso.split('-').reverse().join('/') : '–';
const pad = n => String(n).padStart(2, '0');
const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const soma = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
const MESES = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
const isAsf = u => /asf|841/i.test(String(u));

// ---------- parâmetros padrão (vêm da planilha; podem ser trocados em Configurações) ----------
const PARAMS_PADRAO = {
  tracoCBUQ: [
    { material: 'Pedrisco', pct: 0.29 }, { material: 'Brita 1', pct: 0.24 },
    { material: 'Pó de Pedra', pct: 0.46 }, { material: 'Cal/filer', pct: 0.01 }, { material: 'CAP', pct: 0.05 }
  ],
  estoqueManualAsfalto: { 'Cal/filer': 50, 'CAP': 47.1 },
  producaoPlanejadaCBUQ: 3500,
  densidadeDrone: 1.5,
  densidadeConcreto: 1.4,
  m3PorBetonada: 8,
  estoqueManualConcreto: { 'Cimento': 50000, 'Aditivo 1': 1200, 'Aditivo 2': 1600 },
  tracoConcreto: [
    { elemento: 'BARREIRA NEW JERSEY', cimento: 334, areia: 935, brita1: 980, brita0: 0, aditivo1: 0, aditivo2: 2.8333, planejado: 0 },
    { elemento: 'VIGA LONGARINA', cimento: 423, areia: 792, brita1: 0, brita0: 989.5, aditivo1: 1, aditivo2: 1, planejado: 0 },
    { elemento: 'MEIO FIO', cimento: 292, areia: 920, brita1: 964, brita0: 0, aditivo1: 0, aditivo2: 1, planejado: 0 }
  ]
};

const COLS = ['entradas', 'producao_cbuq', 'producao_concreto', 'drone', 'pedidos', 'frentes'];
let D = { entradas: [], producao_cbuq: [], producao_concreto: [], drone: [], pedidos: [], frentes: [], params: structuredClone(PARAMS_PADRAO) };
let MODO = 'carregando'; // 'firebase' | 'local'
let db = null, usuario = null, ultimaAtualizacao = null, sincronizado = null;
const carregado = new Set();

// =====================================================================
// CÁLCULOS (mesma lógica da planilha)
// =====================================================================
function calcAsfalto() {
  const P = D.params;
  const drone = D.drone.filter(d => isAsf(d.usina));
  const desde = drone.reduce((m, d) => d.data > m ? d.data : m, '');
  const capPct = (P.tracoCBUQ.find(t => eq(t.material, 'CAP')) || { pct: 0 }).pct;
  const prodPorDia = porDia(D.producao_cbuq, 't');
  const dias = Object.keys(prodPorDia).length;
  const media = dias ? soma(Object.values(prodPorDia), x => x) / dias : 0;
  const consumidoT = soma(D.producao_cbuq.filter(p => p.data >= desde), p => num(p.t));

  // o que já foi executado saiu do estoque, então só falta material para o que resta
  // conta desde a DATA INICIO PROJEÇAO (O32), para um voo novo do drone não zerar o executado
  const inicio = P.inicioProjecao || desde;
  const consumoDe = t => eq(t.material, 'CAP') ? num(t.pct) : num(t.pct) * (1 - capPct);
  const executado = soma(D.producao_cbuq.filter(p => p.data >= inicio), p => num(p.t));
  const aExecutar = Math.max(0, num(P.producaoPlanejadaCBUQ) - executado);

  const linhas = P.tracoCBUQ.map(t => {
    const { material } = t, consumo = consumoDe(t);
    const manual = P.estoqueManualAsfalto?.[material];
    const inicial = manual != null && manual !== ''
      ? num(manual)
      : soma(drone.filter(d => d.data === desde && eq(d.material, material)), d => num(d.t));
    const recebido = soma(D.entradas.filter(e => e.usina === 'asfalto' && eq(e.material, material) && e.data >= desde), e => num(e.qtd));
    const enviado = soma(D.entradas.filter(e => e.usina === 'concreto' && /841/.test(e.fornecedor || '') && eq(e.material, material) && e.data >= desde), e => num(e.qtd));
    const consumido = consumidoT * consumo;
    const disp = inicial + recebido - enviado - consumido;
    const daP = consumo ? Math.max(0, disp) / consumo : null;
    const diasP = daP != null && media ? daP / media : null;
    const necessario = num(P.producaoPlanejadaCBUQ) * consumo;
    return { material, consumo, inicial, recebido, enviado, consumido, disp, daP, dias: diasP, necessario, sobra: disp - aExecutar * consumo, manual: manual != null && manual !== '' };
  });
  const validas = linhas.filter(l => l.daP != null);
  const possivel = validas.length ? Math.min(...validas.map(l => l.daP)) : 0;
  const limitante = (validas.find(l => l.daP === possivel) || {}).material || '–';
  return { desde, inicio, media, dias, executado, aExecutar, total: soma(D.producao_cbuq, p => num(p.t)), linhas, possivel, limitante, diasPossivel: media ? possivel / media : 0 };
}

const MAT_CONCRETO = [
  { nome: 'Cimento', un: 'kg', chave: 'cimento', drone: null, fator: 1000 },
  { nome: 'Areia', un: 'kg', chave: 'areia', drone: 'Areia', fator: 1000 },
  { nome: 'Brita 1', un: 'kg', chave: 'brita1', drone: 'Brita 1', fator: 1000 },
  { nome: 'Pedrisco', un: 'kg', chave: 'brita0', drone: 'Pedrisco', fator: 1000 },
  { nome: 'Aditivo 1', un: 'L', chave: 'aditivo1', drone: null, fator: 1 },
  { nome: 'Aditivo 2', un: 'L', chave: 'aditivo2', drone: null, fator: 1 }
];

function calcConcreto() {
  const P = D.params;
  const drone = D.drone.filter(d => !isAsf(d.usina));
  const desde = drone.reduce((m, d) => d.data > m ? d.data : m, '');
  const prod = D.producao_concreto.filter(p => p.data >= desde);
  const totalPlan = soma(P.tracoConcreto, t => num(t.planejado));
  const linhas = MAT_CONCRETO.map(m => {
    const manual = P.estoqueManualConcreto?.[m.nome];
    const inicial = m.drone
      ? soma(drone.filter(d => d.data === desde && eq(d.material, m.drone)), d => num(d.above)) * num(P.densidadeConcreto) * 1000
      : num(manual);
    const recebido = soma(D.entradas.filter(e => e.usina === 'concreto' && eq(e.material, m.nome) && e.data >= desde), e => num(e.qtd)) * m.fator;
    const consumido = soma(prod, p => num(p[m.chave]));
    const disp = inicial + recebido - consumido;
    const necessario = soma(P.tracoConcreto, t => num(t.planejado) * num(t[m.chave]));
    const daP = necessario > 0 ? Math.max(0, disp) / necessario * totalPlan : null;
    return { ...m, inicial, recebido, consumido, disp, necessario, sobra: disp - necessario, daP, bt: daP != null ? daP / num(P.m3PorBetonada || 8) : null };
  });
  const validas = linhas.filter(l => l.daP != null);
  const possivel = validas.length ? Math.min(...validas.map(l => l.daP)) : null;
  const limitante = possivel != null ? (validas.find(l => l.daP === possivel) || {}).nome : null;
  const porD = porDia(D.producao_concreto, 'm3');
  return { desde, total: soma(D.producao_concreto, p => num(p.m3)), dias: Object.keys(porD).length, linhas, totalPlan, possivel, limitante };
}

function porDia(arr, campo) {
  const o = {};
  arr.forEach(p => { if (p.data) o[p.data] = (o[p.data] || 0) + num(p[campo]); });
  return o;
}

function calcPedidos() {
  return D.pedidos.map(p => {
    const lancado = soma(D.entradas.filter(e => e.usina === 'asfalto' && eq(e.fornecedor, p.fornecedor) && eq(e.material, p.material)), e => num(e.qtd));
    const entregue = num(p.entregueAnterior) + lancado;
    const pedido = p.pedido === '' || p.pedido == null ? null : num(p.pedido);
    return { ...p, lancado, entregue, pedido, saldo: pedido != null ? pedido - entregue : null };
  }).sort((a, b) => String(a.fornecedor).localeCompare(b.fornecedor) || String(a.material).localeCompare(b.material));
}

// =====================================================================
// LEITURA DA PLANILHA (.xlsx) — usada no modo local e na importação
// =====================================================================
function lerPlanilha(wb) {
  const sheet = nome => {
    const n = wb.SheetNames.find(s => norm(s) === norm(nome)) || wb.SheetNames.find(s => norm(s).startsWith(norm(nome)));
    return n ? wb.Sheets[n] : null;
  };
  const cel = (ws, ref) => ws && ws[ref] ? ws[ref].v : null;
  const ultimaLinha = ws => ws && ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']).e.r + 1 : 0;
  const iso = x => {
    if (x == null || x === '') return null;
    if (typeof x === 'number') { const d = XLSX.SSF.parse_date_code(x); return d ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : null; }
    if (x instanceof Date) return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
    const m = String(x).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
    const m2 = String(x).match(/^(\d{4})-(\d{2})-(\d{2})/); return m2 ? m2[0] : null;
  };
  const txt = x => x == null ? '' : String(x).trim();
  const out = { entradas: [], producao_cbuq: [], producao_concreto: [], drone: [], pedidos: [], frentes: [], params: structuredClone(PARAMS_PADRAO) };

  // DRONE
  let ws = sheet('DRONE');
  for (let r = 3; r <= ultimaLinha(ws); r++) {
    const data = iso(cel(ws, 'A' + r)); if (!data) continue;
    out.drone.push({ data, usina: isAsf(cel(ws, 'B' + r)) ? 'asfalto' : 'concreto', above: num(cel(ws, 'C' + r)), material: txt(cel(ws, 'D' + r)), origem: txt(cel(ws, 'E' + r)), t: num(cel(ws, 'F' + r)) });
  }
  // PRODUÇÃO
  ws = sheet('PRODUÇAO CBUQ-CONCRETO') || sheet('PRODUCAO');
  for (let r = 3; r <= ultimaLinha(ws); r++) {
    const a = iso(cel(ws, 'A' + r)), t = cel(ws, 'B' + r);
    if (a && t != null && t !== '') out.producao_cbuq.push({ data: a, t: num(t) });
    const e = iso(cel(ws, 'E' + r));
    if (e) out.producao_concreto.push({ data: e, m3: num(cel(ws, 'F' + r)), cimento: num(cel(ws, 'G' + r)), areia: num(cel(ws, 'H' + r)), brita1: num(cel(ws, 'I' + r)), brita0: num(cel(ws, 'J' + r)), aditivo1: num(cel(ws, 'K' + r)), aditivo2: num(cel(ws, 'L' + r)) });
  }
  // ENTRADAS — USINA ASFALTO
  ws = sheet('Entrada Material USI KM 841');
  for (let r = 5; r <= ultimaLinha(ws); r++) {
    const data = iso(cel(ws, 'A' + r)), q = cel(ws, 'I' + r);
    if (!data || q == null || q === '') continue;
    out.entradas.push({ usina: 'asfalto', data, fornecedor: txt(cel(ws, 'E' + r)), material: txt(cel(ws, 'F' + r)), nf: txt(cel(ws, 'G' + r)), transporte: txt(cel(ws, 'H' + r)), qtd: num(q), obs: txt(cel(ws, 'J' + r)) });
  }
  if (ws) {
    const traco = [];
    for (let r = 5; r <= 9; r++) { const m = txt(cel(ws, 'N' + r)), p = cel(ws, 'O' + r); if (m && typeof p === 'number') traco.push({ material: m, pct: p }); }
    if (traco.length) out.params.tracoCBUQ = traco;
    const cal = cel(ws, 'P20'), cap = cel(ws, 'P21'), plan = cel(ws, 'O30');
    if (typeof cal === 'number') out.params.estoqueManualAsfalto['Cal/filer'] = cal;
    if (typeof cap === 'number') out.params.estoqueManualAsfalto['CAP'] = cap;
    if (typeof plan === 'number') out.params.producaoPlanejadaCBUQ = plan;
    const ini = iso(cel(ws, 'O32'));
    if (ini) out.params.inicioProjecao = ini;
  }
  // ENTRADAS — USINA CONCRETO
  ws = sheet('ENT-MAT-USINA CONCRETO');
  for (let r = 5; r <= ultimaLinha(ws); r++) {
    const data = iso(cel(ws, 'A' + r)), q = cel(ws, 'H' + r);
    if (!data || q == null || q === '') continue;
    out.entradas.push({ usina: 'concreto', data, fornecedor: txt(cel(ws, 'E' + r)), material: txt(cel(ws, 'F' + r)), nf: '', transporte: txt(cel(ws, 'G' + r)), qtd: num(q), obs: txt(cel(ws, 'I' + r)) });
  }
  if (ws) {
    const bt = cel(ws, 'L2'); if (typeof bt === 'number') out.params.m3PorBetonada = bt;
    const dens = cel(ws, 'S16'); if (typeof dens === 'number') out.params.densidadeConcreto = dens;
    [['Cimento', 'M15'], ['Aditivo 1', 'M19'], ['Aditivo 2', 'M20']].forEach(([k, ref]) => { const v = cel(ws, ref); if (typeof v === 'number') out.params.estoqueManualConcreto[k] = v; });
    const tr = [];
    for (let r = 6; r <= 8; r++) {
      const el = txt(cel(ws, 'K' + r)); if (!el) continue;
      const plan = cel(ws, 'L' + (r + 19));
      tr.push({ elemento: el, cimento: num(cel(ws, 'L' + r)), areia: num(cel(ws, 'M' + r)), brita1: num(cel(ws, 'N' + r)), brita0: num(cel(ws, 'O' + r)), aditivo1: num(cel(ws, 'Q' + r)), aditivo2: num(cel(ws, 'R' + r)), planejado: num(plan) });
    }
    if (tr.length) out.params.tracoConcreto = tr;
  }
  // PEDREIRAS (pedidos)
  ws = sheet('Pedreiras');
  for (let r = 2; r <= ultimaLinha(ws); r++) {
    const f = txt(cel(ws, 'A' + r)), m = txt(cel(ws, 'B' + r));
    if (eq(f, 'total')) break;
    if (!f || !m) continue;
    const ped = cel(ws, 'C' + r);
    out.pedidos.push({ fornecedor: f, material: m, pedido: typeof ped === 'number' ? ped : '', entregueAnterior: num(cel(ws, 'F' + r)) });
  }
  // MASSA (frentes)
  ws = sheet('Massa');
  for (let r = 2; r <= ultimaLinha(ws); r++) {
    const f = txt(cel(ws, 'A' + r)), v = cel(ws, 'B' + r);
    if (!f || typeof v !== 'number' || /^total/i.test(f)) continue;
    out.frentes.push({ frente: f, massa: v });
  }
  return out;
}

// =====================================================================
// RENDERIZAÇÃO
// =====================================================================
const tag = s => `<span class="tag ${s === 'OK' ? 'ok' : s === 'CRÍTICO' ? 'warn' : 'bad'}">${s}</span>`;
const n = (v, d = 1) => `<td class="n${v < 0 ? ' neg' : ''}">${fmt(v, d)}</td>`;
const kpi = (rot, val, un, det, cls = '') => `<div class="kpi ${cls}"><div class="r">${rot}</div><div class="v">${val} <small>${un}</small></div><div class="d">${det}</div></div>`;
const btnX = () => '';
const thX = () => '';

const linhasOu = (html, cols) => html || `<tr><td colspan="${cols}" class="vazio">Nada encontrado com este filtro.</td></tr>`;

// ---------- filtros e impressão ----------
const FILTRO_VAZIO = { usina: '', material: '', fornecedor: '', situacao: '', de: '', ate: '', busca: '' };
let filtro = { ...FILTRO_VAZIO };
// quais filtros cada aba mostra (só os mostrados valem naquela aba)
const CAMPOS = {
  painel: ['usina', 'material', 'situacao', 'periodo'],
  producao: ['usina', 'periodo'],
  entradas: ['usina', 'fornecedor', 'material', 'periodo', 'busca'],
  pedidos: ['fornecedor', 'material'],
  drone: ['usina', 'material', 'periodo']
};
const NOME_USINA = { asfalto: 'KM 841 (Asfalto)', concreto: 'KM 825 (Concreto)' };
const NOME_SITUACAO = { problema: 'Com problema', ok: 'OK' };
const ID_FILTRO = { fUsina: 'usina', fMat: 'material', fForn: 'fornecedor', fSit: 'situacao', fDe: 'de', fAte: 'ate', fBusca: 'busca' };

const abaAtual = () => { const a = (location.hash || '#painel').slice(1); return document.querySelector(`#abas a[href="#${CSS.escape(a)}"]`) ? a : 'painel'; };
const unicos = arr => { const m = new Map(); arr.forEach(x => { if (x && !m.has(norm(x))) m.set(norm(x), x); }); return [...m.values()].sort((a, b) => a.localeCompare(b, 'pt-BR')); };
function opcoes(aba, campo) {
  if (aba === 'painel') return unicos([...D.params.tracoCBUQ.map(t => t.material), ...MAT_CONCRETO.map(m => m.nome)]);
  return unicos((D[aba] || []).map(x => x[campo]));
}
// filtro que vale na aba aberta
function filtroDaAba() {
  const aba = abaAtual(), c = CAMPOS[aba] || [], f = { ...FILTRO_VAZIO };
  ['usina', 'situacao', 'busca'].forEach(k => { if (c.includes(k)) f[k] = filtro[k]; });
  ['material', 'fornecedor'].forEach(k => { if (c.includes(k) && filtro[k]) f[k] = opcoes(aba, k).find(o => eq(o, filtro[k])) || ''; });
  if (c.includes('periodo')) { f.de = filtro.de; f.ate = filtro.ate; }
  return f;
}
const noPeriodo = (data, f) => (!f.de || data >= f.de) && (!f.ate || data <= f.ate);

// A barra só é refeita quando muda a aba ou a lista de opções, para não atrapalhar quem está digitando.
let chaveBarra = null;
function montarBarra() {
  const aba = abaAtual(), c = CAMPOS[aba] || [];
  const mats = c.includes('material') ? opcoes(aba, 'material') : [], forn = c.includes('fornecedor') ? opcoes(aba, 'fornecedor') : [];
  const chave = JSON.stringify([aba, mats, forn]);
  if (chave !== chaveBarra) {
    chaveBarra = chave;
    const sel = (id, rot, todos, ops) => `<label>${rot}<select id="${id}"><option value="">${todos}</option>${ops.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('')}</select></label>`;
    const html = {
      usina: () => sel('fUsina', 'Usina', 'Todas', Object.entries(NOME_USINA)),
      fornecedor: () => sel('fForn', 'Fornecedor', 'Todos', forn.map(x => [x, x])),
      material: () => sel('fMat', 'Material', 'Todos', mats.map(x => [x, x])),
      situacao: () => sel('fSit', 'Situação', 'Todas', [['problema', 'Com problema (falta / crítico)'], ['ok', 'OK']]),
      periodo: () => `<label>${aba === 'painel' ? 'Produção de' : 'De'}<input type="date" id="fDe"></label><label>Até<input type="date" id="fAte"></label>`,
      busca: () => '<label>Pesquisar<input type="search" id="fBusca" placeholder="NF, OBS, transporte…"></label>'
    };
    $('#barra').innerHTML = c.map(k => html[k]()).join('')
      + (c.length ? '<button class="btn sec" id="btnLimpar" type="button">Limpar filtros</button>' : '')
      + '<span class="espaco"></span>'
      + (aba === 'entradas' ? '<button class="btn sec" id="btnExcel" type="button">Exportar para Excel</button>' : '')
      + '<button class="btn" id="btnImprimir" type="button">Imprimir</button>';
    preencherBarra();
  }
  if ($('#btnLimpar')) $('#btnLimpar').disabled = !Object.values(filtroDaAba()).some(Boolean);
}
function preencherBarra() {
  const f = filtroDaAba();
  Object.entries(ID_FILTRO).forEach(([id, k]) => { const el = $('#' + id); if (el) el.value = f[k]; });
}
// linha que só aparece no papel: aba, filtros usados e data da impressão
function textoImpressao() {
  const f = filtroDaAba(), p = [];
  if (f.usina) p.push('Usina: ' + NOME_USINA[f.usina]);
  if (f.fornecedor) p.push('Fornecedor: ' + f.fornecedor);
  if (f.material) p.push('Material: ' + f.material);
  if (f.situacao) p.push('Situação: ' + NOME_SITUACAO[f.situacao]);
  if (f.de || f.ate) p.push((abaAtual() === 'painel' ? 'Produção' : 'Período') + ': ' + (f.de ? 'de ' + fdata(f.de) : '') + (f.ate ? (f.de ? ' ' : '') + 'até ' + fdata(f.ate) : ''));
  if (f.busca) p.push('Pesquisa: "' + f.busca + '"');
  const d = new Date();
  $('#impressao').innerHTML = `<b>${esc(document.querySelector('#abas a.ativa').textContent)}</b> · ${esc(p.length ? p.join(' · ') : 'Sem filtros')} · Impresso em ${fdata(hoje())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function render() {
  const aba = abaAtual();
  document.body.dataset.aba = aba;
  document.querySelectorAll('#abas a').forEach(a => a.classList.toggle('ativa', a.getAttribute('href') === '#' + aba));
  const f = { painel, producao, entradas, pedidos, drone, frentes, config }[aba];
  montarBarra();
  $('#conteudo').innerHTML = f();
  // cabeçalho da tabela em <thead>: repete em cada folha impressa
  document.querySelectorAll('#conteudo table').forEach(t => { if (t.rows[0] && t.rows[0].querySelector('th')) t.createTHead().append(t.rows[0]); });
  cabecalho();
}

function cabecalho() {
  const a = D.drone.filter(d => isAsf(d.usina)).reduce((m, d) => d.data > m ? d.data : m, '');
  const c = D.drone.filter(d => !isAsf(d.usina)).reduce((m, d) => d.data > m ? d.data : m, '');
  const p = [...D.producao_cbuq, ...D.producao_concreto].reduce((m, d) => d.data > m ? d.data : m, '');
  $('#datas').textContent = `Drone asfalto: ${fdata(a)} · Drone concreto: ${fdata(c)} · Produção lançada até ${fdata(p)}`
    + (sincronizado ? ` · planilha sincronizada em ${sincronizado.toLocaleDateString('pt-BR')} ${sincronizado.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : '');
}

function painel() {
  if (!D.producao_cbuq.length && !D.entradas.length) return `<div class="card vazio">Nenhum dado ainda. ${MODO === 'local' ? 'Abra a sua planilha no aviso acima.' : 'Aguardando a planilha ser sincronizada.'}</div>`;
  const A = calcAsfalto(), C = calcConcreto();
  const f = filtroDaAba(), verA = f.usina !== 'concreto', verC = f.usina !== 'asfalto';
  const statusA = l => l.disp <= 0 ? 'SEM ESTOQUE' : (l.dias != null && l.dias < 3 ? 'CRÍTICO' : 'OK');
  const statusC = l => l.disp <= 0 ? 'SEM ESTOQUE' : 'OK';
  const situacao = l => l.sobra >= 0 ? 'OK' : 'FALTA';
  // linhas visíveis: material escolhido e situação daquela tabela
  const doMat = (L, k) => L.filter(l => !f.material || eq(l[k], f.material));
  const vis = (L, st) => L.filter(l => !f.situacao || (st(l) === 'OK') === (f.situacao === 'ok'));
  const LA = doMat(A.linhas, 'material'), LC = doMat(C.linhas, 'nome');
  const faltas = (verA ? LA.filter(l => l.sobra < 0).length : 0) + (verC ? LC.filter(l => l.necessario > 0 && l.sobra < 0).length : 0);
  // o período vale só para a produção; estoque e autonomia são sempre a posição atual
  const temPer = !!(f.de || f.ate), noPer = temPer ? ' no período' : '';
  const pA = D.producao_cbuq.filter(p => noPeriodo(p.data, f)), pC = D.producao_concreto.filter(p => noPeriodo(p.data, f));
  const totA = soma(pA, p => num(p.t)), diasA = Object.keys(porDia(pA, 't')).length, diasC = Object.keys(porDia(pC, 'm3')).length;
  return `
  <div class="kpis">
    ${!verA ? '' : kpi('CBUQ produzido', fmt(totA), 't', `${diasA} dias de produção${noPer}`)
      + kpi('Média diária CBUQ', fmt(diasA ? totA / diasA : 0), 't/dia', `média dos dias lançados${noPer}`)}
    ${!verC ? '' : kpi('Concreto produzido', fmt(soma(pC, p => num(p.m3)), 0), 'm³', `${diasC} dias de produção${noPer}`)}
    ${!verA ? '' : kpi('Autonomia asfalto', fmt(A.possivel, 0), 't CBUQ', `≈ ${fmt(A.diasPossivel)} dias · limitado por: <b>${esc(A.limitante)}</b>`, A.diasPossivel < 3 ? 'bad' : A.diasPossivel < 5 ? 'warn' : '')}
    ${!verC ? '' : kpi('Autonomia concreto', C.possivel != null ? fmt(C.possivel, 0) : '–', 'm³', C.possivel != null ? `limitado por: <b>${esc(C.limitante)}</b>` : 'informe a produção planejada na planilha')}
    ${kpi('Materiais em falta', faltas, '', 'na produção planejada', faltas ? 'bad' : '')}
  </div>

  <div class="grid g2">
    ${verA ? `<div class="card">
      <h2><span class="us" style="background:var(--asf)"></span>Usina de Asfalto (KM 841) — estoque atual</h2>
      <div class="tw"><table>
        <tr><th>Material</th><th class="n">Disponível (t)</th><th class="n">Dá p/ produzir (t CBUQ)</th><th class="n">Dias</th><th>Status</th></tr>
        ${linhasOu(vis(LA, statusA).map(l => `<tr><td>${esc(l.material)}</td>${n(l.disp)}${n(l.daP, 0)}${n(l.dias)}<td>${tag(statusA(l))}</td></tr>`).join(''), 5)}
      </table></div>
      <p class="nota">Estoque = drone de ${fdata(A.desde)} + entradas − enviado p/ concreto − consumo do CBUQ desde essa data (pelo traço).</p>
    </div>` : ''}
    ${verC ? `<div class="card">
      <h2><span class="us" style="background:var(--conc)"></span>Usina de Concreto (KM 825) — estoque atual</h2>
      <div class="tw"><table>
        <tr><th>Material</th><th>Un.</th><th class="n">Disponível</th><th class="n">Dá p/ produzir (m³)</th><th class="n">Betonadas</th><th>Status</th></tr>
        ${linhasOu(vis(LC, statusC).map(l => `<tr><td>${l.nome}</td><td>${l.un}</td>${n(l.disp, 0)}${n(l.daP, 0)}${n(l.bt, 0)}<td>${tag(statusC(l))}</td></tr>`).join(''), 6)}
      </table></div>
      <p class="nota">Estoque = drone de ${fdata(C.desde)} (areia, brita e pedrisco) ou valor informado (cimento e aditivos) + entradas − consumo das betonadas desde essa data.</p>
    </div>` : ''}
  </div>

  <div class="grid g2">
    ${verA ? `<div class="card">
      <h2>Produção planejada × material — Asfalto (${fmt(D.params.producaoPlanejadaCBUQ, 0)} t CBUQ ≈ ${fmt(A.media ? D.params.producaoPlanejadaCBUQ / A.media : 0)} dias)</h2>
      <div class="tw"><table>
        <tr><th>Material</th><th class="n">Necessário (t)</th><th class="n">Disponível (t)</th><th class="n">Sobra / (Falta)</th><th>Situação</th></tr>
        ${linhasOu(vis(LA, situacao).map(l => `<tr><td>${esc(l.material)}</td>${n(l.necessario)}${n(l.disp)}${n(l.sobra)}<td>${tag(situacao(l))}</td></tr>`).join(''), 5)}
      </table></div>
      <p class="nota">Executado desde ${fdata(A.inicio)}: <b>${fmt(A.executado)} t</b> · A executar: <b>${fmt(A.aExecutar)} t</b>. Necessário = produção planejada inteira. Sobra / (Falta) = disponível − material para o que falta executar, porque o já executado saiu do estoque.</p>
    </div>` : ''}
    ${verC ? `<div class="card">
      <h2>Produção planejada × material — Concreto (${fmt(C.totalPlan, 0)} m³ ≈ ${fmt(C.totalPlan / (D.params.m3PorBetonada || 8), 0)} betonadas)</h2>
      <div class="tw"><table>
        <tr><th>Material</th><th>Un.</th><th class="n">Necessário</th><th class="n">Disponível</th><th class="n">Sobra / (Falta)</th><th>Situação</th></tr>
        ${linhasOu(vis(LC, situacao).map(l => `<tr><td>${l.nome}</td><td>${l.un}</td>${n(l.necessario, 0)}${n(l.disp, 0)}${n(l.sobra, 0)}<td>${tag(situacao(l))}</td></tr>`).join(''), 6)}
      </table></div>
      ${C.totalPlan ? '' : '<p class="nota">Nenhuma produção de concreto planejada. Informe os m³ por elemento na planilha (ENT-MAT-USINA CONCRETO).</p>'}
    </div>` : ''}
  </div>
  ${graficoProducao(temPer ? 0 : 14, f)}`;
}

function graficoProducao(ult, f) {
  const a = porDia(D.producao_cbuq, 't'), c = porDia(D.producao_concreto, 'm3');
  const series = [
    { usina: 'asfalto', v: a, cls: 'a', cor: 'var(--asf)', rot: 'CBUQ (t)', d: 1 },
    { usina: 'concreto', v: c, cls: 'c', cor: 'var(--conc)', rot: 'Concreto (m³)', d: 0 }
  ].filter(x => !f.usina || x.usina === f.usina);
  const datas = [...new Set(series.flatMap(x => Object.keys(x.v)))].filter(d => noPeriodo(d, f)).sort();
  const sel = ult ? datas.slice(-ult) : datas;
  series.forEach(x => { x.max = Math.max(1, ...sel.map(d => x.v[d] || 0)); });
  const col = `grid-template-columns:70px repeat(${series.length},1fr)`;
  return `<div class="card"><h2>Produção por dia${ult ? ` (últimos ${sel.length} dias)` : ''}</h2>
    <div class="barra" style="font-weight:700;${col}"><span>Data</span>${series.map(x => `<span><span class="us" style="background:${x.cor}"></span>${x.rot}</span>`).join('')}</div>
    <div class="barras">${sel.map(d => `<div class="barra" style="${col}"><span>${fdata(d).slice(0, 5)}</span>${series.map(x => `
      <div style="display:flex;gap:6px;align-items:center"><div class="t ${x.cls}" style="width:${(x.v[d] || 0) / x.max * 80}%"></div><span>${fmt(x.v[d] || 0, x.d)}</span></div>`).join('')}</div>`).join('') || '<div class="vazio">Sem produção lançada.</div>'}</div></div>`;
}

function producao() {
  const f = filtroDaAba();
  const cb = D.producao_cbuq.filter(p => noPeriodo(p.data, f)).sort((x, y) => y.data.localeCompare(x.data));
  const co = D.producao_concreto.filter(p => noPeriodo(p.data, f)).sort((x, y) => y.data.localeCompare(x.data));
  const t = k => soma(co, p => num(p[k]));
  return `
  <div class="grid g2">
    ${f.usina !== 'concreto' ? `<div class="card">
      <h2>CBUQ — produção diária</h2>
      <div class="tw"><table><tr><th>Data</th><th class="n">Quantidade (t)</th>${thX()}</tr>
        ${cb.map(p => `<tr><td>${fdata(p.data)}</td>${n(p.t)}${btnX('producao_cbuq', p.id)}</tr>`).join('')}
        <tr class="tot"><td>Total</td>${n(soma(cb, p => num(p.t)))}</tr></table></div>
    </div>` : ''}
    ${f.usina !== 'asfalto' ? `<div class="card">
      <h2>Concreto — betonadas</h2>
      <div class="tw"><table><tr><th>Data</th><th class="n">m³</th><th class="n">Cimento kg</th><th class="n">Areia kg</th><th class="n">Brita 1 kg</th><th class="n">Brita 0 kg</th><th class="n">Adit. 1 L</th><th class="n">Adit. 2 L</th>${thX()}</tr>
        ${co.map(p => `<tr><td>${fdata(p.data)}</td>${n(p.m3, 0)}${n(p.cimento, 0)}${n(p.areia, 0)}${n(p.brita1, 0)}${n(p.brita0, 0)}${n(p.aditivo1, 0)}${n(p.aditivo2, 0)}${btnX('producao_concreto', p.id)}</tr>`).join('')}
        <tr class="tot"><td>Total</td>${n(t('m3'), 0)}${n(t('cimento'), 0)}${n(t('areia'), 0)}${n(t('brita1'), 0)}${n(t('brita0'), 0)}${n(t('aditivo1'), 0)}${n(t('aditivo2'), 0)}</tr></table></div>
    </div>` : ''}
  </div>
  ${graficoProducao(0, f)}`;
}

function entradas() {
  const f = filtroDaAba();
  const lst = D.entradas.filter(e => (!f.usina || e.usina === f.usina) && (!f.fornecedor || eq(e.fornecedor, f.fornecedor)) && (!f.material || eq(e.material, f.material)) && noPeriodo(e.data, f)
    && (!f.busca || norm([e.nf, e.obs, e.transporte, e.fornecedor, e.material].join(' ')).includes(norm(f.busca))))
    .sort((a, b) => b.data.localeCompare(a.data));

  // resumo fornecedor × material (asfalto)
  const asf = lst.filter(e => e.usina === 'asfalto');
  const fA = [...new Set(asf.map(e => e.fornecedor || '(sem)'))].sort(), mA = [...new Set(asf.map(e => e.material))];
  const s = (f, m) => soma(asf.filter(e => (e.fornecedor || '(sem)') === f && e.material === m), e => num(e.qtd));
  // resumo mensal
  const meses = [...new Set(lst.map(e => e.data.slice(0, 7)))].sort();
  const mT = [...new Set(lst.map(e => e.material))];
  const sm = (ym, m) => soma(lst.filter(e => e.data.startsWith(ym) && e.material === m), e => num(e.qtd));

  return `
  <div class="card">
    <h2>Entradas de material</h2>
    <div class="tw"><table><tr><th>Data</th><th>Usina</th><th>Fornecedor</th><th>Material</th><th>NF</th><th>Transporte</th><th class="n">Qtd (t)</th><th>OBS</th>${thX()}</tr>
      ${lst.map(e => `<tr><td>${fdata(e.data)}</td><td>${e.usina === 'asfalto' ? 'KM 841' : 'KM 825'}</td><td>${esc(e.fornecedor)}</td><td>${esc(e.material)}</td><td>${esc(e.nf)}</td><td>${esc(e.transporte)}</td>${n(e.qtd, 2)}<td>${esc(e.obs)}</td>${btnX('entradas', e.id)}</tr>`).join('')}
      <tr class="tot"><td colspan="6">${lst.length} lançamento(s)</td>${n(soma(lst, e => num(e.qtd)), 2)}<td></td></tr></table></div>
  </div>
  ${!lst.length ? '' : `<div class="grid g2">
    ${!asf.length ? '' : `<div class="card"><h2>Usina de Asfalto — por material e fornecedor (t)</h2><div class="tw"><table>
      <tr><th>Material</th>${fA.map(f => `<th class="n">${esc(f)}</th>`).join('')}<th class="n">Total</th></tr>
      ${mA.map(m => `<tr><td>${esc(m)}</td>${fA.map(f => n(s(f, m))).join('')}${n(soma(fA, f => s(f, m)))}</tr>`).join('')}
      <tr class="tot"><td>Total</td>${fA.map(f => n(soma(mA, m => s(f, m)))).join('')}${n(soma(asf, e => num(e.qtd)))}</tr></table></div></div>`}
    <div class="card"><h2>Resumo mensal recebido — ${f.usina ? NOME_USINA[f.usina] : 'as duas usinas'} (t / L)</h2><div class="tw"><table>
      <tr><th>Mês</th>${mT.map(m => `<th class="n">${esc(m)}</th>`).join('')}</tr>
      ${meses.map(ym => `<tr><td>${MESES[+ym.slice(5) - 1]}/${ym.slice(0, 4)}</td>${mT.map(m => n(sm(ym, m))).join('')}</tr>`).join('')}</table></div></div>
  </div>`}`;
}

function pedidos() {
  const f = filtroDaAba();
  const L = calcPedidos().filter(p => (!f.fornecedor || eq(p.fornecedor, f.fornecedor)) && (!f.material || eq(p.material, f.material)));
  const t = k => soma(L, p => num(p[k]));
  return `<div class="card">
    <h2>Pedidos por pedreira e saldo</h2>
    <div class="tw"><table><tr><th>Pedreira</th><th>Material</th><th class="n">Pedido</th><th class="n">Entregue anterior</th><th class="n">Lançado no controle</th><th class="n">Entregue total</th><th class="n">Saldo</th><th>% entregue</th>${thX()}</tr>
      ${L.map(p => `<tr><td>${esc(p.fornecedor)}</td><td>${esc(p.material)}</td>${n(p.pedido, 0)}${n(p.entregueAnterior)}${n(p.lancado)}${n(p.entregue)}${n(p.saldo)}
        <td>${p.pedido ? `<div style="background:#e5e7eb;border-radius:3px;width:90px;height:8px;display:inline-block;vertical-align:middle"><div style="height:8px;border-radius:3px;width:${Math.min(100, p.entregue / p.pedido * 100)}%;background:${p.saldo < 0 ? 'var(--bad)' : 'var(--pri)'}"></div></div> ${fmt(p.entregue / p.pedido * 100, 0)}%` : 'sem pedido'}</td>${btnX('pedidos', p.id)}</tr>`).join('')}
      <tr class="tot"><td colspan="2">Total</td>${n(t('pedido'), 0)}${n(t('entregueAnterior'))}${n(t('lancado'))}${n(t('entregue'))}${n(soma(L.filter(p => p.saldo != null), p => p.saldo))}<td></td></tr></table></div>
    <p class="nota">Lançado no controle = soma das entradas da usina de asfalto daquela pedreira e material. Saldo = pedido − entregue anterior − lançado. Saldo negativo = entregou mais que o pedido.</p>
  </div>`;
}

function drone() {
  const f = filtroDaAba();
  const lst = D.drone.filter(d => (!f.usina || d.usina === f.usina) && (!f.material || eq(d.material, f.material)) && noPeriodo(d.data, f)).sort((a, b) => b.data.localeCompare(a.data) || a.usina.localeCompare(b.usina));
  return `<div class="card">
    <h2>Aerolevantamento (drone) — estoque medido nas usinas</h2>
    <div class="tw"><table><tr><th>Data</th><th>Usina</th><th>Material</th><th>Origem</th><th class="n">Above (m³)</th><th class="n">Volume (t)</th>${thX()}</tr>
      ${linhasOu(lst.map(d => `<tr><td>${fdata(d.data)}</td><td>${d.usina === 'asfalto' ? 'KM 841 (Asfalto)' : 'KM 825 (Concreto)'}</td><td>${esc(d.material)}</td><td>${esc(d.origem)}</td>${n(d.above, 3)}${n(d.t, 2)}${btnX('drone', d.id)}</tr>`).join(''), 6)}</table></div>
  </div>`;
}

function frentes() {
  const L = D.frentes;
  return `<div class="card"><h2>Massa a executar por frente (t)</h2>
    <div class="tw"><table><tr><th>Frente</th><th class="n">Massa (t)</th>${thX()}</tr>
      ${L.map(f => `<tr><td>${esc(f.frente)}</td>${n(f.massa, 2)}${btnX('frentes', f.id)}</tr>`).join('')}
      <tr class="tot"><td>Total a executar</td>${n(soma(L, f => num(f.massa)), 2)}</tr></table></div>
    <p class="nota">Com a média de ${fmt(calcAsfalto().media)} t/dia de CBUQ, isso dá ≈ ${fmt(soma(L, f => num(f.massa)) / (calcAsfalto().media || 1))} dias de produção.</p></div>`;
}

function config() {
  const P = D.params;
  const inp = (path, v) => `<span class="pv">${v == null || v === '' ? '–' : esc(typeof v === 'number' ? v.toLocaleString('pt-BR', { maximumFractionDigits: 4 }) : v)}</span>`;
  return `
  ${MODO === 'firebase' ? `<div class="card so-editor">
    <h2>Importação manual da planilha</h2>
    <p>Normalmente não é preciso: o sincronizador do seu computador envia a planilha sozinho sempre que ela é salva. Use só se ele estiver desligado. Lê o arquivo <b>.xlsx</b> e <b>substitui</b> todos os dados do site por ele.</p>
    <input type="file" id="arqImport" accept=".xlsx,.xlsm,.xls"> <button class="btn perigo" id="btnImport" type="button">Importar e substituir</button>
    <div id="logImport" class="nota"></div>
  </div>` : ''}
  <div class="card">
    <h2>Parâmetros de cálculo</h2>
    <p class="nota" style="margin-top:0">Valores lidos da planilha. Para mudar, altere na planilha e salve.</p>
    <div class="grid g2">
      <div><h3>Usina de Asfalto</h3><table>
        <tr><td>Produção planejada (t CBUQ)</td><td>${inp('producaoPlanejadaCBUQ', P.producaoPlanejadaCBUQ)}</td></tr>
        <tr><td>Densidade do drone (t/m³)</td><td>${inp('densidadeDrone', P.densidadeDrone)}</td></tr>
        ${P.tracoCBUQ.map((t, i) => `<tr><td>Traço — ${esc(t.material)} (%)</td><td>${inp(`tracoCBUQ.${i}.pct%`, +(t.pct * 100).toFixed(4))}</td></tr>`).join('')}
        ${Object.keys(P.estoqueManualAsfalto).map(k => `<tr><td>Estoque no dia do drone — ${esc(k)} (t)</td><td>${inp('estoqueManualAsfalto.' + k, P.estoqueManualAsfalto[k])}</td></tr>`).join('')}
      </table></div>
      <div><h3>Usina de Concreto</h3><table>
        <tr><td>m³ por betonada</td><td>${inp('m3PorBetonada', P.m3PorBetonada)}</td></tr>
        <tr><td>Densidade do drone (t/m³)</td><td>${inp('densidadeConcreto', P.densidadeConcreto)}</td></tr>
        ${Object.keys(P.estoqueManualConcreto).map(k => `<tr><td>Estoque no dia do drone — ${esc(k)} (${k === 'Cimento' ? 'kg' : 'L'})</td><td>${inp('estoqueManualConcreto.' + k, P.estoqueManualConcreto[k])}</td></tr>`).join('')}
        ${P.tracoConcreto.map((t, i) => `<tr><td>Planejado — ${esc(t.elemento)} (m³)</td><td>${inp(`tracoConcreto.${i}.planejado`, t.planejado)}</td></tr>`).join('')}
      </table></div>
    </div>
    <h3>Traço do concreto (por m³)</h3>
    <div class="tw"><table><tr><th>Elemento</th><th class="n">Cimento kg</th><th class="n">Areia kg</th><th class="n">Brita 1 kg</th><th class="n">Brita 0 kg</th><th class="n">Aditivo 1 L</th><th class="n">Aditivo 2 L</th></tr>
      ${P.tracoConcreto.map((t, i) => `<tr><td>${esc(t.elemento)}</td>${['cimento', 'areia', 'brita1', 'brita0', 'aditivo1', 'aditivo2'].map(k => `<td>${inp(`tracoConcreto.${i}.${k}`, t[k])}</td>`).join('')}</tr>`).join('')}</table></div>
  </div>`;
}

// =====================================================================
// EVENTOS
// =====================================================================
document.addEventListener('input', e => { const k = ID_FILTRO[e.target.id]; if (k) { filtro[k] = e.target.value; render(); } });
window.addEventListener('beforeprint', textoImpressao);

document.addEventListener('click', async e => {
  const t = e.target;
  if (t.id === 'btnExcel') exportarExcel();
  if (t.id === 'btnImprimir') window.print();
  if (t.id === 'btnLimpar') { filtro = { ...FILTRO_VAZIO }; preencherBarra(); render(); }
  if (t.id === 'btnImport') importar();
  if (t.id === 'btnEntrar') entrar();
  if (t.id === 'btnSair') firebase.auth().signOut();
});

function erro(err) {
  console.error(err);
  alert(err && err.code === 'permission-denied'
    ? 'Sem permissão. Entre com um e-mail autorizado (as regras do Firestore definem quem pode editar).'
    : 'Erro: ' + (err.message || err));
}

function exportarExcel() {
  const rows = D.entradas.slice().sort((a, b) => a.data.localeCompare(b.data)).map(e => ({ Data: fdata(e.data), Usina: e.usina === 'asfalto' ? 'KM 841 (Asfalto)' : 'KM 825 (Concreto)', Fornecedor: e.fornecedor, Material: e.material, 'Nota Fiscal': e.nf, Transporte: e.transporte, 'Quantidade (t)': num(e.qtd), OBS: e.obs }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Entradas');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(D.producao_cbuq.map(p => ({ Data: fdata(p.data), 'CBUQ (t)': p.t }))), 'Produção CBUQ');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(D.producao_concreto.map(p => ({ Data: fdata(p.data), m3: p.m3, 'Cimento kg': p.cimento, 'Areia kg': p.areia, 'Brita 1 kg': p.brita1, 'Brita 0 kg': p.brita0, 'Aditivo 1 L': p.aditivo1, 'Aditivo 2 L': p.aditivo2 }))), 'Produção Concreto');
  XLSX.writeFile(wb, `controle-material-${hoje()}.xlsx`);
}

async function lerArquivo(file) {
  const buf = await file.arrayBuffer();
  return lerPlanilha(XLSX.read(buf, { type: 'array' }));
}

async function importar() {
  const file = $('#arqImport').files[0];
  const log = m => { $('#logImport').innerHTML += esc(m) + '<br>'; };
  if (!file) return alert('Escolha o arquivo .xlsx primeiro.');
  const dados = await lerArquivo(file);
  const resumo = COLS.map(c => `${c}: ${dados[c].length}`).join(', ');
  if (!confirm(`Encontrado na planilha → ${resumo}.\n\nIsso vai APAGAR os dados atuais do site e colocar estes no lugar. Continuar?`)) return;
  $('#btnImport').disabled = true; $('#logImport').innerHTML = '';
  try {
    for (const c of COLS) {
      const snap = await db.collection(c).get();
      let batch = db.batch(), k = 0;
      for (const doc of snap.docs) { batch.delete(doc.ref); if (++k % 400 === 0) { await batch.commit(); batch = db.batch(); } }
      for (const row of dados[c]) { batch.set(db.collection(c).doc(), { ...row, criadoPor: usuario.email, importado: true }); if (++k % 400 === 0) { await batch.commit(); batch = db.batch(); } }
      await batch.commit();
      log(`✔ ${c}: ${dados[c].length} registro(s)`);
    }
    await db.collection('config').doc('parametros').set(dados.params);
    log('✔ parâmetros');
    log('Importação concluída.');
  } catch (err) { erro(err); log('Interrompido: ' + (err.message || err)); }
  $('#btnImport').disabled = false;
}

// =====================================================================
// INICIALIZAÇÃO
// =====================================================================
function setStatus(txt, cls) { const s = $('#status'); s.textContent = txt; s.className = 'status ' + cls; }

function modoLocal() {
  MODO = 'local';
  setStatus('Modo local', 'local');
  $('#btnEntrar').hidden = true;
  const av = $('#aviso'); av.hidden = false;
  av.innerHTML = `<b>Firebase ainda não configurado.</b> Abra a planilha para ver o painel (nada é enviado para a internet):
    <input type="file" id="arqLocal" accept=".xlsx,.xlsm,.xls">`;
  $('#arqLocal').addEventListener('change', async ev => {
    const f = ev.target.files[0]; if (!f) return;
    const dados = await lerArquivo(f);
    D = dados; ultimaAtualizacao = new Date(); render();
  });
  render();
}

function entrar() {
  firebase.auth().signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(erro);
}

function iniciarFirebase() {
  MODO = 'firebase';
  firebase.initializeApp(window.FB_CONFIG);
  db = firebase.firestore();
  setStatus('Conectando…', 'off');
  firebase.auth().onAuthStateChanged(u => {
    usuario = u;
    document.body.classList.toggle('editor', !!u);
    $('#usuario').textContent = u ? u.email : '';
    $('#btnEntrar').hidden = !!u; $('#btnSair').hidden = !u;
    $('#aviso').hidden = true;
    render();
  });
  const pronto = () => { ultimaAtualizacao = new Date(); if (carregado.size >= COLS.length + 1) setStatus('● Ao vivo', 'on'); render(); };
  COLS.forEach(c => db.collection(c).onSnapshot(s => {
    D[c] = s.docs.map(d => ({ id: d.id, ...d.data() }));
    carregado.add(c); pronto();
  }, err => { console.error(err); setStatus('Sem acesso aos dados', 'off'); }));
  db.collection('config').doc('parametros').onSnapshot(s => {
    D.params = s.exists ? { ...structuredClone(PARAMS_PADRAO), ...s.data() } : structuredClone(PARAMS_PADRAO);
    carregado.add('config'); pronto();
  }, err => console.error(err));
  db.collection('config').doc('sync').onSnapshot(s => {
    const em = s.exists && s.data().em;
    sincronizado = em && em.toDate ? em.toDate() : null;
    cabecalho();
  }, err => console.error(err));
}

window.addEventListener('hashchange', render);
window.__painel = { lerPlanilha, calcAsfalto, calcConcreto, calcPedidos, setDados: d => { D = d; render(); } };

if (window.FB_CONFIG && window.FB_CONFIG.apiKey) iniciarFirebase(); else modoLocal();
})();
