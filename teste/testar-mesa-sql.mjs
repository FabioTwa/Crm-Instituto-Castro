// Teste do SQL 77 (Mesa do Diretor + Guardião) num Postgres de verdade que roda em memória (PGlite).
//
// O banco de verdade tem centenas de tabelas; aqui só entram as que o SQL 77 lê, com DADOS FICTÍCIOS
// gerados em relação a hoje. O SQL 65 (ic_painel_config, ic_painel_fora_horario) é o do repositório.
// O que se prova: o arquivo roda (e roda de novo sem erro), o fechamento diário grava e é idempotente,
// a regra da agenda inteira (diferença entre fotos, fim de semana na sexta) bate com a conta, a
// fórmula das alavancas bate, quem não tem acesso não lê, anon não executa, nada de dado pessoal
// sai no JSON e o Guardião lê/grava/marca.
//
// Preparação: uma pasta com @electric-sql/pglite instalado (a mesma IC_E2E_VENDOR dos outros testes).
// Execução, na raiz do repositório:
//   IC_E2E_VENDOR=/caminho/vendor node teste/testar-mesa-sql.mjs
//   IC_MESA_FIXTURE=/caminho/mesa.json  (opcional) grava o JSON de ic_mesa, para o teste de tela.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = process.env.IC_E2E_VENDOR;
if (!VENDOR) { console.log('uso: IC_E2E_VENDOR=<pasta> node teste/testar-mesa-sql.mjs'); process.exit(2); }
const require = createRequire(path.join(VENDOR, 'package.json'));
const { PGlite } = await import(pathToFileURL(require.resolve('@electric-sql/pglite')).href);

let falhas = 0;
const ok = (c, msg) => { if (c) console.log('  ok   ' + msg); else { falhas++; console.log('  FALHOU ' + msg); } };
const perto = (a, b, tol = 0.11) => a != null && b != null && Math.abs(Number(a) - Number(b)) <= tol;

const db = new PGlite();
const q = async (sql, params) => (await db.query(sql, params)).rows;
const um = async (sql, params) => (await q(sql, params))[0];

// ---------------------------------------------------------------------------------- esquema mínimo
await db.exec(`
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
  end $$;
  create table public.users (id text primary key, email text, status text default 'ativo');
  create table public.ic_painel_acesso (user_id text primary key);
  create table public.ic_sites_acesso (user_id text primary key, sistema boolean not null default false);
  create table public.audit_log_critico (id bigserial primary key, tabela text, operacao text, registro_id text, user_id text, dados_antes jsonb, dados_depois jsonb);
  create function public.ic_usuario_atual() returns public.users language sql stable as $$
    select u.* from public.users u where u.email = nullif(current_setting('ic.email', true), '') limit 1 $$;
  create function public.ic_painel_tem_acesso() returns boolean language sql stable as $$
    select coalesce((select true from public.ic_usuario_atual() u join public.ic_painel_acesso a on a.user_id = u.id where u.id is not null), false) $$;
  create function public.ic_sistema_tem_acesso() returns boolean language sql stable as $$
    select coalesce((select a.sistema from public.ic_usuario_atual() u join public.ic_sites_acesso a on a.user_id = u.id where u.id is not null), false) $$;
  create table public.clientes_crm (
    id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now(), lead_chegou_em timestamptz,
    primeira_resposta_em timestamptz, deleted_at timestamptz, mesclado_para uuid, nome text, telefone text);
  create table public.ia_handoffs (id uuid primary key default gen_random_uuid(), cliente_crm_id uuid, motivo text, criado_em timestamptz not null default now(), atendido_em timestamptz);
  create table public.ic_alertas_reclamacao (id uuid primary key default gen_random_uuid(), recebida_em timestamptz, criado_em timestamptz not null default now(), nome text, telefone text);
  create table public.ic_sc_agendamentos (codigo text not null, cliente_crm_id uuid not null, inicio timestamptz, status text not null, criado_sc timestamptz, primary key (codigo, cliente_crm_id));
  create table public.ic_sc_importacoes (id uuid primary key default gen_random_uuid(), criado_em timestamptz not null default now(), periodo_ini date not null, periodo_fim date not null default current_date, linhas int not null default 0, por_status jsonb not null default '{}'::jsonb);
  create table public.ic_totem_exportacoes (id uuid primary key default gen_random_uuid(), criada_em timestamptz not null default now(), status text not null default 'ok');
  create table public.ic_totem_agendamentos (id uuid primary key default gen_random_uuid(), exportacao_id uuid not null, codigo text not null, inicio timestamptz, convenio text, status text);
`);
// SQL 65 do repositório: ic_painel_config e ic_painel_fora_horario (o resto só roda quando chamado).
await db.exec(fs.readFileSync(path.join(RAIZ, 'supabase/sql/65_ic_painel_dono.sql'), 'utf8'));

// ---------------------------------------------------------------------------------- dados fictícios
const SP = 'America/Sao_Paulo';
const iso = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: SP }).format(d);
const hoje = iso(new Date());
const somar = (dia, n) => { const d = new Date(dia + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (dia) => new Date(dia + 'T12:00:00Z').getUTCDay(); // 0 dom ... 6 sáb
const ts = (dia, hh, mm = 0) => `${dia}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00-03:00`;

let nCards = 0, nRespondidos = 0, nFora = 0;
const porDia = {};
for (let i = 21; i >= 1; i--) {
    const dia = somar(hoje, -i);
    const n = (i % 4) + 1;
    for (let k = 0; k < n; k++) {
        const fora = k === 1;                       // um por dia chega à noite (fora do horário)
        const chegou = ts(dia, fora ? 21 : 10 + k, k * 7);
        const responde = !(i % 5 === 0 && k === 0);  // alguns nunca respondidos
        const seg = fora ? 90 : 25 + 10 * k;
        await q(`insert into public.clientes_crm (lead_chegou_em, primeira_resposta_em, nome, telefone)
                 values ($1::timestamptz, case when $2 then $1::timestamptz + ($3 || ' seconds')::interval end, 'Nome Ficticio', '11999990000')`, [chegou, responde, String(seg)]);
        nCards++; if (responde) nRespondidos++;
        if (fora || dow(dia) === 0 || dow(dia) === 6) nFora++; // a regra da clínica: seg-qui 8h-19h, sex 8h-18h
        porDia[dia] = (porDia[dia] || 0) + 1;
    }
}
const ids = (await q('select id from public.clientes_crm order by lead_chegou_em')).map((r) => r.id);
// pedidos de consulta, uma urgência, uma passagem aberta e um pedido parado há mais de 24 h
for (let i = 18; i >= 1; i -= 3) await q(`insert into public.ia_handoffs (motivo, criado_em, atendido_em) values ('agendamento_confirmado', $1::timestamptz, $1::timestamptz + interval '2 hours')`, [ts(somar(hoje, -i), 15)]);
await q(`insert into public.ia_handoffs (motivo, criado_em) values ('agendamento_confirmado', $1::timestamptz)`, [ts(somar(hoje, -3), 16)]);
await q(`insert into public.ia_handoffs (motivo, criado_em) values ('urgencia', $1::timestamptz)`, [ts(somar(hoje, -2), 11)]);
await q(`insert into public.ia_handoffs (motivo, criado_em) values ('manual', now())`);
await q(`insert into public.ic_alertas_reclamacao (recebida_em) values ($1::timestamptz)`, [ts(somar(hoje, -4), 9)]);
// consultas no Support Clinic de pacientes do CRM
const sc = [['A1', -14, 'Atendido', -20], ['A2', -13, 'Atendido', -19], ['A3', -6, 'Atendido', -12], ['A4', -5, 'Faltou', -11], ['A5', -4, 'Cancelado', -9], ['A6', -3, 'Faltou', -8], ['A7', 2, 'Agendado', -1]];
for (let i = 0; i < sc.length; i++) await q(`insert into public.ic_sc_agendamentos (codigo, cliente_crm_id, inicio, status, criado_sc) values ($1, $2, $3::timestamptz, $4, $5::timestamptz)`,
    [sc[i][0], ids[i % ids.length], ts(somar(hoje, sc[i][1]), 14), sc[i][2], ts(somar(hoje, sc[i][3]), 9)]);
// retorno: o mesmo paciente com consulta atendida 40 dias antes de A3
await q(`insert into public.ic_sc_agendamentos (codigo, cliente_crm_id, inicio, status, criado_sc) values ('R0', $1, $2::timestamptz, 'Atendido', $3::timestamptz)`, [ids[2 % ids.length], ts(somar(hoje, -46), 14), ts(somar(hoje, -50), 9)]);
// retorno vencido: outro paciente, atendido há 40 dias e sem consulta nova
await q(`insert into public.ic_sc_agendamentos (codigo, cliente_crm_id, inicio, status, criado_sc) values ('V1', $1, $2::timestamptz, 'Atendido', $3::timestamptz)`, [ids[8 % ids.length], ts(somar(hoje, -40), 14), ts(somar(hoje, -45), 9)]);
// fotos diárias do robô: a agenda inteira cresce todo dia (inclusive sábado e domingo, com baixas atrasadas)
const periodoIni = somar(hoje, -40);
let a = 100, f = 8, c = 10;
const esperado = {}; // o que cada foto acrescenta ao dia anterior, já com o fim de semana na sexta
for (let i = 12; i >= 0; i--) {
    const dia = somar(hoje, -i);
    const da = 3 + (i % 5), df = i % 3, dc = i % 2;
    if (i < 12) {
        a += da; f += df; c += dc;
        let alvo = somar(dia, -1);
        if (dow(alvo) === 6) alvo = somar(alvo, -1); else if (dow(alvo) === 0) alvo = somar(alvo, -2);
        esperado[alvo] = esperado[alvo] || { a: 0, f: 0, c: 0 };
        esperado[alvo].a += da; esperado[alvo].f += df; esperado[alvo].c += dc;
    }
    await q(`insert into public.ic_sc_importacoes (criado_em, periodo_ini, por_status) values ($1::timestamptz, $2::date, $3::jsonb)`,
        [ts(dia, 6, 30), periodoIni, JSON.stringify({ Atendido: a, Faltou: f, Cancelado: c - 3, Desmarcado: 3, Agendado: 40 })]);
}
// agenda de hoje exportada pelo totem (convênios)
const ex = (await um(`insert into public.ic_totem_exportacoes (criada_em, status) values (now(), 'ok') returning id`)).id;
const conv = [['Porto seguro', 'Atendido'], ['Porto seguro', 'Faltou'], ['Seguros Unimed', 'Atendido'], ['Particular', 'Atendido'], [null, 'Agendado'], ['Amil', 'Agendado']];
for (let i = 0; i < conv.length; i++) await q(`insert into public.ic_totem_agendamentos (exportacao_id, codigo, inicio, convenio, status) values ($1, $2, $3::timestamptz, $4, $5)`, [ex, 'T' + i, ts(hoje, 9 + i), conv[i][0], conv[i][1]]);
// quem tem acesso
await q(`insert into public.users (id, email) values ('u1', 'dono@exemplo.invalid'), ('u2', 'recepcao@exemplo.invalid'), ('u3', 'sem@exemplo.invalid'), ('u4', 'sistema@exemplo.invalid')`);
await q(`insert into public.ic_painel_acesso values ('u1')`);
await q(`insert into public.ic_sites_acesso values ('u4', true), ('u2', false)`);

// ---------------------------------------------------------------------------------- aplicar o SQL 77 (duas vezes)
console.log('SQL 77');
const sql77 = fs.readFileSync(path.join(RAIZ, 'supabase/sql/77_ic_mesa_diretor.sql'), 'utf8');
try { await db.exec(sql77); ok(true, 'aplica sem erro'); } catch (e) { ok(false, 'aplica sem erro: ' + e.message); process.exit(1); }
try { await db.exec(sql77); ok(true, 'aplica de novo sem erro (idempotente)'); } catch (e) { ok(false, 'idempotente: ' + e.message); process.exit(1); }

// ---------------------------------------------------------------------------------- histórico diário
console.log('Histórico diário (ic_mesa_diario)');
const n = Number((await um('select count(*) n from public.ic_mesa_diario')).n);
ok(n >= 21, `preencheu os dias para trás (${n} dias)`);
ok(Number((await um('select count(*) n from public.ic_mesa_diario where dia >= $1::date', [hoje])).n) === 0, 'não grava o dia de hoje no preenchimento (ainda não terminou)');
const somaContatos = Number((await um('select sum(contatos) s from public.ic_mesa_diario')).s);
ok(somaContatos === nCards, `soma de contatos = cards inseridos (${somaContatos} = ${nCards})`);
ok(Number((await um('select sum(respondidos) s from public.ic_mesa_diario')).s) === nRespondidos, 'soma de respondidos confere');
ok(Number((await um('select sum(fora_horario) s from public.ic_mesa_diario')).s) === nFora, 'soma de fora do horário confere');
// agenda inteira: dia a dia, igual à conta feita aqui
let confere = true, vistos = 0;
for (const [dia, e] of Object.entries(esperado)) {
    if (dia >= hoje) continue;
    const r = await um('select realizadas, faltas, cancelamentos from public.ic_mesa_diario where dia = $1::date', [dia]);
    vistos++;
    if (!r || r.realizadas !== e.a || r.faltas !== e.f || r.cancelamentos !== e.c) { confere = false; console.log('    dia', dia, 'esperado', e, 'obtido', r); }
}
ok(confere && vistos > 5, `realizadas, faltas e cancelamentos por dia = diferença entre as fotos (${vistos} dias, fim de semana na sexta)`);
ok(Number((await um(`select count(*) n from public.ic_mesa_diario where extract(isodow from dia) in (6, 7) and coalesce(realizadas, 0) > 0`)).n) === 0, 'sábado e domingo ficam zerados (baixas vão para a sexta)');
const antes = await um(`select count(*) n from public.ic_mesa_diario where dia < $1::date - 13 and realizadas is not null`, [hoje]);
ok(Number(antes.n) === 0, 'antes da primeira foto, "realizadas" fica vazio (null), não zero');
ok(Number((await um(`select retornos from public.ic_mesa_diario where dia = $1::date`, [somar(hoje, -6)])).retornos) === 1, 'retorno (a partir do 32º dia) é contado');
// idempotência do fechamento e dia futuro
const antesFechar = Number((await um('select count(*) n from public.ic_mesa_diario')).n);
await q(`select public.ic_mesa_fechar_dia($1::date)`, [somar(hoje, -1)]); await q(`select public.ic_mesa_fechar_dia($1::date)`, [somar(hoje, -1)]);
ok(Number((await um('select count(*) n from public.ic_mesa_diario')).n) === antesFechar, 'fechar o mesmo dia duas vezes não duplica');
let futuro = false; try { await q(`select public.ic_mesa_fechar_dia($1::date)`, [somar(hoje, 1)]); } catch { futuro = true; }
ok(futuro, 'não fecha dia no futuro');
await q('select public.ic_mesa_fechar_recentes()');
ok(Number((await um('select count(*) n from public.ic_mesa_diario where dia = $1::date', [hoje])).n) === 1, 'fechar_recentes grava hoje (e regrava os 2 anteriores)');
await q('delete from public.ic_mesa_diario where dia = $1::date', [hoje]);

// ---------------------------------------------------------------------------------- a Mesa
console.log('Mesa (ic_mesa_calcular)');
const m = (await um(`select public.ic_mesa_calcular($1::date, $2::date, 'IC', true) j`, [somar(hoje, -13), hoje])).j;
const contatosPeriodo = Object.entries(porDia).filter(([d]) => d >= somar(hoje, -13) && d <= hoje).reduce((s, [, v]) => s + v, 0);
ok(m.atual.contatos === contatosPeriodo, `contatos do período (${m.atual.contatos} = ${contatosPeriodo})`);
ok(m.periodo.dias === 14 && m.periodo_anterior.fim === somar(hoje, -14), 'período anterior tem o mesmo tamanho e termina na véspera');
ok(m.funil.length === 6 && m.funil.map((x) => x.id).join() === 'contatos,respondidos,pedidos,agendados,compareceram,voltaram', 'funil com as 6 etapas, na ordem');
const real7 = Object.entries(esperado).filter(([d]) => d >= somar(hoje, -6) && d < hoje).reduce((s, [, e]) => s + e.a, 0);
ok(m.norte.realizadas_semana === real7, `norte: realizadas nos últimos 7 dias (${m.norte.realizadas_semana} = ${real7})`);
ok(m.norte.desde != null && m.norte.serie_dia.length === 30 && m.norte.serie_semana.length === 8, 'norte: "desde", série de 30 dias e de 8 semanas');
ok(m.norte.serie_dia.some((d) => d.realizadas === null) && m.norte.serie_dia.some((d) => d.realizadas !== null), 'dias sem leitura aparecem como null (a tela diz "contando desde")');
// fórmula das alavancas: extras = base da etapa x (meta / taxa atual - 1), com a taxa SEM arredondar;
// crescimento = extras / realizadas_30d (a clínica inteira)
// (a tela mostra a taxa com 1 casa; a conta é feita com as contagens)
const A = m.atual;
const taxas = { resposta: A.respondidos / A.contatos * 100, conversao: A.agendados / A.contatos * 100, comparecimento: A.realizadas / (A.realizadas + A.faltas) * 100 };
const base = m.norte.realizadas_30d;
let formulaOk = m.alavancas.length === 4;
for (const al of m.alavancas) {
    if (al.extras_mes != null) {
        const t = taxas[al.id];
        const bEtapa = Number(al.base_mes);
        formulaOk = formulaOk && bEtapa > 0 && perto(al.extras_mes, bEtapa * (al.meta / t - 1), 0.11)
            && perto(al.crescimento_pct, 100 * bEtapa * (al.meta / t - 1) / base, 0.11);
        // resposta e conversão só agem sobre o que vem do WhatsApp: a base nunca passa da agenda inteira
        if (al.id === 'resposta' || al.id === 'conversao') formulaOk = formulaOk && bEtapa <= base + 0.01;
    }
}
ok(formulaOk, 'alavancas: consultas ao alcance = base da etapa x (meta ÷ taxa atual − 1); % sobre a clínica inteira');
const ordem = m.alavancas.filter((x) => x.extras_mes != null).map((x) => x.extras_mes);
ok(ordem.every((v, i) => i === 0 || ordem[i - 1] >= v), 'alavancas em ordem do maior ganho para o menor');
const top3 = m.alavancas.filter((x) => x.extras_mes != null).slice(0, 3).reduce((s, x) => s + x.extras_mes, 0);
ok(m.resumo_ganho.extras_mes == null ? top3 === 0 : perto(m.resumo_ganho.extras_mes, top3, 0.2), 'resumo: soma das 3 maiores alavancas');
ok(m.alavancas.every((x) => x.meta == null || typeof x.meta_referencia === 'boolean'), 'toda meta diz se é "referência" ou da clínica');
// meta da clínica troca a referência
await q(`update public.ic_painel_config set meta_conversao_pct = 45 where id`);
const m2 = (await um(`select public.ic_mesa_calcular($1::date, $2::date) j`, [somar(hoje, -13), hoje])).j;
const cv = m2.alavancas.find((x) => x.id === 'conversao');
ok(cv.meta === 45 && cv.meta_referencia === false, 'meta salva pela clínica substitui a referência');
await q(`update public.ic_painel_config set meta_conversao_pct = null where id`);
// convênio x particular
ok(m.convenio.desde === hoje && m.convenio.total_agendados === 6, `convênio: "contando desde" hoje, 6 consultas`);
const gp = m.convenio.grupos.find((g) => g.grupo === 'Particular'), gc = m.convenio.grupos.find((g) => g.grupo === 'Convênios');
ok(gp && gp.agendados === 1 && gc && gc.agendados === 4, 'convênio: particular x convênios x "não informado" separados');
ok(m.convenio.top[0].convenio === 'Porto seguro' && m.convenio.top[0].pct_falta === 50, 'convênio: ranking e taxa de falta (1 de 2)');
ok(m.convenio.faltam.length === 3, 'convênio: lista o que ainda falta para as outras comparações');
ok(m.capacidade.ocupacao_pct === null, 'ocupação da agenda: sem horários livres ligados, fica vazio');
ok(m.escaparam_semana.pedidos_parados_24h === 1 && m.alertas.passagens_abertas === 2 && m.alertas.urgencias === 1, 'o que escapou e alertas contam o que está em aberto');
ok(m.escaparam_semana.retornos_vencidos >= 1, 'retornos vencidos (consultou há mais de 32 dias e não tem nova)');
const s = JSON.stringify(m);
ok(!/Nome Ficticio|11999990000|@exemplo/.test(s), 'nenhum nome, telefone ou e-mail sai no JSON');
ok(!/R\$/.test(s), 'nenhum "R$" no JSON');
const mf = (await um(`select public.ic_mesa_calcular(null, null, 'MF') j`)).j;
ok(mf.sem_dados === true && mf.desde === '2027-01-04', 'Mais Femi: sem dados até 04/01/2027');
let ruim = false; try { await q(`select public.ic_mesa_calcular($1::date, $2::date)`, [hoje, somar(hoje, -3)]); } catch { ruim = true; }
ok(ruim, 'período invertido dá erro');

// ---------------------------------------------------------------------------------- acesso
console.log('Acesso');
const como = async (email, role, sql, params) => {
    await db.exec(`set role ${role}; select set_config('ic.email', '${email}', false);`);
    try { return { ok: true, rows: (await db.query(sql, params)).rows }; } catch (e) { return { ok: false, erro: e.message }; } finally { await db.exec('reset role'); }
};
ok((await como('dono@exemplo.invalid', 'authenticated', 'select public.ic_mesa() j')).ok, 'Painel Geral abre a Mesa');
ok((await como('sistema@exemplo.invalid', 'authenticated', 'select public.ic_mesa() j')).ok, 'acesso ao Sistema abre a Mesa');
const neg = await como('sem@exemplo.invalid', 'authenticated', 'select public.ic_mesa() j');
ok(!neg.ok && /sem acesso/.test(neg.erro), 'quem não tem acesso é barrado');
const neg2 = await como('recepcao@exemplo.invalid', 'authenticated', 'select public.ic_mesa() j');
ok(!neg2.ok, 'Recepção sem acesso ao Sistema é barrada');
const anon = await como('dono@exemplo.invalid', 'anon', 'select public.ic_mesa() j');
ok(!anon.ok && /permission denied/.test(anon.erro), 'anon não executa');
const interna = await como('dono@exemplo.invalid', 'authenticated', `select public.ic_mesa_calcular(null, null, 'IC', true) j`);
ok(!interna.ok, 'a função interna (sem checagem de acesso) não é chamável pelo app');
const tab = await como('dono@exemplo.invalid', 'authenticated', 'select * from public.ic_mesa_diario');
ok(!tab.ok, 'a tabela diária não é lida direto pelo app');
const gent = await como('dono@exemplo.invalid', 'authenticated', 'select public.ic_guardiao_entrada() j');
ok(!gent.ok, 'a entrada do Guardião só a função (service_role) lê');

// ---------------------------------------------------------------------------------- Guardião
console.log('Guardião');
const alvo = (await um('select public.ic_guardiao_semana_alvo() j')).j;
ok(dow(alvo.inicio) === 1 && alvo.fim === somar(alvo.inicio, 6) && alvo.fim < hoje, `semana alvo = última semana completa, de segunda a domingo (${alvo.inicio} a ${alvo.fim})`);
const ent = (await um('select public.ic_guardiao_entrada() j')).j;
ok(ent.semana.inicio === alvo.inicio && ent.semanas_anteriores.length === 4 && ent.mes_anterior.dados && ent.sugestoes_anteriores.length === 0, 'entrada: semana, 4 anteriores, mês anterior, sem sugestões antigas');
ok(!/Nome Ficticio|11999990000|@exemplo|R\$/.test(JSON.stringify(ent)), 'entrada do Guardião sem dado pessoal e sem R$');
const rel0 = (await como('dono@exemplo.invalid', 'authenticated', 'select public.ic_guardiao_relatorio() j')).rows[0].j;
ok(rel0.relatorio === null && rel0.semana_gerada === false, 'sem relatório: a tela recebe vazio');
const semanaAnterior = somar(alvo.inicio, -7);
const conteudo = { resumo: 'Resumo de teste.', sinais_vitais: [], o_que_melhorou: ['x'], sugestoes: [
    { titulo: 'Lembretes de véspera', acao: 'Mandar lembrete.', porque: 'p', impacto_consultas_mes: 2, impacto_pct: 10, conta: 'c', responsavel: 'Recepção', prazo: '2 semanas', como_medir: 'faltas' },
    { titulo: 'Segunda sugestão', acao: 'Outra.', porque: 'p', impacto_consultas_mes: 1, impacto_pct: 5, conta: 'c', responsavel: 'Gestão', prazo: '1 semana', como_medir: 'x' }],
    acompanhamento_semana_anterior: [], dados_que_faltam: [] };
const rid = (await um(`insert into public.ic_guardiao_relatorios (semana_inicio, semana_fim, status, relatorio, modelo) values ($1::date, $2::date, 'ok', $3::jsonb, 'modelo-teste') returning id`,
    [semanaAnterior, somar(semanaAnterior, 6), JSON.stringify(conteudo)])).id;
const marc = await como('dono@exemplo.invalid', 'authenticated', 'select public.ic_guardiao_marcar($1::uuid, 0, $2) j', [rid, 'vamos_fazer']);
ok(marc.ok && marc.rows[0].j.status === 'vamos_fazer', '"Vamos fazer" grava quem marcou');
const marcRuim = await como('dono@exemplo.invalid', 'authenticated', 'select public.ic_guardiao_marcar($1::uuid, 0, $2) j', [rid, 'qualquer']);
ok(!marcRuim.ok, 'marcação inválida é recusada');
const marcSem = await como('sem@exemplo.invalid', 'authenticated', 'select public.ic_guardiao_marcar($1::uuid, 0, $2) j', [rid, 'agora_nao']);
ok(!marcSem.ok, 'quem não tem acesso não marca');
await como('dono@exemplo.invalid', 'authenticated', 'select public.ic_guardiao_marcar($1::uuid, 1, $2) j', [rid, 'agora_nao']);
const ent2 = (await um('select public.ic_guardiao_entrada() j')).j;
ok(ent2.sugestoes_anteriores.length === 2 && ent2.sugestoes_anteriores[0].marcacao === 'vamos_fazer' && ent2.sugestoes_anteriores[1].marcacao === 'agora_nao', 'o próximo relatório recebe as sugestões anteriores com o que foi marcado');
const rel1 = (await como('dono@exemplo.invalid', 'authenticated', 'select public.ic_guardiao_relatorio() j')).rows[0].j;
ok(rel1.relatorio && rel1.relatorio.marcacoes['0'].status === 'vamos_fazer' && /^dono$/.test(rel1.relatorio.marcacoes['0'].por), 'a tela lê o relatório com as marcações (só o início do e-mail)');
const lista = (await como('dono@exemplo.invalid', 'authenticated', 'select public.ic_guardiao_lista(10) j')).rows[0].j;
ok(lista.length === 1 && lista[0].resumo === 'Resumo de teste.', 'histórico lista um relatório por semana');
ok((await um(`select public.ic_guardiao_disparar(false) r`)).r === 'sem_cofre', 'sem segredo no cofre o cron só avisa (não quebra)');

// ---------------------------------------------------------------------------------- fixture para a tela
if (process.env.IC_MESA_FIXTURE) {
    const periodo = (await um(`select public.ic_mesa_calcular($1::date, $2::date) j`, [somar(hoje, -29), hoje])).j;
    fs.writeFileSync(process.env.IC_MESA_FIXTURE, JSON.stringify({ hoje, mesa: periodo, guardiao: { relatorio: rel1 } }, null, 1));
    console.log('fixture gravada em', process.env.IC_MESA_FIXTURE);
}

console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTudo certo.');
process.exit(falhas ? 1 : 0);
