/** Administração isolada da equipe TIM. Sem interação com /users (Samsung). */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Check,
  KeyRound,
  LoaderCircle,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  UserRound,
  Users,
} from 'lucide-react';
import { API } from './timApi';

export type TimUserRecord = {
  id: string;
  name: string;
  email: string;
  role: string;
  allowedStores: string[];
  active: boolean;
  managerId: string | null;
  createdAt: string;
};
const empty = { role: 'COORDENADOR_TIM', id: '', name: '', email: '', password: '', stores: [] as string[] };
const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));
async function request<T>(route: string, method = 'GET', body?: unknown): Promise<T> {
  const token = sessionStorage.getItem('tim_portal_token');
  if (!token) throw new Error('Sua sessão TIM expirou. Entre novamente.');
  const res = await fetch(`${API}/api/tim/accounts/${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || `Erro da API TIM: ${res.status}`);
  return json as T;
}
export default function TimUserAdmin() {
  const [users, setUsers] = useState<TimUserRecord[]>([]);
  const [stores, setStores] = useState<string[]>([]);
  const [draft, setDraft] = useState({ ...empty });
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false);
  const [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const [changePass, setChangePass] = useState(false),
    [currentPassword, setCurrentPassword] = useState(''),
    [newPassword, setNewPassword] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [a, b] = await Promise.all([
        request<{ users: TimUserRecord[] }>('users'),
        request<{ stores: string[] }>('stores'),
      ]);
      setUsers(a.users);
      setStores(b.stores);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const coordinatorRows = users.filter((u) => u.role === 'COORDENADOR_TIM');
  const filteredStores = useMemo(
    () => stores.filter((s) => s.toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR'))),
    [stores, search],
  );
  const toggleStore = (s: string) =>
    setDraft((d) => ({
      ...d,
      stores:
        d.role === 'LOJA_TIM'
          ? [s]
          : d.stores.includes(s)
            ? d.stores.filter((x) => x !== s)
            : [...d.stores, s],
    }));
  const select = (u: TimUserRecord) => {
    setSearch('');
    setDraft({
      role: u.role,
      id: u.id,
      name: u.name,
      email: u.email,
      password: '',
      stores: [...u.allowedStores],
    });
    setMessage('');
    setError('');
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setMessage('');
    try {
      if (!draft.stores.length) throw new Error('Selecione ao menos uma filial.');
      if (!draft.id && draft.password.length < 12)
        throw new Error('A senha inicial deve ter no mínimo 12 caracteres.');
      const body = {
        role: draft.role,
        name: draft.name,
        email: draft.email,
        password: draft.password || undefined,
        stores: draft.stores,
      };
      await request(
        draft.id ? `users/${encodeURIComponent(draft.id)}` : 'users',
        draft.id ? 'PUT' : 'POST',
        body,
      );
      setDraft({ ...empty });
      setSearch('');
      await load();
      setMessage(draft.id ? 'Acesso atualizado. Entre novamente na conta editada.' : 'Conta TIM criada.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  const setStatus = async (u: TimUserRecord) => {
    if (!window.confirm(`${u.active ? 'Desativar' : 'Ativar'} o acesso de ${u.name}?`)) return;
    try {
      setError('');
      setMessage('');
      await request(`users/${encodeURIComponent(u.id)}/status`, 'PATCH', { active: !u.active });
      await load();
      setMessage('Status atualizado.');
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const changeOwnPassword = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setMessage('');
    try {
      await request('change-password', 'POST', { currentPassword, newPassword });
      setMessage('Senha alterada. Sua sessão será encerrada; faça login novamente.');
      sessionStorage.removeItem('tim_portal_token');
      window.location.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="tim-accounts-page">
      <div className="tim-accounts-summary">
        <div>
          <span>USUÁRIOS EXCLUSIVOS DA TIM</span>
          <h2>
            <Users size={20} /> Coordenadores e lojas
          </h2>
          <p>
            Coordenadores podem consultar várias filiais. Lojas acessam somente o painel de vendedores da
            própria unidade.
          </p>
        </div>
        <button type="button" className="tim-accounts-refresh" onClick={load}>
          <RefreshCw size={15} /> Atualizar
        </button>
      </div>
      {error && (
        <div className="tim-accounts-error" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="tim-accounts-success" role="status">
          <Check size={16} />
          {message}
        </div>
      )}
      <div className="tim-accounts-stats">
        <div>
          <b>{coordinatorRows.length}</b>
          <span>Coordenadores cadastrados</span>
        </div>
        <div>
          <b>{users.filter((x) => x.role === 'LOJA_TIM').length}</b>
          <span>Contas de loja</span>
        </div>
        <div>
          <b>{stores.length}</b>
          <span>Filiais TIM</span>
        </div>
      </div>
      <div className="tim-accounts-layout">
        <section className="tim-accounts-panel">
          <h3>
            <UserRound size={18} />
            {draft.id ? 'Editar acesso' : 'Cadastrar acesso'}
          </h3>
          <form onSubmit={save} className="tim-accounts-form">
            <label>
              Nome completo{' '}
              <input
                value={draft.name}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                minLength={3}
                maxLength={120}
                required
              />
            </label>
            <label>
              Perfil de acesso
              <select
                disabled={!!draft.id}
                value={draft.role}
                style={{
                  padding: 10,
                  borderRadius: 8,
                  border: '1px solid #ccd7ed',
                  color: '#092779',
                  background: 'white',
                }}
                onChange={(e) => {
                  setDraft({ ...draft, role: e.target.value, stores: [] });
                  setSearch('');
                }}
              >
                <option value="COORDENADOR_TIM">Coordenador · uma ou mais lojas</option>
                <option value="LOJA_TIM">Loja · apenas uma filial</option>
              </select>
            </label>
            <label>
              Email para acesso{' '}
              <input
                type="email"
                autoComplete="off"
                value={draft.email}
                onChange={(e) => setDraft((d) => ({ ...d, email: e.target.value }))}
                required
              />
            </label>
            <label>
              {draft.id ? 'Nova senha (deixe em branco para manter)' : 'Senha inicial (mínimo 12 caracteres)'}{' '}
              <input
                type="password"
                autoComplete="new-password"
                value={draft.password}
                onChange={(e) => setDraft((d) => ({ ...d, password: e.target.value }))}
                minLength={draft.id ? 0 : 12}
                maxLength={128}
                required={!draft.id}
              />
            </label>
            <div className="tim-accounts-store-title">
              Filiais autorizadas <strong>{draft.stores.length} selecionada(s)</strong>
            </div>
            <div className="tim-accounts-store-search">
              <Search size={16} />
              <input
                placeholder="Buscar loja TIM"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="tim-accounts-stores">
              {filteredStores.map((s) => (
                <label key={s}>
                  <input
                    type={draft.role === 'LOJA_TIM' ? 'radio' : 'checkbox'}
                    name="filiais"
                    checked={draft.stores.includes(s)}
                    onChange={() => toggleStore(s)}
                  />
                  <span>{s.replace(/^TIM /, '')}</span>
                </label>
              ))}
              {!filteredStores.length && (
                <span className="tim-accounts-muted">Nenhuma filial encontrada.</span>
              )}
            </div>
            <div className="tim-accounts-actions">
              <button type="submit" disabled={saving || loading}>
                <Plus size={16} />
                {saving ? 'Salvando...' : draft.id ? 'Salvar alterações' : 'Criar acesso'}
              </button>
              {draft.id && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setDraft({ ...empty });
                    setSearch('');
                  }}
                >
                  Cancelar edição
                </button>
              )}
            </div>
          </form>
        </section>
        <section className="tim-accounts-panel">
          <h3>
            <ShieldCheck size={18} /> Contas da operação TIM
          </h3>
          {loading ? (
            <p className="tim-accounts-muted">
              <LoaderCircle size={16} /> Consultando usuários...
            </p>
          ) : (
            <div className="tim-accounts-users">
              {users.map((u) => (
                <div className="tim-accounts-user" key={u.id}>
                  <div>
                    <b>{u.name}</b>
                    <span>{u.email}</span>
                    <small>
                      {u.role === 'GERENTE_TIM'
                        ? 'Gerente principal · rede TIM completa'
                        : `${u.role === 'LOJA_TIM' ? 'Loja' : 'Coordenador'} · ${u.allowedStores.length} filial(is) · ${u.allowedStores.map((x) => x.replace(/^TIM /, '')).join(', ')}`}
                    </small>
                  </div>
                  <div className="tim-accounts-user-actions">
                    <span className={u.active ? 'tim-status-active' : 'tim-status-off'}>
                      {u.active ? 'Ativo' : 'Inativo'}
                    </span>
                    {u.role !== 'GERENTE_TIM' && (
                      <>
                        <button type="button" onClick={() => select(u)}>
                          Editar
                        </button>
                        <button type="button" onClick={() => setStatus(u)}>
                          {u.active ? 'Desativar' : 'Ativar'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
              {!users.length && <p className="tim-accounts-muted">Sem usuários TIM cadastrados.</p>}
            </div>
          )}
        </section>
      </div>
      <div className="tim-accounts-security">
        <button type="button" onClick={() => setChangePass((v) => !v)}>
          <KeyRound size={16} /> Alterar minha senha TIM
        </button>
        {changePass && (
          <form onSubmit={changeOwnPassword} className="tim-accounts-change-pass">
            <label>
              Senha atual{' '}
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
              />
            </label>
            <label>
              Nova senha{' '}
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                minLength={12}
                maxLength={128}
                required
              />
            </label>
            <button type="submit" disabled={saving}>
              Atualizar senha
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
