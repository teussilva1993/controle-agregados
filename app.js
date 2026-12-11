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
let db = null, usuario = null, ultimaAtualizacao = null;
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

  const linhas = P.tracoCBUQ.map(({ material, pct }) => {
    const consumo = eq(material, 'CAP') ? pct : pct * (1 - capPct);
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
    return { material, consumo, inicial, recebido, enviado, consumido, disp, daP, dias: diasP, necessario, sobra: disp - necessario, manual: manual != null && manual !== '' };
  });
  const validas = linhas.filter(l => l.daP != null);
  const possivel = validas.length ? Math.min(...validas.map(l => l.daP)) : 0;
  const limitante = (validas.find(l => l.daP === possivel) || {}).material || '–';
  return { desde, media, dias, total: soma(D.producao_cbuq, p => num(p.t)), linhas, possivel, limitante, diasPossivel: media ? possivel / media : 0 };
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
const btnX = (col, id) => id ? `<td class="so-editor"><button class="x" title="Excluir" data-del="${col}" data-id="${id}">✕</button></td>` : '';
const thX = () => '<th class="so-editor"></th>';

function render() {
  const aba = (location.hash || '#painel').slice(1);
  document.querySelectorAll('#abas a').forEach(a => a.classList.toggle('ativa', a.getAttribute('href') === '#' + aba));
  const f = { painel, producao, entradas, pedidos, drone, frentes, config }[aba] || painel;
  // preserva filtros digitados
  const foco = document.activeElement && document.activeElement.id;
  $('#conteudo').innerHTML = f();
  if (foco && $('#' + foco)) { const el = $('#' + foco); el.focus(); if (el.setSelectionRange && el.type === 'search') el.setSelectionRange(el.value.length, el.value.length); }
  cabecalho();
}

function cabecalho() {
  const a = D.drone.filter(d => isAsf(d.usina)).reduce((m, d) => d.data > m ? d.data : m, '');
  const c = D.drone.filter(d => !isAsf(d.usina)).reduce((m, d) => d.data > m ? d.data : m, '');
  const p = [...D.producao_cbuq, ...D.producao_concreto].reduce((m, d) => d.data > m ? d.data : m, '');
  $('#datas').textContent = `Drone asfalto: ${fdata(a)} · Drone concreto: ${fdata(c)} · Produção lançada até ${fdata(p)}` + (ultimaAtualizacao ? ` · atualizado ${ultimaAtualizacao.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : '');
}

function painel() {
  if (!D.producao_cbuq.length && !D.entradas.length) return `<div class="card vazio">Nenhum dado ainda. ${MODO === 'local' ? 'Abra a sua planilha no aviso acima.' : 'Entre com Google e importe a planilha em <a href="#config">Configurações</a>.'}</div>`;
  const A = calcAsfalto(), C = calcConcreto();
  const faltas = A.linhas.filter(l => l.sobra < 0).length + C.linhas.filter(l => l.necessario > 0 && l.sobra < 0).length;
  const statusA = l => l.disp <= 0 ? 'SEM ESTOQUE' : (l.dias != null && l.dias < 3 ? 'CRÍTICO' : 'OK');
  return `
  <div class="kpis">
    ${kpi('CBUQ produzido', fmt(A.total), 't', `${A.dias} dias de produção`)}
    ${kpi('Média diária CBUQ', fmt(A.media), 't/dia', 'média dos dias lançados')}
    ${kpi('Concreto produzido', fmt(C.total, 0), 'm³', `${C.dias} dias de produção`)}
    ${kpi('Autonomia asfalto', fmt(A.possivel, 0), 't CBUQ', `≈ ${fmt(A.diasPossivel)} dias · limitado por: <b>${esc(A.limitante)}</b>`, A.diasPossivel < 3 ? 'bad' : A.diasPossivel < 5 ? 'warn' : '')}
    ${kpi('Autonomia concreto', C.possivel != null ? fmt(C.possivel, 0) : '–', 'm³', C.possivel != null ? `limitado por: <b>${esc(C.limitante)}</b>` : 'informe a produção planejada em Configurações')}
    ${kpi('Materiais em falta', faltas, '', 'na produção planejada', faltas ? 'bad' : '')}
  </div>

  <div class="grid g2">
    <div class="card">
      <h2><span class="us" style="background:var(--asf)"></span>Usina de Asfalto (KM 841) — estoque atual</h2>
      <div class="tw"><table>
        <tr><th>Material</th><th class="n">Disponível (t)</th><th class="n">Dá p/ produzir (t CBUQ)</th><th class="n">Dias</th><th>Status</th></tr>
        ${A.linhas.map(l => `<tr><td>${esc(l.material)}</td>${n(l.disp)}${n(l.daP, 0)}${n(l.dias)}<td>${tag(statusA(l))}</td></tr>`).join('')}
      </table></div>
      <p class="nota">Estoque = drone de ${fdata(A.desde)} + entradas − enviado p/ concreto − consumo do CBUQ desde essa data (pelo traço).</p>
    </div>
    <div class="card">
      <h2><span class="us" style="background:var(--conc)"></span>Usina de Concreto (KM 825) — estoque atual</h2>
      <div class="tw"><table>
        <tr><th>Material</th><th>Un.</th><th class="n">Disponível</th><th class="n">Dá p/ produzir (m³)</th><th class="n">Betonadas</th><th>Status</th></tr>
        ${C.linhas.map(l => `<tr><td>${l.nome}</td><td>${l.un}</td>${n(l.disp, 0)}${n(l.daP, 0)}${n(l.bt, 0)}<td>${tag(l.disp <= 0 ? 'SEM ESTOQUE' : 'OK')}</td></tr>`).join('')}
      </table></div>
      <p class="nota">Estoque = drone de ${fdata(C.desde)} (areia, brita e pedrisco) ou valor informado (cimento e aditivos) + entradas − consumo das betonadas desde essa data.</p>
    </div>
  </div>

  <div class="grid g2">
    <div class="card">
      <h2>Produção planejada × material — Asfalto (${fmt(D.params.producaoPlanejadaCBUQ, 0)} t CBUQ ≈ ${fmt(A.media ? D.params.producaoPlanejadaCBUQ / A.media : 0)} dias)</h2>
      <div class="tw"><table>
        <tr><th>Material</th><th class="n">Necessário (t)</th><th class="n">Disponível (t)</th><th class="n">Sobra / (Falta)</th><th>Situação</th></tr>
        ${A.linhas.map(l => `<tr><td>${esc(l.material)}</td>${n(l.necessario)}${n(l.disp)}${n(l.sobra)}<td>${tag(l.sobra >= 0 ? 'OK' : 'FALTA')}</td></tr>`).join('')}
      </table></div>
    </div>
    <div class="card">
      <h2>Produção planejada × material — Concreto (${fmt(C.totalPlan, 0)} m³ ≈ ${fmt(C.totalPlan / (D.params.m3PorBetonada || 8), 0)} betonadas)</h2>
      <div class="tw"><table>
        <tr><th>Material</th><th>Un.</th><th class="n">Necessário</th><th class="n">Disponível</th><th class="n">Sobra / (Falta)</th><th>Situação</th></tr>
        ${C.linhas.map(l => `<tr><td>${l.nome}</td><td>${l.un}</td>${n(l.necessario, 0)}${n(l.disp, 0)}${n(l.sobra, 0)}<td>${tag(l.sobra >= 0 ? 'OK' : 'FALTA')}</td></tr>`).join('')}
      </table></div>
      ${C.totalPlan ? '' : '<p class="nota">Nenhuma produção de concreto planejada. Informe os m³ por elemento em Configurações.</p>'}
    </div>
  </div>
  ${graficoProducao(14)}`;
}

function graficoProducao(ult) {
  const a = porDia(D.producao_cbuq, 't'), c = porDia(D.producao_concreto, 'm3');
  const datas = [...new Set([...Object.keys(a), ...Object.keys(c)])].sort();
  const sel = ult ? datas.slice(-ult) : datas;
  const ma = Math.max(1, ...sel.map(d => a[d] || 0)), mc = Math.max(1, ...sel.map(d => c[d] || 0));
  return `<div class="card"><h2>Produção por dia${ult ? ` (últimos ${sel.length} dias)` : ''}</h2>
    <div class="barra" style="font-weight:700"><span>Data</span><span><span class="us" style="background:var(--asf)"></span>CBUQ (t)</span><span><span class="us" style="background:var(--conc)"></span>Concreto (m³)</span></div>
    <div class="barras">${sel.map(d => `<div class="barra"><span>${fdata(d).slice(0, 5)}</span>
      <div style="display:flex;gap:6px;align-items:center"><div class="t a" style="width:${(a[d] || 0) / ma * 80}%"></div><span>${fmt(a[d] || 0)}</span></div>
      <div style="display:flex;gap:6px;align-items:center"><div class="t c" style="width:${(c[d] || 0) / mc * 80}%"></div><span>${fmt(c[d] || 0, 0)}</span></div></div>`).join('') || '<div class="vazio">Sem produção lançada.</div>'}</div></div>`;
}

function producao() {
  const cb = [...D.producao_cbuq].sort((x, y) => y.data.localeCompare(x.data));
  const co = [...D.producao_concreto].sort((x, y) => y.data.localeCompare(x.data));
  const t = k => soma(co, p => num(p[k]));
  return `
  <div class="grid g2">
    <div class="card">
      <h2>CBUQ — produção diária</h2>
      <form class="lanc so-editor" data-form="producao_cbuq">
        <label>Data<input type="date" name="data" value="${hoje()}" required></label>
        <label>Quantidade (t)<input type="number" step="any" name="t" required></label>
        <button class="btn">Lançar</button>
      </form>
      <div class="tw"><table><tr><th>Data</th><th class="n">Quantidade (t)</th>${thX()}</tr>
        ${cb.map(p => `<tr><td>${fdata(p.data)}</td>${n(p.t)}${btnX('producao_cbuq', p.id)}</tr>`).join('')}
        <tr class="tot"><td>Total</td>${n(soma(cb, p => num(p.t)))}</tr></table></div>
    </div>
    <div class="card">
      <h2>Concreto — betonadas</h2>
      <form class="lanc so-editor" data-form="producao_concreto">
        <label>Data<input type="date" name="data" value="${hoje()}" required></label>
        <label>Volume (m³)<input type="number" step="any" name="m3" required></label>
        <label>Cimento (kg)<input type="number" step="any" name="cimento"></label>
        <label>Areia (kg)<input type="number" step="any" name="areia"></label>
        <label>Brita 1 (kg)<input type="number" step="any" name="brita1"></label>
        <label>Brita 0 (kg)<input type="number" step="any" name="brita0"></label>
        <label>Aditivo 1 (L)<input type="number" step="any" name="aditivo1"></label>
        <label>Aditivo 2 (L)<input type="number" step="any" name="aditivo2"></label>
        <button class="btn">Lançar</button>
      </form>
      <div class="tw"><table><tr><th>Data</th><th class="n">m³</th><th class="n">Cimento kg</th><th class="n">Areia kg</th><th class="n">Brita 1 kg</th><th class="n">Brita 0 kg</th><th class="n">Adit. 1 L</th><th class="n">Adit. 2 L</th>${thX()}</tr>
        ${co.map(p => `<tr><td>${fdata(p.data)}</td>${n(p.m3, 0)}${n(p.cimento, 0)}${n(p.areia, 0)}${n(p.brita1, 0)}${n(p.brita0, 0)}${n(p.aditivo1, 0)}${n(p.aditivo2, 0)}${btnX('producao_concreto', p.id)}</tr>`).join('')}
        <tr class="tot"><td>Total</td>${n(t('m3'), 0)}${n(t('cimento'), 0)}${n(t('areia'), 0)}${n(t('brita1'), 0)}${n(t('brita0'), 0)}${n(t('aditivo1'), 0)}${n(t('aditivo2'), 0)}</tr></table></div>
    </div>
  </div>
  ${graficoProducao(0)}`;
}

let filtro = { usina: '', fornecedor: '', material: '', busca: '' };
function entradas() {
  const forn = [...new Set(D.entradas.map(e => e.fornecedor).filter(Boolean))].sort();
  const mats = [...new Set(D.entradas.map(e => e.material).filter(Boolean))].sort();
  const lst = D.entradas.filter(e => (!filtro.usina || e.usina === filtro.usina) && (!filtro.fornecedor || e.fornecedor === filtro.fornecedor) && (!filtro.material || e.material === filtro.material)
    && (!filtro.busca || norm([e.nf, e.obs, e.transporte, e.fornecedor, e.material].join(' ')).includes(norm(filtro.busca))))
    .sort((a, b) => b.data.localeCompare(a.data));
  const opt = (arr, v) => arr.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');

  // resumo fornecedor × material (asfalto)
  const asf = D.entradas.filter(e => e.usina === 'asfalto');
  const fA = [...new Set(asf.map(e => e.fornecedor || '(sem)'))].sort(), mA = [...new Set(asf.map(e => e.material))];
  const s = (f, m) => soma(asf.filter(e => (e.fornecedor || '(sem)') === f && e.material === m), e => num(e.qtd));
  // resumo mensal
  const meses = [...new Set(D.entradas.map(e => e.data.slice(0, 7)))].sort();
  const mT = [...new Set(D.entradas.map(e => e.material))];
  const sm = (ym, m) => soma(D.entradas.filter(e => e.data.startsWith(ym) && e.material === m), e => num(e.qtd));

  return `
  <div class="card">
    <h2>Lançar entrada de material</h2>
    <form class="lanc so-editor" data-form="entradas">
      <label>Usina<select name="usina"><option value="asfalto">KM 841 (Asfalto)</option><option value="concreto">KM 825 (Concreto)</option></select></label>
      <label>Data<input type="date" name="data" value="${hoje()}" required></label>
      <label>Fornecedor / Pedreira<input name="fornecedor" list="lfor" required></label>
      <label>Material<input name="material" list="lmat" required></label>
      <label>Nota fiscal<input name="nf"></label>
      <label>Transporte<input name="transporte"></label>
      <label>Quantidade (t)<input type="number" step="any" name="qtd" required></label>
      <label>OBS<input name="obs"></label>
      <button class="btn">Lançar</button>
      <datalist id="lfor">${forn.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
      <datalist id="lmat">${mats.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
    </form>
    <p class="nota so-editor">Para a usina de concreto, cimento entra em <b>t</b> e aditivos em <b>L</b> (como na planilha).</p>
    <div class="filtros">
      <label>Usina<select id="fUsina"><option value="">Todas</option><option value="asfalto" ${filtro.usina === 'asfalto' ? 'selected' : ''}>KM 841 (Asfalto)</option><option value="concreto" ${filtro.usina === 'concreto' ? 'selected' : ''}>KM 825 (Concreto)</option></select></label>
      <label>Fornecedor<select id="fForn"><option value="">Todos</option>${opt(forn, filtro.fornecedor)}</select></label>
      <label>Material<select id="fMat"><option value="">Todos</option>${opt(mats, filtro.material)}</select></label>
      <label>Pesquisar<input type="search" id="fBusca" placeholder="NF, OBS, transporte…" value="${esc(filtro.busca)}"></label>
      <button class="btn sec" id="btnExcel" type="button">Exportar para Excel</button>
    </div>
    <div class="tw"><table><tr><th>Data</th><th>Usina</th><th>Fornecedor</th><th>Material</th><th>NF</th><th>Transporte</th><th class="n">Qtd (t)</th><th>OBS</th>${thX()}</tr>
      ${lst.map(e => `<tr><td>${fdata(e.data)}</td><td>${e.usina === 'asfalto' ? 'KM 841' : 'KM 825'}</td><td>${esc(e.fornecedor)}</td><td>${esc(e.material)}</td><td>${esc(e.nf)}</td><td>${esc(e.transporte)}</td>${n(e.qtd, 2)}<td>${esc(e.obs)}</td>${btnX('entradas', e.id)}</tr>`).join('')}
      <tr class="tot"><td colspan="6">${lst.length} lançamento(s)</td>${n(soma(lst, e => num(e.qtd)), 2)}<td></td></tr></table></div>
  </div>
  <div class="grid g2">
    <div class="card"><h2>Usina de Asfalto — por material e fornecedor (t)</h2><div class="tw"><table>
      <tr><th>Material</th>${fA.map(f => `<th class="n">${esc(f)}</th>`).join('')}<th class="n">Total</th></tr>
      ${mA.map(m => `<tr><td>${esc(m)}</td>${fA.map(f => n(s(f, m))).join('')}${n(soma(fA, f => s(f, m)))}</tr>`).join('')}
      <tr class="tot"><td>Total</td>${fA.map(f => n(soma(mA, m => s(f, m)))).join('')}${n(soma(asf, e => num(e.qtd)))}</tr></table></div></div>
    <div class="card"><h2>Resumo mensal recebido — as duas usinas (t / L)</h2><div class="tw"><table>
      <tr><th>Mês</th>${mT.map(m => `<th class="n">${esc(m)}</th>`).join('')}</tr>
      ${meses.map(ym => `<tr><td>${MESES[+ym.slice(5) - 1]}/${ym.slice(0, 4)}</td>${mT.map(m => n(sm(ym, m))).join('')}</tr>`).join('')}</table></div></div>
  </div>`;
}

function pedidos() {
  const L = calcPedidos();
  const t = k => soma(L, p => num(p[k]));
  return `<div class="card">
    <h2>Pedidos por pedreira e saldo</h2>
    <form class="lanc so-editor" data-form="pedidos">
      <label>Pedreira<input name="fornecedor" required></label>
      <label>Material<input name="material" required></label>
      <label>Pedido (t)<input type="number" step="any" name="pedido"></label>
      <label>Entregue antes do controle (t)<input type="number" step="any" name="entregueAnterior" value="0"></label>
      <button class="btn">Adicionar pedido</button>
    </form>
    <div class="tw"><table><tr><th>Pedreira</th><th>Material</th><th class="n">Pedido</th><th class="n">Entregue anterior</th><th class="n">Lançado no controle</th><th class="n">Entregue total</th><th class="n">Saldo</th><th>% entregue</th>${thX()}</tr>
      ${L.map(p => `<tr><td>${esc(p.fornecedor)}</td><td>${esc(p.material)}</td>${n(p.pedido, 0)}${n(p.entregueAnterior)}${n(p.lancado)}${n(p.entregue)}${n(p.saldo)}
        <td>${p.pedido ? `<div style="background:#e5e7eb;border-radius:3px;width:90px;height:8px;display:inline-block;vertical-align:middle"><div style="height:8px;border-radius:3px;width:${Math.min(100, p.entregue / p.pedido * 100)}%;background:${p.saldo < 0 ? 'var(--bad)' : 'var(--pri)'}"></div></div> ${fmt(p.entregue / p.pedido * 100, 0)}%` : 'sem pedido'}</td>${btnX('pedidos', p.id)}</tr>`).join('')}
      <tr class="tot"><td colspan="2">Total</td>${n(t('pedido'), 0)}${n(t('entregueAnterior'))}${n(t('lancado'))}${n(t('entregue'))}${n(soma(L.filter(p => p.saldo != null), p => p.saldo))}<td></td></tr></table></div>
    <p class="nota">Lançado no controle = soma das entradas da usina de asfalto daquela pedreira e material. Saldo = pedido − entregue anterior − lançado. Saldo negativo = entregou mais que o pedido.</p>
  </div>`;
}

function drone() {
  const lst = [...D.drone].sort((a, b) => b.data.localeCompare(a.data) || a.usina.localeCompare(b.usina));
  return `<div class="card">
    <h2>Aerolevantamento (drone) — estoque medido nas usinas</h2>
    <form class="lanc so-editor" data-form="drone">
      <label>Data<input type="date" name="data" value="${hoje()}" required></label>
      <label>Usina<select name="usina"><option value="asfalto">KM 841 (Asfalto)</option><option value="concreto">KM 825 (Concreto)</option></select></label>
      <label>Material<input name="material" list="ldm" required><datalist id="ldm"><option value="Pedrisco"><option value="Brita 1"><option value="Pó de Pedra"><option value="Areia"></datalist></label>
      <label>Origem<input name="origem"></label>
      <label>Above (m³)<input type="number" step="any" name="above" required></label>
      <button class="btn">Lançar</button>
    </form>
    <p class="nota so-editor">Volume (t) = m³ × ${fmt(D.params.densidadeDrone, 2)} (calculado ao lançar). O último drone de cada usina é o ponto de partida do estoque.</p>
    <div class="tw"><table><tr><th>Data</th><th>Usina</th><th>Material</th><th>Origem</th><th class="n">Above (m³)</th><th class="n">Volume (t)</th>${thX()}</tr>
      ${lst.map(d => `<tr><td>${fdata(d.data)}</td><td>${d.usina === 'asfalto' ? 'KM 841 (Asfalto)' : 'KM 825 (Concreto)'}</td><td>${esc(d.material)}</td><td>${esc(d.origem)}</td>${n(d.above, 3)}${n(d.t, 2)}${btnX('drone', d.id)}</tr>`).join('')}</table></div>
  </div>`;
}

function frentes() {
  const L = D.frentes;
  return `<div class="card"><h2>Massa a executar por frente (t)</h2>
    <form class="lanc so-editor" data-form="frentes">
      <label>Frente<input name="frente" required></label>
      <label>Massa (t)<input type="number" step="any" name="massa" required></label>
      <button class="btn">Adicionar</button>
    </form>
    <div class="tw"><table><tr><th>Frente</th><th class="n">Massa (t)</th>${thX()}</tr>
      ${L.map(f => `<tr><td>${esc(f.frente)}</td>${n(f.massa, 2)}${btnX('frentes', f.id)}</tr>`).join('')}
      <tr class="tot"><td>Total a executar</td>${n(soma(L, f => num(f.massa)), 2)}</tr></table></div>
    <p class="nota">Com a média de ${fmt(calcAsfalto().media)} t/dia de CBUQ, isso dá ≈ ${fmt(soma(L, f => num(f.massa)) / (calcAsfalto().media || 1))} dias de produção.</p></div>`;
}

function config() {
  const P = D.params;
  const inp = (path, v, step = 'any') => `<input type="number" step="${step}" data-param="${path}" value="${v ?? ''}">`;
  return `
  ${MODO === 'firebase' ? `<div class="card so-editor">
    <h2>Importar a planilha para o site</h2>
    <p>Lê o arquivo <b>.xlsx</b> (mesmo modelo do "controle material") e <b>substitui</b> todos os dados do site por ele: entradas, produção, drone, pedidos, frentes e parâmetros.</p>
    <input type="file" id="arqImport" accept=".xlsx,.xlsm,.xls"> <button class="btn perigo" id="btnImport" type="button">Importar e substituir</button>
    <div id="logImport" class="nota"></div>
  </div>` : ''}
  <div class="card">
    <h2>Parâmetros de cálculo</h2>
    <p class="nota" style="margin-top:0">${MODO === 'firebase' ? 'Só quem está logado com e-mail autorizado consegue alterar.' : 'No modo local, as alterações valem só nesta tela.'}</p>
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
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'fUsina') { filtro.usina = t.value; render(); }
  if (t.id === 'fForn') { filtro.fornecedor = t.value; render(); }
  if (t.id === 'fMat') { filtro.material = t.value; render(); }
  if (t.dataset.param) salvarParam(t.dataset.param, t.value);
});
document.addEventListener('input', e => { if (e.target.id === 'fBusca') { filtro.busca = e.target.value; render(); } });

document.addEventListener('click', async e => {
  const t = e.target;
  if (t.dataset.del) {
    if (!confirm('Excluir este lançamento?')) return;
    try { await db.collection(t.dataset.del).doc(t.dataset.id).delete(); } catch (err) { erro(err); }
  }
  if (t.id === 'btnExcel') exportarExcel();
  if (t.id === 'btnImport') importar();
  if (t.id === 'btnEntrar') entrar();
  if (t.id === 'btnSair') firebase.auth().signOut();
});

document.addEventListener('submit', async e => {
  const f = e.target; if (!f.dataset.form) return;
  e.preventDefault();
  const col = f.dataset.form, o = {};
  new FormData(f).forEach((v, k) => { o[k] = f.elements[k].type === 'number' ? (v === '' ? (k === 'pedido' ? '' : 0) : num(v)) : String(v).trim(); });
  if (col === 'drone') o.t = +(num(o.above) * num(D.params.densidadeDrone)).toFixed(4);
  o.criadoEm = firebase.firestore.FieldValue.serverTimestamp();
  o.criadoPor = usuario ? usuario.email : '';
  const btn = f.querySelector('button'); btn.disabled = true;
  try { await db.collection(col).add(o); f.reset(); f.querySelectorAll('input[type=date]').forEach(i => i.value = hoje()); }
  catch (err) { erro(err); }
  btn.disabled = false;
});

function salvarParam(path, valor) {
  const P = structuredClone(D.params);
  let pct = false; if (path.endsWith('%')) { pct = true; path = path.slice(0, -1); }
  const parts = path.split('.'); let o = P;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
  o[parts.at(-1)] = pct ? num(valor) / 100 : num(valor);
  if (MODO === 'firebase') db.collection('config').doc('parametros').set(P).catch(erro);
  else { D.params = P; render(); }
}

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
    const av = $('#aviso');
    av.hidden = !!u;
    if (!u) av.innerHTML = 'Modo de consulta. Para lançar, editar ou importar dados, clique em <b>Entrar com Google</b> com um e-mail autorizado.';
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
}

window.addEventListener('hashchange', render);
window.__painel = { lerPlanilha, calcAsfalto, calcConcreto, calcPedidos, setDados: d => { D = d; render(); } };

if (window.FB_CONFIG && window.FB_CONFIG.apiKey) iniciarFirebase(); else modoLocal();
})();
