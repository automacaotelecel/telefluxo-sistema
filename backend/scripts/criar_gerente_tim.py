#!/usr/bin/env python3
"""Cria APENAS o primeiro gerente da operação TIM, por uma API isolada.
Não cria/altera usuários da Samsung e não grava senha no histórico do terminal.
Exemplo: py backend/scripts/criar_gerente_tim.py --nome "Gerente TIM" --email gerente@empresa.com.br
"""
import argparse
import getpass
import json
import sys
import urllib.error
import urllib.request

DEFAULT_URL = 'https://telefluxo-aplicacao.onrender.com'

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--nome', required=True)
    parser.add_argument('--email', required=True)
    parser.add_argument('--url', default=DEFAULT_URL)
    args=parser.parse_args()
    base=args.url.rstrip('/')
    if not base.startswith('https://') and not base.startswith('http://localhost:') and not base.startswith('http://127.0.0.1:'):
        raise ValueError('Utilize HTTPS para proteger as credenciais. HTTP permitido apenas no localhost.')
    token=getpass.getpass('TIM_SYNC_TOKEN do Render (entrada oculta): ').strip()
    if len(token)<32:raise ValueError('Token de sincronização TIM inválido ou curto.')
    password=getpass.getpass('Senha nova do gerente TIM (mínimo 12 caracteres): ')
    repeat=getpass.getpass('Repita a senha TIM: ')
    if password!=repeat or not 12<=len(password)<=128:raise ValueError('Senhas diferentes ou fora do limite de 12 a 128 caracteres.')
    payload=json.dumps({'name':args.nome.strip(),'email':args.email.strip(),'password':password},ensure_ascii=False).encode('utf-8')
    request=urllib.request.Request(base+'/api/tim/accounts/bootstrap', data=payload,method='POST',headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
    try:
        with urllib.request.urlopen(request,timeout=45) as result:
            info=json.loads(result.read())
            if not info.get('ok'):raise RuntimeError('O servidor não confirmou a criação do gerente.')
            print('GERENTE TIM CRIADO COM SUCESSO. Utilize o acesso exclusivo: /tim.html')
    except urllib.error.HTTPError as e:
        message=e.read(2048).decode('utf-8','replace')
        try:message=json.loads(message).get('error','Erro da API')
        except ValueError:message=f'HTTP {e.code}'
        raise RuntimeError(f'Falha HTTP {e.code}: {message}') from None

if __name__=='__main__':
    try:main()
    except Exception as e:print('ERRO:',e,file=sys.stderr);sys.exit(1)
