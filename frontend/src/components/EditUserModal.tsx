import { useEffect, useState } from 'react';
import { Eye, EyeOff, KeyRound, Shield, UserCog, X } from 'lucide-react';
import { isTimOperation, teamHeaders, timGet } from './tim/timApi';
import type { Metadata } from './tim/timApi';
import { getMenuProfile, applyMenuProfile, type MenuProfile } from '../utils/menuProfiles';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000';

export default function EditUserModal({ isOpen, onClose, userToEdit }: any) {
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    password: '',
    role: '',
    department: '',
    operation: '',
    isAdmin: false,
    managerId: '',
    allowedStores: [] as string[],
  });
  const [managers, setManagers] = useState<any[]>([]);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isOpen || !userToEdit) return;

    const allowedStores = Array.isArray(userToEdit.allowedStores)
      ? userToEdit.allowedStores
      : String(userToEdit.allowedStores || '')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean);

    setFormData({
      name: userToEdit.name || '',
      email: userToEdit.email || '',
      password: '',
      role: userToEdit.role || '',
      department: userToEdit.department || '',
      operation: isTimOperation(userToEdit.operation) ? 'Tim' : userToEdit.operation || 'Geral',
      isAdmin: Boolean(userToEdit.isAdmin),
      managerId: userToEdit.managerId || '',
      allowedStores,
    });
    setShowNewPassword(false);

    fetch(`${API_URL}/users`)
      .then((response) => response.json())
      .then((data) => {
        const list = Array.isArray(data) ? data : [];
        setManagers(
          list.filter(
            (user: any) =>
              user.id !== userToEdit.id &&
              (user.isAdmin || String(user.role || '').toLowerCase().includes('gerente'))
          )
        );
      })
      .catch((error) => console.error('Erro ao carregar gestores:', error));
  }, [isOpen, userToEdit]);

  const [timStores, setTimStores] = useState<string[]>([]);
  const [timStoresError, setTimStoresError] = useState('');
  useEffect(() => {
    if (!isOpen || !isTimOperation(formData.operation)) return;
    const controller = new AbortController(); setTimStoresError('');
    timGet<Metadata>('metadata', controller.signal).then(data => setTimStores(data.stores.filter(s => s.startsWith('TIM ')))).catch(e => { if (!controller.signal.aborted) setTimStoresError(String(e.message || e)); });
    return () => controller.abort();
  }, [isOpen, formData.operation]);
  if (!isOpen) return null;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();

    try {
      setSaving(true);
      const response = await fetch(`${API_URL}/users/${userToEdit.id}`, {
        method: 'PUT',
        headers: teamHeaders(),
        body: JSON.stringify(applyMenuProfile(formData,getMenuProfile(formData))),
      });

      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        alert(data?.error || 'Erro ao atualizar usuário.');
        return;
      }

      alert('Dados atualizados com sucesso!');
      onClose();
      window.location.reload();
    } catch (error) {
      console.error(error);
      alert('Erro de conexão com o servidor.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-[32px] bg-white shadow-2xl">
        <header className="flex shrink-0 items-center justify-between bg-slate-900 p-6 text-white">
          <div className="flex items-center gap-3">
            <UserCog className="text-orange-500" />
            <div>
              <p className="text-[9px] font-black uppercase tracking-[0.18em] text-slate-400">Equipe</p>
              <h2 className="font-black uppercase tracking-tight">Editar membro</h2>
            </div>
          </div>
          <button type="button" onClick={onClose} className="transition hover:rotate-90">
            <X />
          </button>
        </header>

        <form onSubmit={handleSubmit} className="space-y-4 overflow-y-auto p-7">
          <div>
            <label className="ml-2 text-[10px] font-black uppercase text-slate-400">Nome</label>
            <input
              required
              value={formData.name}
              className="w-full rounded-2xl border bg-slate-50 p-4 text-sm font-bold outline-none focus:border-orange-500"
              onChange={(event) => setFormData({ ...formData, name: event.target.value })}
            />
          </div>

          <div>
            <label className="ml-2 text-[10px] font-black uppercase text-slate-400">E-mail</label>
            <input
              required
              type="email"
              value={formData.email}
              className="w-full rounded-2xl border bg-slate-50 p-4 text-sm font-bold outline-none focus:border-orange-500"
              onChange={(event) => setFormData({ ...formData, email: event.target.value })}
            />
          </div>

          <div className="rounded-2xl border border-blue-100 bg-blue-50 p-3">
            <label className="block text-[10px] font-black uppercase text-blue-800 mb-1">Perfil de navegação</label>
            <select className="w-full rounded-xl bg-white border border-blue-200 p-3 text-sm font-bold text-slate-800"
              value={getMenuProfile(formData)} onChange={e => setFormData(prev => applyMenuProfile(prev,e.target.value as MenuProfile))}>
              <option value="DEFAULT">Padrão (cargos atuais)</option>
              <option value="ANALYST_SAMSUNG">Analista da operação Samsung</option>
              <option value="PRESIDENT">Presidente — visão executiva</option>
            </select>
            {getMenuProfile(formData)!=='DEFAULT' && <p className="mt-2 text-[11px] text-blue-800">O perfil define cargo, departamento, operação e administrador automaticamente. Login por e-mail e senha.</p>}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="ml-2 text-[10px] font-black uppercase text-slate-400">Cargo</label>
              <input
                required
                value={formData.role}
                readOnly={getMenuProfile(formData)!=='DEFAULT'}
                className="w-full rounded-2xl border bg-slate-50 p-4 text-sm font-bold outline-none focus:border-orange-500"
                onChange={(event) => setFormData({ ...formData, role: event.target.value })}
              />
            </div>
            <div>
              <label className="ml-2 text-[10px] font-black uppercase text-slate-400">Setor</label>
              <input
                required
                value={formData.department}
                readOnly={getMenuProfile(formData)!=='DEFAULT'}
                className="w-full rounded-2xl border bg-slate-50 p-4 text-sm font-bold outline-none focus:border-orange-500"
                onChange={(event) => setFormData({ ...formData, department: event.target.value })}
              />
            </div>
          </div>

          <div>
            <label className="ml-2 text-[10px] font-black uppercase text-slate-400">Operação</label>
            <select
              required
              value={formData.operation}
              disabled={getMenuProfile(formData)!=='DEFAULT'}
              className="w-full rounded-2xl border bg-slate-50 p-4 text-sm font-bold outline-none focus:border-orange-500"
              onChange={(event) => setFormData({ ...formData, operation: event.target.value, allowedStores: isTimOperation(formData.operation) !== isTimOperation(event.target.value) ? [] : formData.allowedStores })}
            >
              <option value="Geral">Geral / Gestão</option>
              <option value="Samsung">Samsung</option>
              <option value="Tim">TIM</option>
              <option value="Financeiro">Financeiro</option>
              <option value="Automação">Automação</option>
              <option value="Outros">Outros</option>
            </select>
          </div>

          {isTimOperation(formData.operation) && (
            <section className="rounded-2xl border border-blue-200 bg-blue-50 p-4">
              <p className="text-xs font-black text-blue-900 mb-1">Filiais TIM autorizadas</p>
              <p className="text-[11px] text-blue-700 mb-3">Selecione as filiais para contas restritas. Perfis de diretoria/rede têm acesso conforme sua função.</p>
              {timStoresError && <p className="text-[11px] text-red-700 mb-2">{timStoresError}</p>}
              {timStores.length === 0 && <p className="text-xs text-blue-700">Nenhuma filial carregada. Sincronize os dados da TIM primeiro.</p>}
              <div className="grid grid-cols-2 gap-2 max-h-40 overflow-auto">
                {[...new Set([...timStores, ...formData.allowedStores.filter(s => s.startsWith('TIM '))])].sort().map(store => <label key={store} className="text-[11px] flex items-center gap-2 bg-white p-2 rounded-lg border border-blue-100"><input type="checkbox" className="accent-blue-600" checked={formData.allowedStores.includes(store)} onChange={() => setFormData(prev => ({...prev, allowedStores: prev.allowedStores.includes(store) ? prev.allowedStores.filter(x => x !== store) : [...prev.allowedStores, store]}))}/>{store}</label>)}
              </div>
            </section>
          )}
          <div>
            <label className="ml-2 text-[10px] font-black uppercase text-slate-400">Gestor direto</label>
            <select
              value={formData.managerId}
              className="w-full rounded-2xl border bg-slate-50 p-4 text-sm font-bold outline-none focus:border-orange-500"
              onChange={(event) => setFormData({ ...formData, managerId: event.target.value })}
            >
              <option value="">Sem gestor direto</option>
              {managers.map((manager) => (
                <option key={manager.id} value={manager.id}>{manager.name}</option>
              ))}
            </select>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 rounded-xl bg-white p-2 text-slate-500 shadow-sm">
                <KeyRound size={16} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-black text-slate-800">Senha atual protegida</p>
                <p className="mt-1 text-[10px] font-medium leading-relaxed text-slate-500">
                  A senha atual não pode ser exibida porque o backend armazena somente o hash criptográfico. Você pode definir uma nova senha abaixo e visualizá-la antes de salvar.
                </p>

                <div className="relative mt-3">
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    value={formData.password}
                    placeholder="Nova senha — deixe vazio para manter a atual"
                    className="w-full rounded-xl border border-slate-200 bg-white p-3 pr-11 text-sm font-bold outline-none focus:border-orange-500"
                    onChange={(event) => setFormData({ ...formData, password: event.target.value })}
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((value) => !value)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    title={showNewPassword ? 'Ocultar nova senha' : 'Mostrar nova senha'}
                  >
                    {showNewPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-orange-100 bg-orange-50 p-4">
            <input
              type="checkbox"
              className="h-5 w-5 accent-orange-600"
              checked={formData.isAdmin}
              disabled={getMenuProfile(formData)!=='DEFAULT'}
              onChange={(event) => setFormData({ ...formData, isAdmin: event.target.checked })}
            />
            <span className="flex items-center gap-2 text-[10px] font-black uppercase text-orange-800">
              <Shield size={14} /> Acesso de administrador
            </span>
          </label>

          <button
            type="submit"
            disabled={saving}
            className="w-full rounded-[22px] bg-slate-900 py-4 text-[11px] font-black uppercase tracking-widest text-white shadow-lg transition hover:bg-orange-600 disabled:opacity-60"
          >
            {saving ? 'Salvando...' : 'Salvar alterações'}
          </button>
        </form>
      </div>
    </div>
  );
}
