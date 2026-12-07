import { useCallback, useEffect, useState } from 'react';
import { BellRing, BellOff, CheckCircle2, Send, X } from 'lucide-react';
import './PushNotificationSettings.css';
import DailyClosePanel from './DailyClosePanel';
import type { DailyReport } from './DailyClosePanel';

type Operation = 'SAMSUNG' | 'TIM';
type Status = { configured: boolean; publicKey: string | null; endpoints: string[] };
const API = (import.meta.env.VITE_API_URL || (
  ['localhost', '127.0.0.1'].includes(window.location.hostname)
    ? 'http://localhost:3000'
    : 'https://telefluxo-aplicacao.onrender.com')).replace(/\/$/, '');

function fromBase64Url(key: string) {
  const padded = key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - key.length % 4) % 4);
  const raw = atob(padded);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
const getToken = (operation: Operation) => sessionStorage.getItem(operation === 'TIM' ? 'tim_portal_token' : 'telefluxo_metas_token') || '';
const workerPath = (operation: Operation) => operation === 'TIM' ? '/tim-sw.js' : '/sw.js';
const workerScope = (operation: Operation) => operation === 'TIM' ? '/tim' : '/';

async function apiRequest<T>(operation: Operation, route: string, body?: unknown): Promise<T> {
  const token = getToken(operation);
  if (!token) throw new Error('Faça login novamente para ativar as notificações.');
  const response = await fetch(`${API}/api/notifications/${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    cache: 'no-store',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || `Erro HTTP ${response.status}`);
  return data as T;
}

function brazilIso() {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const value = (key: string) => parts.find(p => p.type === key)?.value || '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}
function yesterdayBrazil() { const d = new Date(`${brazilIso()}T12:00:00Z`); d.setUTCDate(d.getUTCDate()-1); return d.toISOString().slice(0,10); }
function supported(): boolean {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
async function waitForActive(registration: ServiceWorkerRegistration): Promise<ServiceWorkerRegistration> {
  if (registration.active && !registration.installing && !registration.waiting) return registration;
  const worker = registration.installing || registration.waiting;
  if (!worker) return registration;
  await new Promise<void>((resolve, reject) => {
    if (worker.state === 'activated') { resolve(); return; }
    const handler = () => {
      if (worker.state === 'activated') { worker.removeEventListener('statechange', handler); resolve(); }
      if (worker.state === 'redundant') { worker.removeEventListener('statechange', handler); reject(new Error('O navegador não conseguiu ativar o service worker. Recarregue a página.')); }
    };
    worker.addEventListener('statechange', handler);
  });
  return registration;
}

async function existingSubscription(operation: Operation): Promise<PushSubscription | null> {
  const registrations = await navigator.serviceWorker.getRegistrations();
  const expected = new URL(workerPath(operation), window.location.origin).href;
  const registration = registrations.find(r => [r.active, r.waiting, r.installing].some(w => w?.scriptURL === expected));
  return registration?.pushManager.getSubscription() || null;
}

/** Controle de adesão ao push — renderizado SOMENTE para perfis administrativos.
 * O backend valida novamente a identidade em todas as operações. */
export default function PushNotificationSettings({ operation }: { operation: Operation }) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [config, setConfig] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const isSupported = supported();
  const linkedDay = new URLSearchParams(window.location.search).get('fechamento') || '';
  const [dailyDate, setDailyDate] = useState(/^20\d{2}-\d{2}-\d{2}$/.test(linkedDay) ? linkedDay : yesterdayBrazil());
  const [dailyOpen, setDailyOpen] = useState(!!linkedDay);
  const [dailySending, setDailySending] = useState(false);

  useEffect(() => {
    let live = true;
    apiRequest<Status>(operation, 'status').then(async data => {
      if (!live) return;
      const subscription = isSupported ? await existingSubscription(operation) : null;
      if (live) {
        setConfig(data);
        setEnabled(!!subscription && data.endpoints.includes(subscription.endpoint));
      }
    }).catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [operation, isSupported]);


  const loadDay = useCallback((day: string) => apiRequest<DailyReport>(operation, `daily/preview?date=${encodeURIComponent(day)}`), [operation]);
  const showDaily = () => setDailyOpen(true);
  const closeDaily = () => {
    setDailyOpen(false);
    if (new URLSearchParams(window.location.search).has('fechamento')) {
      const url = new URL(window.location.href);
      url.searchParams.delete('fechamento');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
  };
  const sendDailyTest = async () => {
    if (dailySending) return;
    setError(''); setMessage('');setDailySending(true);
    try {
      const subscription = await existingSubscription(operation);
      if (!subscription) throw new Error('Ative as notificações neste dispositivo primeiro.');
      const response = await apiRequest<{message:string}>(operation, 'daily/send-test', {
        endpoint: subscription.endpoint, date: dailyDate,
      });
      setMessage(response.message);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setDailySending(false); }
  };

  const enable = async () => {
    if (!isSupported || !config?.publicKey || loading) return;
    setError(''); setMessage(''); setLoading(true);
    try {
      // Importante: pedido de permissão disparado DIRETAMENTE pelo clique do usuário.
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error('O navegador não autorizou notificações. Confira as permissões do aplicativo.');
      const registration = await navigator.serviceWorker.register(workerPath(operation), { scope: workerScope(operation) });
      const target = await waitForActive(registration);
      let subscription = await target.pushManager.getSubscription();
      if (!subscription) {
        subscription = await target.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: fromBase64Url(config.publicKey) as unknown as BufferSource,
        });
      }
      await apiRequest<{ok:boolean}>(operation, 'subscribe', { subscription: subscription.toJSON() });
      setEnabled(true);
      setMessage('Notificações ativadas neste dispositivo.');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setLoading(false); }
  };

  const disable = async () => {
    if (loading) return;
    setError(''); setMessage(''); setLoading(true);
    try {
      const subscription = await existingSubscription(operation);
      if (subscription) {
        await apiRequest<{ok:boolean}>(operation, 'unsubscribe', { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      }
      setEnabled(false);
      setMessage('Notificações desativadas neste dispositivo.');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  };

  const sendTest = async () => {
    if (loading) return;
    setError(''); setMessage(''); setLoading(true);
    try {
      const subscription = await existingSubscription(operation);
      if (!subscription) throw new Error('Ative as notificações primeiro.');
      const result = await apiRequest<{message:string}>(operation, 'test', { endpoint: subscription.endpoint });
      setMessage(result.message);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  };

  return <div className="tf-push-root">
    <button type="button" className="tf-push-trigger" title="Configurar notificações" aria-label="Configurar notificações" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
      <BellRing size={17} /> <span className="tf-push-trigger-text">Notificações</span>
    </button>
    {expanded && <section className="tf-push-panel" aria-label="Configurações de notificações">
      <header className="tf-push-title"><div><b>Notificações {operation === 'TIM' ? 'TIM' : 'Samsung'}</b></div><button type="button" aria-label="Fechar" onClick={() => setExpanded(false)}><X size={18}/></button></header>
      {!isSupported ? <p className="tf-push-warning">Este navegador ainda não disponibiliza Web Push neste modo. No iPhone, instale o TeleFluxo na Tela de Início e abra pelo ícone.</p>
      : !ready ? <p>Verificando configuração...</p>
      : !config?.configured ? <p className="tf-push-warning">O servidor ainda não tem as chaves VAPID configuradas. Consulte o manual de instalação.</p>
      : <>
        <div className="tf-push-state">{enabled ? <CheckCircle2 size={18}/> : <BellOff size={18}/>}<span>{enabled ? 'Notificações ativas neste dispositivo' : 'Notificações desativadas neste dispositivo'}</span></div>
        <button type="button" className="tf-push-primary" disabled={loading} onClick={enabled ? disable : enable}>{enabled ? 'Desativar notificações' : 'Ativar notificações'}</button>
        {enabled && <button type="button" className="tf-push-secondary" disabled={loading} onClick={sendTest}><Send size={15}/> Enviar teste para mim</button>}
        <label className="tf-daily-date-select">Data do fechamento
          <input type="date" value={dailyDate} max={brazilIso()} min="2025-01-01" onChange={event => setDailyDate(event.target.value)}/>
        </label>
        <button type="button" className="tf-push-secondary" disabled={loading || dailySending} onClick={showDaily}>Ver resumo do dia</button>
        {enabled && <button type="button" className="tf-push-secondary" disabled={loading || dailySending || dailyDate >= brazilIso()} onClick={sendDailyTest}><Send size={15}/> Enviar fechamento de teste para mim</button>}
      </>}
      {error && <p className="tf-push-error" role="alert">{error}</p>}
      {message && <p className="tf-push-success" role="status">{message}</p>}
    </section>}
    {dailyOpen && <DailyClosePanel date={dailyDate} load={loadDay} onClose={closeDaily}/>}
  </div>;
}
