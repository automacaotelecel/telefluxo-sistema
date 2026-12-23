#!/usr/bin/env python3
"""TeleFluxo | Contas a Pagar: cinco planilhas -> dados consolidados -> Render.

Execução:
    python sincronizar_financeiro.py --conferir
    python sincronizar_financeiro.py --enviar
    python sincronizar_financeiro.py --enviar --pasta "\\\\servidor\\pasta\\00.TÍTULOS A VENCER"

Autenticação: mesmo e-mail e senha da conta ADMINISTRATIVA do TeleFluxo.
Na primeira execução, solicita as credenciais uma única vez e as guarda
no Cofre de Credenciais do Windows (keyring), para o agendador diário.
Não utiliza FINANCE_SYNC_TOKEN nem solicita senha ao Rufino.

Destino padrão: http://localhost:3000 (seguro para testes).
Para Render: --url https://telefluxo-aplicacao.onrender.com

Instale: pip install -r requirements-financeiro.txt
Não lê abas datadas/históricas e NUNCA altera os arquivos Excel originais.
"""
from __future__ import annotations

import argparse
from collections import Counter
from contextlib import closing
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
import csv
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time
import unicodedata
from urllib import request, error

from pyxlsb import open_workbook, convert_date
from openpyxl import load_workbook

DEFAULT_FOLDER = r"Z:\00.TÍTULOS A VENCER"
DEFAULT_API = "http://localhost:3000"
CREDENTIAL_SERVICE = "TeleFluxo.ContasAPagar.Sincronizador"
FILES = {
    "SAMSUNG": "0.TITULOS A VENCER - SAMSUNG.26.xlsb",
    "TIM": "0.TITULOS A VENCER - TIM 2026.xlsm",
    "MOTOROLA": "0.TITULOS A VENCER - MOTOROLA 2026.xlsb",
    "DESPESAS": "0.TITULOS A VENCER - DESPESAS 2026.xlsb",
    "OUTROS": "0.TITULOS A VENCER - OUTROS FORNECEDORES 2026.xlsb",
}
# Índices 1-based, conferidos com os cinco anexos originais.
COLUMNS = {
    "SAMSUNG": dict(supplier=1, supplier_cnpj=0, company_cnpj=2, company=3, store=4,
                    category=5, invoice=6, installment=7, issue_date=9, due_date=11,
                    amount=12, document=15, note=17, payment_date=19, description=23, status=25),
    "TIM": dict(supplier=1, supplier_cnpj=0, company_cnpj=2, company=3, store=5,
                category=4, invoice=6, installment=7, issue_date=9, due_date=11,
                amount=12, document=15, note=18, payment_date=19, description=4, status=21),
    "MOTOROLA": dict(supplier=1, supplier_cnpj=0, company_cnpj=2, company=3, store=5,
                     category=4, invoice=6, installment=7, issue_date=9, due_date=11,
                     amount=12, document=15, note=18, payment_date=19, description=25, status=27),
    "DESPESAS": dict(supplier=1, supplier_cnpj=2, company_cnpj=5, company=6, store=7,
                     category=4, invoice=8, installment=9, issue_date=11, due_date=13,
                     amount=14, document=17, note=3, payment_date=21, description=3, status=24),
    "OUTROS": dict(supplier=1, supplier_cnpj=2, company_cnpj=6, company=3, store=7,
                   category=5, invoice=8, installment=9, issue_date=11, due_date=13,
                   amount=14, document=17, note=4, payment_date=20, description=4, status=22),
}
RECURRING = [
    ("ALUGUEL / CONDOMÍNIO", r"ALUGUEL|CONDOMINIO|CONDOMINIAL|FPP|FUNDO DE PROMOCAO"),
    ("ENERGIA", r"ENERGIA|NEOENERGIA|ELETRICIDADE|CONTA DE LUZ"),
    ("INTERNET", r"INTERNET|BANDA LARGA|LINK DEDICADO|FIBRA OPTICA"),
    ("TELEFONIA", r"TELEFONIA|TELEFONE|LINHA MOVEL|LINHAS CORPORATIVAS"),
    ("SOFTWARE", r"SOFTWARE|LICENCA|SUBSCRICAO|ASSINATURA DE SISTEMA|HOSPEDAGEM"),
    ("PLANO DE SAÚDE", r"PLANO DE SAUDE|UNIMED|CONVENIO MEDICO"),
    ("SEGUROS", r"SEGURO LOJA|SEGURO EMPRESARIAL|SEGURO PATRIMONIAL"),
]


def normal(value:object)->str:
    return ''.join(c for c in unicodedata.normalize('NFKD',str(value or '').upper()) if not unicodedata.combining(c)).strip()


def text_value(value:object)->str:
    if value is None or isinstance(value,bool):return '' if value is None else str(value)
    if isinstance(value,float) and value.is_integer():return str(int(value))
    if isinstance(value,datetime):return value.strftime('%Y-%m-%d')
    return str(value).strip()


def cnpj(value:object)->str:
    value=text_value(value)
    if not value:return ''
    digits=re.sub(r'\D','',value)
    return digits.zfill(14) if 1<=len(digits)<=14 else value[:24]


def excel_date(value:object)->str|None:
    if value is None or value=='':return None
    if isinstance(value,datetime):return value.date().isoformat()
    if isinstance(value,date):return value.isoformat()
    if isinstance(value,(int,float)) and 20000<=float(value)<=90000:
        try:return convert_date(float(value)).date().isoformat()
        except (ValueError,OverflowError,TypeError):return None
    text=text_value(value)
    for fmt in ('%Y-%m-%d','%d/%m/%Y','%d.%m.%Y','%d-%m-%Y'):
        try:return datetime.strptime(text[:10],fmt).date().isoformat()
        except ValueError:continue
    return None


def cents(raw:object)->int|None:
    if raw is None or raw=='':return None
    try:
        if isinstance(raw,str):
            cleaned=raw.replace('R$','').strip().replace(' ','')
            if ',' in cleaned:cleaned=cleaned.replace('.','').replace(',','.')
            raw=cleaned
        amount=Decimal(str(raw)); value=int((amount*100).quantize(Decimal('1')))
        return value if Decimal('0')<amount<=Decimal('100000000000') else None
    except (InvalidOperation,ValueError,OverflowError):return None


def recurring_kind(cat:str,description:str)->str:
    value=normal(cat)+' '+normal(description)
    for title,pattern in RECURRING:
        if re.search(pattern,value):return title
    return ''


def operation(source:str,store:str,description:str)->str:
    if source in {'SAMSUNG','MOTOROLA','TIM'}:return source
    hay=normal(store+' '+description)
    # Na base de despesas/outros, a loja costuma identificar a marca.
    for name in ['SAMSUNG','MOTOROLA','TIM']:
        if re.search(r'(^|\W)'+name+r'(\W|$)',hay):return name
    return 'CORPORATIVO / OUTROS'


def iter_source(file:Path,source:str):
    if file.suffix.lower()=='.xlsb':
        with open_workbook(str(file)) as book:
            tab=next((n for n in book.sheets if normal(n).replace('Í','I').startswith('TITULOS A VENCER')),None)
            if tab is None:raise ValueError(f'{file.name}: aba TÍTULOS A VENCER não encontrada')
            with book.get_sheet(tab) as sheet:
                for row in sheet.rows(sparse=True):
                    values={c.c+1:c.v for c in row}
                    if values:yield (row[0].r+1 if row else 0),values
    else:
        with closing(load_workbook(filename=str(file),read_only=True,data_only=True,keep_links=False)) as book:
            tab=next((n for n in book.sheetnames if normal(n).startswith('TITULOS A VENCER')),None)
            if tab is None:raise ValueError(f'{file.name}: aba TÍTULOS A VENCER não encontrada')
            for n,row in enumerate(book[tab].iter_rows(values_only=True),1):
                values={j+1:v for j,v in enumerate(row) if v is not None}
                if values:yield n,values


def rows_for_file(file:Path,source:str):
    mapping=COLUMNS[source];titles=[];issues=[];used=Counter();header=False
    month_col = 10 if source in {'DESPESAS','OUTROS'} else 8
    for row_num,raw in iter_source(file,source):
        def get(key:str):return raw.get(mapping[key]) if mapping.get(key) else None
        # Exigir o cabeçalho antes de contabilizar linhas (evita somar instruções nas primeiras linhas).
        flat=' '.join(normal(x) for x in list(raw.values())[:30]);
        if not header:
            if 'VENCIMENTO' in flat and 'VALOR' in flat and ('FORNECEDOR' in flat or 'RAZAOSOCIAL' in flat):
                if re.sub(r'\s+', '', normal(raw.get(month_col))) not in {'MESNF','MESDANF'}:
                    raise ValueError(f'{source}: coluna de mês da NF não reconhecida')
                header=True
            continue
        value=cents(get('amount'))
        if value is None:continue
        supplier=text_value(get('supplier'))[:300]
        if not supplier:continue
        due=excel_date(get('due_date'))
        paid=excel_date(get('payment_date'))
        issued=excel_date(get('issue_date'))
        invoice_month=(excel_date(raw.get(month_col)) or '')[:7]
        if paid and paid<'2025-01-01' and (not due or due<'2025-01-01'):
            continue
        # Sempre inclui os sem baixa, mesmo anteriores a 2025, para revisão.
        companycnpj=cnpj(get('company_cnpj'))
        scnpj=cnpj(get('supplier_cnpj'))
        invoice=text_value(get('invoice'))[:100]
        installment=text_value(get('installment'))[:100]
        description=text_value(get('description'))[:650]
        category=text_value(get('category'))[:150]
        store=text_value(get('store'))[:150]
        status=normal(get('status'))[:80]
        if source=='SAMSUNG' and not description:description=category
        if source=='MOTOROLA' and not description:description=category
        flags=[]
        if not invoice_month and raw.get(month_col):flags.append('MÊS NF INVÁLIDO')
        for field in ('issue_date','due_date','payment_date'):
            if get(field) and not excel_date(get(field)):flags.append('DATA INVÁLIDA '+field)
        if not due:flags.append('SEM VENCIMENTO')
        if status=='OK' and not paid:flags.append('STATUS OK SEM DATA PAGAMENTO')
        if status not in {'OK','ENVIAR','PENDENTE',''}:flags.append('STATUS ORIGINAL NÃO RECONHECIDO')
        if paid and status in {'ENVIAR','PENDENTE'}:flags.append('PAGAMENTO REGISTRADO COM STATUS DOCUMENTAL PENDENTE')
        if not invoice:flags.append('SEM NOTA / IDENTIFICADOR')
        recurring=recurring_kind(category,description)
        # Chave não usa valor/vencimento (alterações devem atualizar mesmo título).
        base='|'.join([source,companycnpj,scnpj,normal(supplier),normal(store),
          normal(invoice),normal(installment),issued or '',
          (due or '')[:7] if not invoice else '',normal(description)[:75] if not invoice else ''])
        if not invoice and not installment and not due:base+=f'|linha:{row_num}'
        used[base]+=1
        if used[base]>1:flags.append('POSSÍVEL DUPLICIDADE / PARCELA REPETIDA')
        key=hashlib.sha256((base+'|'+str(used[base])).encode('utf-8')).hexdigest()
        doc=text_value(get('document'))[:180]
        title=dict(id=key,source=source,supplier=supplier,supplier_cnpj=scnpj,company=text_value(get('company'))[:150],
            company_cnpj=companycnpj,operation=operation(source,store,description),store=store,
            invoice=invoice,installment=installment,description=description,category=category,
            invoice_month=invoice_month,issue_date=issued,original_due_date=None,due_date=due,payment_date=paid,
            amount_cents=value,recurring=1 if recurring else 0,recurring_kind=recurring,
            document_status=doc,sheet_status=status,notes=text_value(get('note'))[:2000],
            alerts=flags,source_row=row_num)
        titles.append(title)
        if flags:issues.append({'fonte':source,'linha':row_num,'fornecedor':supplier,'nota':invoice,
                                'valor':value/100,'vencimento':due,'situacao':status,'alertas':' | '.join(flags)})
    if not header:raise RuntimeError(f'Cabeçalho não identificado na planilha {file.name}.')
    if not titles:raise RuntimeError(f'A planilha {file.name} não gerou nenhum título. Sincronização abortada.')
    return titles,issues


def login_for_sync(base: str, replace_saved: bool=False) -> str:
    """Autenticação normal do TeleFluxo; credenciais protegidas pelo cofre do Windows.

    O token de sessão é emitido automaticamente pelo /login e só permanece
    na memória deste processo. O operador não configura nenhuma chave de serviço.
    """
    try:
        import keyring
    except ImportError as exc:
        raise RuntimeError('Instale requirements-financeiro.txt novamente (biblioteca keyring).') from exc

    email = None if replace_saved else keyring.get_password(CREDENTIAL_SERVICE, 'email')
    password = None if replace_saved else keyring.get_password(CREDENTIAL_SERVICE, 'password')
    if not email or not password:
        if not sys.stdin.isatty():
            raise RuntimeError('Cadastre o login uma vez no Windows executando --configurar-login antes de agendar.')
        print('Use seu e-mail e senha ADMINISTRATIVOS já existentes no TeleFluxo.')
        email = input('E-mail TeleFluxo: ').strip()
        password = getpass.getpass('Senha TeleFluxo (não será exibida): ')
        if not email or not password:
            raise RuntimeError('E-mail e senha são necessários para a primeira configuração.')

    url = base.rstrip('/') + '/login'
    payload = json.dumps({'email':email,'password':password}).encode('utf-8')
    try:
        with request.urlopen(request.Request(url, data=payload,
            headers={'Content-Type':'application/json','Accept':'application/json'},
            method='POST'),timeout=60) as response:
            data = json.loads(response.read().decode('utf-8'))
    except error.HTTPError as ex:
        detail=ex.read(300).decode('utf-8','replace')
        raise RuntimeError(f'Login existente recusado (HTTP {ex.code}): {detail}') from ex
    except error.URLError as ex:
        raise RuntimeError(f'Não foi possível acessar o login do TeleFluxo em {base}: {ex}') from ex
    token=data.get('metasToken') if isinstance(data,dict) else None
    if not isinstance(token,str) or not token:
        raise RuntimeError('O login não retornou sessão válida (verifique METAS_SESSION_SECRET do backend).')
    role=str(data.get('role') or '').strip().upper()
    is_admin=data.get('isAdmin') in (True,1,'1') or role in ('ADM','ADMIN','MASTER')
    if not is_admin or str(data.get('department') or '').strip().upper()=='PERFIL_ANALISTA_SAMSUNG':
        raise RuntimeError('A conta atual não tem perfil de administrador para sincronizar o financeiro.')
    keyring.set_password(CREDENTIAL_SERVICE, 'email', email)
    keyring.set_password(CREDENTIAL_SERVICE, 'password', password)
    return token


def http_json(base:str,token:str,endpoint:str,method='GET',body=None):
    url=base.rstrip('/')+'/api/contas-pagar'+endpoint
    payload=None if body is None else json.dumps(body,ensure_ascii=False,separators=(',',':')).encode('utf-8')
    headers={'Authorization':f'Bearer {token}','Accept':'application/json'}
    if payload is not None:headers['Content-Type']='application/json'
    last=None
    for attempt in range(5):
        try:
            with request.urlopen(request.Request(url,data=payload,headers=headers,method=method),timeout=85) as r:
                return json.loads(r.read().decode('utf-8'))
        except error.HTTPError as ex:
            message=ex.read(800).decode('utf-8','replace')
            if ex.code not in (429,500,502,503,504,520,522,524):
                raise RuntimeError(f'API recusou {endpoint}: HTTP {ex.code}: {message}') from ex
            last=f'HTTP {ex.code}: {message}'
        except (error.URLError,TimeoutError,ConnectionError) as ex:last=str(ex)
        print(f'   Falha transitória {endpoint}: {last}; tentativa {attempt+1}/5')
        if attempt<4:time.sleep(min(30,2**attempt*3))
    raise RuntimeError(f'Não foi possível concluir {endpoint}: {last}')


def run():
    parser=argparse.ArgumentParser(description='Consolidação diária de Contas a Pagar do TeleFluxo')
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--conferir',action='store_true',help='Somente conferir localmente; não envia dados')
    group.add_argument('--enviar',action='store_true',help='Validar e enviar lote completo para a API selecionada')
    group.add_argument('--configurar-login',action='store_true',help='Guardar e validar uma vez o login ADMIN existente no Windows')
    parser.add_argument('--pasta',default=DEFAULT_FOLDER,help='Pasta com os cinco Excel (preferencialmente UNC)')
    parser.add_argument('--url',default=DEFAULT_API,help='Backend de destino; padrão local: http://localhost:3000')
    parser.add_argument('--saida',default=str(Path(__file__).resolve().parent/'financeiro_saida'),help='Diretório para auditoria local')
    parser.add_argument('--forcar',action='store_true',help='Reenviar mesmo com hash igual ao do Render')
    args=parser.parse_args()
    if args.configurar_login:
        login_for_sync(args.url,replace_saved=True)
        print('Login administrativo validado e salvo no Cofre de Credenciais do Windows.')
        return 0
    folder=Path(args.pasta);out=Path(args.saida)
    if not folder.is_dir():raise RuntimeError(f'Pasta não acessível: {folder}. Use o caminho UNC em tarefas agendadas.')
    titles=[];issues=[];source_counts={}
    for source,filename in FILES.items():
        file=folder/filename
        if not file.is_file():raise FileNotFoundError(f'Arquivo obrigatório ausente: {file}')
        print(f'[{source}] Lendo {file.name}...')
        rows,notes=rows_for_file(file,source)
        titles.extend(rows);issues.extend(notes);source_counts[source]=len(rows)
        print(f'    {len(rows):,} títulos selecionados; {len(notes):,} com avisos')
    titles.sort(key=lambda x:x['id'])
    digest=hashlib.sha256('\n'.join('|'.join([r['id'],str(r['amount_cents']),r['due_date'] or '',
               r['payment_date'] or '',r['sheet_status'],r['description'],r['category'],r['store'],
               r['notes'],r['document_status'],r['recurring_kind'],json.dumps(r['alerts'],ensure_ascii=False,separators=(',',':')),r['invoice_month']])
               for r in titles).encode('utf-8')).hexdigest()
    paid=[r for r in titles if r['payment_date']]
    no_receipt=[r for r in titles if not r['payment_date']]
    summary={'capturado_em':datetime.now().isoformat(timespec='seconds'),'fontes':source_counts,
      'titulos':len(titles),'pagos_com_data':len(paid),'sem_data_pagamento':len(no_receipt),
      'valor_sem_baixa_centavos':sum(r['amount_cents'] for r in no_receipt),
      'sem_vencimento':sum(not r['due_date'] for r in titles),
      'status_ok_sem_pagamento':sum(r['sheet_status']=='OK' and not r['payment_date'] for r in titles),
      'recorrentes':sum(r['recurring'] for r in titles),'alertas':len(issues),'hash_sha256':digest}
    out.mkdir(parents=True,exist_ok=True)
    (out/'resumo_financeiro.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
    with (out/'auditoria_financeiro.csv').open('w',newline='',encoding='utf-8-sig') as f:
        w=csv.DictWriter(f,fieldnames=['fonte','linha','fornecedor','nota','valor','vencimento','situacao','alertas'],delimiter=';');w.writeheader();w.writerows(issues)
    print(json.dumps(summary,ensure_ascii=False,indent=2))
    if args.conferir:
        print(f'CONFERÊNCIA PRONTA. Arquivos locais em: {out}')
        print('Nenhum dado foi enviado. Revise as divergências antes de usar --enviar.')
        return 0
    base=args.url
    token=login_for_sync(base)
    remote=http_json(base,token,'/sync/status')
    if remote.get('digest')==digest and not args.forcar:
        print('Render já possui esta versão; nenhuma alteração enviada.')
        return 0
    started=http_json(base,token,'/sync/start','POST',{'expected_rows':len(titles),'digest':digest,'sources':list(FILES)})
    sync=started['snapshotId']; batch=min(200,int(started.get('maxBatch',400)))
    try:
        for i in range(0,len(titles),batch):
            result=http_json(base,token,'/sync/chunk','POST',{'snapshotId':sync,'rows':titles[i:i+batch]})
            print(f'   Enviados {min(i+batch,len(titles))}/{len(titles)}; confirmados {result.get("received")}')
        finished=http_json(base,token,'/sync/finalize','POST',{'snapshotId':sync})
        print('SINCRONIZAÇÃO PUBLICADA:',json.dumps(finished,ensure_ascii=False))
    except Exception:
        try:http_json(base,token,'/sync/abort','POST',{'snapshotId':sync})
        except Exception:pass
        raise
    return 0

if __name__=='__main__':
    try:sys.exit(run())
    except Exception as exc:
        print(f'ERRO: {exc}',file=sys.stderr);sys.exit(1)
