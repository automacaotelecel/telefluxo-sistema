import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ChartNoAxesColumn,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { money, dateBR, monthEnd } from './tim/timApi';
import { months, sum, type Value } from './executiveData';
import {
  crescimento,
  dataCurta,
  dias,
  fontes,
  periodo,
  resumir,
  variacao,
  type Crescimento,
  type Fontes,
  type Intervalo,
  type Resposta,
} from './rufinoCompare';
import type { Dashboard } from './RufinoHome';
import './RufinoComparativos.css';

const n2 = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
});
const pct = (p: Value) => (p == null ? '—' : n2.format(p) + '%');
const sinal = (v: Value) => (v == null ? '—' : (v > 0 ? '+' : '') + money(v));
const cor = (v: Value) => (!v ? '' : v > 0 ? 'rc-pos' : 'rc-neg');
const nomeMes = (m: string) =>
  new Date(m + '-01T12:00:00Z').toLocaleDateString('pt-BR', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
const rotulo = (p: Intervalo) => dateBR(p.de) + ' até ' + dateBR(p.ate);
const vazio: Fontes = { base: null, moto: null };

function Modal({ titulo, fechar, children }: { titulo: string; fechar: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    const old = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      modal.close();
      document.body.style.overflow = old;
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="rc-modal"
      aria-label={titulo}
      onCancel={fechar}
      onClick={(e) => {
        if (e.target === e.currentTarget) fechar();
      }}
    >
      <div className="rc-painel">
        <header>
          <h3>{titulo}</h3>
          <button aria-label="Fechar" onClick={fechar}>
            <X size={20} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
function mover(m: string, passo: number) {
  return new Date(Date.UTC(+m.slice(0, 4), +m.slice(5) - 1 + passo, 1)).toISOString().slice(0, 7);
}
export function Calendario({
  inicial,
  hoje,
  aplicar,
  fechar,
}: {
  inicial: Intervalo;
  hoje: string;
  aplicar: (p: Intervalo) => void;
  fechar: () => void;
}) {
  const [p, setP] = useState(inicial),
    [edit, setEdit] = useState<'de' | 'ate'>('de'),
    [mes, setMes] = useState(inicial.de.slice(0, 7));
  const inicio = mes + '-01',
    fim = monthEnd(mes),
    ano = +p.de.slice(0, 4);
  const ok = p.de <= p.ate && p.de.slice(0, 4) === p.ate.slice(0, 4) && p.de >= '2026-01-01' && p.ate <= hoje;
  function escolher(d: string) {
    if (edit === 'de' || d < p.de) {
      setP({ de: d, ate: d > p.ate || p.ate.slice(0, 4) !== d.slice(0, 4) ? d : p.ate });
      setEdit('ate');
    } else {
      setP({ ...p, ate: d });
      setEdit('de');
    }
  }
  return (
    <Modal titulo="Escolher período" fechar={fechar}>
      <div className="rc-campos">
        {(['de', 'ate'] as const).map((k) => (
          <div key={k}>
            {k === 'de' ? 'De' : 'Até'}
            <button
              aria-pressed={edit === k}
              onClick={() => {
                setEdit(k);
                setMes(p[k].slice(0, 7));
              }}
            >
              <CalendarDays size={16} />
              {dateBR(p[k])}
            </button>
          </div>
        ))}
      </div>
      <div className="rc-mes">
        <button aria-label="Mês anterior" disabled={mes <= '2026-01'} onClick={() => setMes(mover(mes, -1))}>
          <ChevronLeft size={20} />
        </button>
        <strong aria-live="polite">{nomeMes(mes)}</strong>
        <button
          aria-label="Próximo mês"
          disabled={mes >= hoje.slice(0, 7)}
          onClick={() => setMes(mover(mes, 1))}
        >
          <ChevronRight size={20} />
        </button>
      </div>
      <div className="rc-dias">
        {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d) => (
          <small key={d}>{d}</small>
        ))}
        {dias({ de: inicio, ate: fim }).map((d, i) => (
          <button
            key={d}
            style={i === 0 ? { gridColumnStart: 1 + new Date(inicio).getUTCDay() } : undefined}
            aria-label={dateBR(d)}
            aria-pressed={d === p.de || d === p.ate}
            disabled={d > hoje}
            className={p.de <= d && d <= p.ate ? 'rc-entre' : ''}
            onClick={() => escolher(d)}
          >
            {+d.slice(-2)}
          </button>
        ))}
      </div>
      <div className="rc-aviso" aria-live="polite">
        <CalendarDays size={18} />
        <span>
          {ok
            ? ano === 2026
              ? 'Samsung · mesmo período de 2025'
              : 'Mesmo período de ' + (ano - 1) + ' nas operações com histórico diário'
            : 'Escolha datas do mesmo ano.'}
        </span>
      </div>
      <button className="rc-aplica" disabled={!ok} onClick={() => aplicar(p)}>
        Aplicar período
      </button>
    </Modal>
  );
}
export function BaseBotoes({ liquido, mudar }: { liquido: boolean; mudar: (b: boolean) => void }) {
  return (
    <div className="rc-base" role="group" aria-label="Base do crescimento">
      {[false, true].map((l) => (
        <button key={String(l)} aria-pressed={l === liquido} onClick={() => mudar(l)}>
          {l ? 'Líquido' : 'Bruto'}
        </button>
      ))}
    </div>
  );
}
export function useComparativo(
  user: string,
  hoje: string,
  data: Dashboard | null,
  liquido: boolean,
  revision: number,
) {
  const y = +(data?.to || hoje).slice(0, 4);
  const [state, setState] = useState<{ key: string; val: Fontes }>();
  const key = user + ':' + y;
  useEffect(() => {
    let ok = true;
    fontes(user, y).then((val) => {
      if (ok) setState({ key, val });
    });
    return () => {
      ok = false;
    };
  }, [user, y, revision, key]);
  const ref = state?.key === key ? state.val : vazio;
  const cards = useMemo(
    () => (data ? crescimento(data, hoje, ref, liquido) : []),
    [data, hoje, ref, liquido, revision],
  );
  return { cards, ref, pronto: state?.key === key };
}
function Taxa({ v }: { v: Value }) {
  const Icon = v != null && v < 0 ? TrendingDown : TrendingUp;
  return (
    <strong className={'rc-taxa ' + cor(v)}>
      {!!v && <Icon size={17} />}
      {pct(v)}
    </strong>
  );
}
function Par({
  info,
  titulo,
  ano,
  proj,
}: {
  info: ReturnType<typeof variacao>;
  titulo: string;
  ano: number;
  proj: boolean;
}) {
  const max = Math.max(Math.abs(info.valor || 0), Math.abs(info.anterior || 0), 1);
  return (
    <section className="rc-par">
      <h4>
        {titulo}
        <Taxa v={info.pct} />
      </h4>
      {[info.anterior, info.valor].map((v, i) => (
        <div className="rc-bar" key={i}>
          <div>
            <span>
              {ano - 1 + i} · {i && proj ? 'Projetado' : 'Realizado'}
            </span>
            <b>{money(v)}</b>
          </div>
          <div>
            <i
              style={{ width: (100 * Math.abs(v || 0)) / max + '%', background: i ? '#ff791c' : '#9caec6' }}
            />
          </div>
        </div>
      ))}
      {info.dif != null ? (
        <div className="rc-dif">
          Diferença <b className={cor(info.dif)}>{sinal(info.dif)}</b>
        </div>
      ) : (
        <small>Dados insuficientes para comparar.</small>
      )}
      {info.anterior === 0 && <small>Base anterior zerada. Variação apenas em reais.</small>}
    </section>
  );
}
export function BlocoCrescimento({
  item,
  liquido,
  pronto,
  extras,
}: {
  extras?: { servicos: ReturnType<typeof variacao>; combinado: ReturnType<typeof variacao> }[];
  item: Crescimento;
  liquido: boolean;
  pronto: boolean;
}) {
  const [open, set] = useState(false);
  const mes = months[item.ate - 1],
    ano = item.projecao || item.ate === 12 ? 'Ano' : 'Jan a ' + mes;
  const texto = (liquido ? 'Líquido' : 'Faturamento') + (item.projecao ? ' projetado' : ' realizado');
  return (
    <>
      <button type="button" className="rc-growth" onClick={() => set(true)}>
        <span>
          {texto} vs. {item.anoRef - 1}
          <ChevronRight size={15} />
        </span>
        <span className="rc-dupla">
          {[item.mes, item.ano].map((v, i) => (
            <span key={i}>
              {i ? ano : mes}
              <Taxa v={v.pct} />
            </span>
          ))}
        </span>
      </button>
      {open && (
        <Modal titulo={item.brand + ' · Crescimento'} fechar={() => set(false)}>
          <p className="rc-sub">{liquido ? 'Líquido · lojas comparáveis' : 'Bruto · todas as lojas'}</p>
          {!pronto && <p role="status">Consultando histórico…</p>}
          <Par titulo={mes} info={item.mes} ano={item.anoRef} proj={item.projecao} />
          <Par titulo={ano} info={item.ano} ano={item.anoRef} proj={item.projecao} />
          {extras?.map((e, i) => <div key={i}>
            <Par titulo={'Serviços · ' + (i ? ano : mes)} info={e.servicos} ano={item.anoRef} proj={item.projecao} />
            <Par titulo={'Fat. + Serviços · ' + (i ? ano : mes)} info={e.combinado} ano={item.anoRef} proj={item.projecao} />
          </div>)}
        </Modal>
      )}
    </>
  );
}
type Resumo = ReturnType<typeof resumir>;
type Op = Resumo['operacoes'][number];
function Grafico({ o, y }: { o: Op; y: number }) {
  const pareado = o.anterior != null;
  // Agrupar somente o gráfico. As linhas do detalhe mantêm os dias originais.
  const passo = Math.ceil(o.linhas.length / 14);
  const blocos = Array.from({ length: Math.ceil(o.linhas.length / passo) }, (_, i) => {
    const bloco = o.linhas.slice(i * passo, (i + 1) * passo);
    const valores = [sum(bloco.map((l) => l.anterior)), sum(bloco.map((l) => l.valor))];
    return { dia: bloco[0].dia, fim: bloco[bloco.length - 1].dia, valores };
  });
  const extremos = blocos.flatMap((b) => b.valores.map((v) => v ?? 0));
  const min = Math.min(...extremos, 0),
    max = Math.max(...extremos, 1),
    amplitude = max - min;
  const zero = (-min * 100) / amplitude;
  return (
    <div className="rc-chart">
      <div>
        <b>{passo === 1 ? 'Faturamento diário' : 'Vendas a cada ' + passo + ' dias'}</b>
        {pareado && <span>● {y - 1}</span>}
        <span>● {y}</span>
      </div>
      <div className="rc-barras" aria-hidden="true">
        {blocos.map((b, i) => (
          <div
            key={b.dia}
            title={
              dataCurta(b.dia) +
              (passo > 1 ? ' a ' + dataCurta(b.fim) : '') +
              ' · ' +
              (pareado ? money(b.valores[0]) + ' / ' : '') +
              money(b.valores[1])
            }
          >
            {b.valores.map((v, k) =>
              !k && !pareado ? null : (
                <div key={k}>
                  <i
                    style={{
                      height: (Math.abs(v || 0) * 100) / amplitude + '%',
                      bottom: zero + (Math.min(v || 0, 0) * 100) / amplitude + '%',
                      background: k ? '#ff791c' : '#a4b6ce',
                    }}
                  />
                </div>
              ),
            )}
            <small>{passo === 1 ? b.dia.slice(-2) : i % 3 === 0 ? dataCurta(b.dia) : ''}</small>
          </div>
        ))}
      </div>
    </div>
  );
}
function Diario({ o, y, fechar }: { o: Op; y: number; fechar: () => void }) {
  const par = o.anterior != null;
  return (
    <Modal titulo={o.brand + ' · Vendas por dia'} fechar={fechar}>
      <p className="rc-sub">
        {dateBR(o.linhas[0].dia)} até {dateBR(o.linhas[o.linhas.length - 1].dia)}
        {!o.completo ? ' · Parcial' : ''}
      </p>
      <table className="rc-lista">
        <thead>
          <tr>
            <th>Data</th>
            {par && <th>{y - 1}</th>}
            <th>{y}</th>
          </tr>
        </thead>
        <tbody>
          {o.linhas.map((l) => (
            <tr key={l.dia}>
              <td>{dataCurta(l.dia)}</td>
              {par && <td>{money(l.anterior)}</td>}
              <td>{money(l.valor)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th>Total</th>
            {par && <th>{money(o.anterior)}</th>}
            <th>{money(o.valor)}</th>
          </tr>
        </tfoot>
      </table>
    </Modal>
  );
}
function Resultado({
  r,
  p,
  liquido,
  mudar,
}: {
  r: Resumo;
  p: Intervalo;
  liquido: boolean;
  mudar: (b: boolean) => void;
}) {
  const [detalhe, abrir] = useState<number | null>(null);
  const { grupo, maiores, completo, comparavel, y } = r;
  const lider = maiores[0],
    ref = comparavel ? grupo : r.operacoes[0];
  const comparacao = ref.anterior != null;
  const primeiro = lider
    ? lider.dif === 0
      ? lider.brand + ' ficou estável.'
      : lider.brand + (lider.dif! > 0 ? ' cresceu ' : ' recuou ') + money(Math.abs(lider.dif!)) + '.'
    : '';
  const pico = completo
    ? r.operacoes[0].linhas
        .map((l, i) => ({ dia: l.dia, valor: sum(r.operacoes.map((o) => o.linhas[i].valor))! }))
        .sort((a, b) => b.valor - a.valor)[0]
    : null;
  const demais = maiores.slice(1);
  const impacto = sum(demais.map((o) => o.dif));
  const explicacao =
    primeiro +
    ' ' +
    (comparavel && impacto != null
      ? demais.map((o) => o.brand).join(' e ') + ' somaram ' + sinal(impacto) + ' de variação.'
      : pico && p.de !== p.ate
        ? 'Melhor dia do grupo em ' + dataCurta(pico.dia) + ' (' + money(pico.valor) + ').'
        : '');
  return (
    <>
      <section className="rh-card rc-resumo">
        <div>
          <b>Faturamento do grupo {!completo && <span className="rh-partial">Parcial</span>}</b>
          <div className="rc-mobile">
            <BaseBotoes liquido={liquido} mudar={mudar} />
          </div>
          <strong>{money(grupo.valor)}</strong>
          <small>{rotulo(p)}</small>
        </div>
        {comparacao && (
          <>
            <div>
              <b>
                {comparavel ? 'Grupo' : 'Samsung'} · {y - 1}
              </b>
              <strong>{money(ref.anterior)}</strong>
              <small>Mesmo período</small>
            </div>
            <div>
              <b>Variação {comparavel ? 'do grupo' : 'Samsung'}</b>
              <Taxa v={ref.pct} />
              <small className={cor(ref.dif)}>{sinal(ref.dif)}</small>
            </div>
          </>
        )}
        <aside>
          <b>
            <ChartNoAxesColumn size={18} /> O que explica o resultado
          </b>
          <p>
            {explicacao} {!comparacao ? 'A comparação depende de histórico diário completo.' : ''}
            {!completo && ' O total inclui somente os valores disponíveis.'}
          </p>
        </aside>
      </section>
      <div className="rc-mobile">
        <h3>Vendas por operação</h3>
      </div>
      <div className="rh-grid rc-cards">
        {r.operacoes.map((o, i) => (
          <article key={o.brand} className="rh-card rh-op">
            <div className="rh-brand">
              <h3>{o.brand}</h3>
              {completo && !!grupo.valor && o.valor != null && (
                <small>
                  {((100 * o.valor) / grupo.valor).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% das
                  vendas
                </small>
              )}
            </div>
            <div className="rh-real">Faturamento do período</div>
            <div className="rc-head">
              <h2>{money(o.valor)}</h2>
              {o.pct != null && <Taxa v={o.pct} />}
            </div>
            {o.anterior != null ? (
              <div className="rh-lines rh-initial">
                <div>
                  Mesmo período de {y - 1}
                  <b>{money(o.anterior)}</b>
                </div>
                <div>
                  Diferença<b className={cor(o.dif)}>{sinal(o.dif)}</b>
                </div>
              </div>
            ) : !o.completo ? (
              <p className="rc-nota">
                {o.cobertos
                  ? 'Parcial · ' + o.cobertos + ' de ' + o.linhas.length + ' dias com dados'
                  : 'Sem dados diários disponíveis'}
              </p>
            ) : o.pode ? (
              <p className="rc-nota">Histórico anterior incompleto</p>
            ) : null}
            {o.valor != null && (
              <>
                <Grafico o={o} y={y} />
                <button className="rh-link" onClick={() => abrir(i)}>
                  Ver detalhes de {o.brand}
                  <ArrowRight size={16} />
                </button>
              </>
            )}
          </article>
        ))}
      </div>
      {detalhe != null && <Diario o={r.operacoes[detalhe]} y={y} fechar={() => abrir(null)} />}
    </>
  );
}
export function PainelPeriodo({
  user,
  p,
  revision,
  refs,
  liquido,
  mudar,
}: {
  user: string;
  p: Intervalo;
  revision: number;
  refs: Fontes;
  liquido: boolean;
  mudar: (b: boolean) => void;
}) {
  const [s, set] = useState<{ key: string; data: Resposta | null }>();
  const key = user + ':' + p.de + ':' + p.ate;
  useEffect(() => {
    let ativo = true;
    periodo(user, p).then(
      (data) => {
        if (ativo) set({ key, data });
      },
      () => {
        if (ativo) set({ key, data: null });
      },
    );
    return () => {
      ativo = false;
    };
  }, [user, p, key, revision]);
  const resultado = useMemo(
    () => (s?.key === key && s.data ? resumir(s.data, liquido, refs.base) : null),
    [s, key, liquido, refs, revision],
  );
  if (!resultado)
    return (
      <p role="status">
        {s?.key === key
          ? 'Não foi possível consultar o período. Toque em Atualizar.'
          : 'Consultando período…'}
      </p>
    );
  return <Resultado key={key} r={resultado} p={p} liquido={liquido} mudar={mudar} />;
}
