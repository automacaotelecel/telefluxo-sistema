import React, { useState } from 'react';
import { Lock, Mail, ArrowRight } from 'lucide-react';

import { SantaHat, LoginSnow } from './ChristmasDecor';

interface LoginProps {
  onLogin: (userData: any) => void;
}

export default function Login({ onLogin }: LoginProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  const apiUrl = (import.meta.env.VITE_API_URL?.trim() || (isLocal
    ? 'http://localhost:3000'
    : 'https://telefluxo-aplicacao.onrender.com')).replace(/\/+$/, '');

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError('');
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 90_000);
    try {
      const res = await fetch(`${apiUrl}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
        signal: controller.signal,
      });
      if (!res.ok) {
        setError(res.status === 401 ? 'E-mail ou senha incorretos.' :
          `O servidor de login respondeu com erro (HTTP ${res.status}).`);
        return;
      }
      const user = await res.json().catch(() => null);
      if (!user?.id) {
        setError('Resposta de login inválida. Confira o endereço da API no deploy.');
        return;
      }
      onLogin(user);
    } catch {
      setError(controller.signal.aborted
        ? 'O servidor demorou a responder. Tente entrar novamente.'
        : 'Falha de conexão. Confira se a API de login está disponível.');
    } finally {
      window.clearTimeout(timeout);
      setSubmitting(false);
    }
  }

  return (
    <div className="relative isolate min-h-screen bg-slate-900 flex items-center justify-center p-4 font-sans">
      <LoginSnow />
      <div className="relative bg-white w-full max-w-md rounded-2xl shadow-2xl overflow-hidden flex flex-col animate-in fade-in zoom-in duration-300">
        
        {/* Header com Identidade Telecel */}
        <div className="bg-orange-600 px-8 pt-14 pb-8 text-center flex flex-col items-center justify-center">
          <div className="tf-login-brand relative w-20 h-20 mb-4">
            <SantaHat />
            <img
              src="/logo2.png"
              alt="Grupo Telecel"
              className="w-full h-full rounded-3xl bg-white object-contain shadow-2xl"
            />
          </div>
          
          <h1 className="text-2xl font-black text-white tracking-tight leading-none">
            TELEFLUXO
          </h1>

          <p className="mt-2 text-[11px] font-black text-white/90 uppercase tracking-widest">
            GRUPO TELECEL
          </p>
        </div>

        <div className="p-8 pt-10">
          <form onSubmit={handleLogin} className="space-y-6">
            
            <div className="space-y-2">
              <label className="text-sm font-bold text-slate-700">Email</label>
              <div className="relative">
                <Mail className="absolute left-3 top-3 text-slate-400" size={20} />
                <input 
                  type="email" 
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full pl-10 p-3 border border-slate-200 rounded-lg focus:ring-2 focus:ring-orange-500 outline-none transition"
                  placeholder="seu@telecel.com.br"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold text-slate-700">Senha</label>
              <div className="relative">
                <Lock className="absolute left-3 top-3 text-slate-400" size={20} />
                <input 
                  type="password" 
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full pl-10 p-3 border border-slate-200 rounded-lg focus:ring-2 focus:ring-orange-500 outline-none transition"
                  placeholder="••••••"
                />
              </div>
            </div>

            {error && (
                <div role="alert" className="bg-red-50 text-red-600 p-3 rounded-lg text-sm font-medium text-center border border-red-100">
                    {error}
                </div>
            )}

            <button type="submit" disabled={submitting} aria-busy={submitting} className="w-full bg-slate-900 text-white font-bold py-3 rounded-lg hover:bg-slate-800 transition flex items-center justify-center gap-2 shadow-lg transform active:scale-95">
              {submitting ? 'Entrando…' : 'Entrar'} <ArrowRight size={18} />
            </button>
          </form>

          <div className="mt-8 pt-6 border-t border-slate-100 text-center">
            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">
              SISTEMA INTERNO • GRUPO TELECEL
            </p>
          </div>
        </div>

      </div>
    </div>
  );
}



