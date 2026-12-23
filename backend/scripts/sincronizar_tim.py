#!/usr/bin/env python3
"""TeleFluxo TIM: importa também SEGUROS quando disponível, além de API_VENDAS, API_SERVICOS, API_ESTOQUE e API_BURST.
Python 3.10+; biblioteca padrão. Não abre nem altera Excel, não acessa Samsung.
"""
import argparse
import collections
import datetime as dt
import hashlib
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import sqlite3
import sys
import time
import unicodedata
import urllib.request
import urllib.error
import xml.etree.ElementTree as ET
import zipfile
from decimal import Decimal, InvalidOperation

NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
REL = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
SHEETS = {'APIVENDAS':'sales','APISERVICOS':'services','APIESTOQUE':'stock','APIBURST':'burst'}
EXCEL_DEFAULT = r'C:\Users\Usuario\Desktop\API_DTS\2.0\DEMONSTRATIVO DE VENDAS.xlsm'
HERE = Path(__file__).resolve().parent
URL_DEFAULT = 'https://telefluxo-aplicacao.onrender.com'
VERSION = 2


def norm(v):
    return re.sub(r'\s+', ' ', ''.join(c for c in unicodedata.normalize('NFKD', str(v or '')) if not unicodedata.combining(c)).upper()).strip()


def heading(v):
    return re.sub(r'[^A-Z0-9]', '', norm(v))


def store_key(v):
    s = norm(v).replace('–', '-').replace('—', '-')
    s = re.sub(r'^TIM\s+', '', s)
    s = re.sub(r'\s*-\s*', ' ', s)
    return 'TIM ' + s if s else 'SEM FILIAL'


def text(v):
    return str(v).strip() if v is not None and not is_error(v) else ''


def is_error(v):
    return isinstance(v, str) and v.strip().upper() in {'#N/A','#N/D','#REF!','#VALUE!','#VALOR!','#DIV/0!','#NAME?','#NUM!','#NULL!','#SPILL!','#CALC!'}


def num(v, required=False):
    if v is None or v == '' or is_error(v):
        if required: raise ValueError('valor numérico obrigatório ausente/erro de Excel')
        return None
    s = str(v).strip().replace('R$', '').replace(' ', '').replace('\u00a0','')
    if ',' in s: s = s.replace('.', '').replace(',', '.')
    try: d = Decimal(s)
    except InvalidOperation as e: raise ValueError('valor numérico inválido') from e
    if not d.is_finite() or abs(d) > Decimal('100000000000'): raise ValueError('valor numérico fora do domínio')
    return float(d)


def date(v, required=True):
    if not v or is_error(v):
        if required: raise ValueError('data obrigatória ausente')
        return None
    s = str(v).strip().split('T')[0].split(' ')[0]
    for fmt in ('%d/%m/%Y','%Y-%m-%d','%d-%m-%Y','%Y/%m/%d'):
        try: return dt.datetime.strptime(s,fmt).date().isoformat()
        except ValueError: pass
    try:
        x = float(s)
        if 20000 <= x <= 100000: return (dt.date(1899,12,30)+dt.timedelta(days=int(x))).isoformat()
    except ValueError: pass
    if required: raise ValueError('data inválida')
    return None


def read_xlsm(path):
    """Leitura stream de OOXML, valores salvos (cache de fórmulas).
    Sem recalcular macros. SEGUROS é opcional.
    """
    with zipfile.ZipFile(path) as z:
        wb = ET.fromstring(z.read('xl/workbook.xml'))
        settings = wb.find(NS+'workbookPr')
        if settings is not None and settings.get('date1904') in ('1','true'):
            raise ValueError('Calendário Excel 1904 não suportado; exporte para calendário 1900.')
        rels = {e.get('Id'):e.get('Target') for e in ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
        sheets = {}
        for sh in wb.iter(NS+'sheet'):
            k = 'insurance' if heading(sh.get('name'))=='SEGUROS' else SHEETS.get(heading(sh.get('name')))
            if k:
                target = rels[sh.get(REL+'id')]
                sheets[k] = target.lstrip('/') if target.startswith('/') else str(PurePosixPath('xl')/target)
        if set(sheets)-{"insurance"} != set(SHEETS.values()): raise ValueError('São obrigatórias as abas API_VENDAS, API_SERVICOS, API_ESTOQUE e API_BURST.')
        strings = []
        if 'xl/sharedStrings.xml' in z.namelist():
            with z.open('xl/sharedStrings.xml') as f:
                for _, e in ET.iterparse(f,events=('end',)):
                    if e.tag == NS+'si':
                        strings.append(''.join(t.text or '' for t in e.iter(NS+'t')))
                        e.clear()
        for kind, path_sheet in sheets.items():
            headers = None
            with z.open(path_sheet) as fh:
                for _, row in ET.iterparse(fh,events=('end',)):
                    if row.tag != NS+'row': continue
                    number=int(row.get('r','0')); cells={}; errors=[]; missing=[]
                    for c in row.findall(NS+'c'):
                        key=re.match(r'[A-Z]+',c.get('r','A')).group(); mode=c.get('t'); val=c.findtext(NS+'v')
                        if mode=='s' and val is not None: val=strings[int(val)]
                        elif mode=='inlineStr': val=''.join(t.text or '' for t in c.iter(NS+'t'))
                        if mode=='e' or is_error(val): errors.append(key)
                        if c.find(NS+'f') is not None and val is None and mode not in ('str','inlineStr'): missing.append(key)
                        if val is not None and str(val).strip(): cells[key]=val
                    row.clear()
                    if not cells: continue
                    if headers is None:
                        headers = {col:heading(value) for col,value in cells.items()}
                        needed = {'insurance':{'LOJA','DATA','VENDEDOR','VALORSEGURO','SITUACAO'},'sales':{'VENDEDOR','ID','FILIAL','DATAPEDIDO','TIPODEPEDIDO','QTDE','VALORTOTAL','LOJALIQUIDA','VALORTOTALLIQUIDO','DESCRICAO2'},'services':{'VENDEDOR','MODALIDADE','FILIAL','DATAATIVACAO','DATAVENDA','STATUSATIVACAO','TIPOSERVICO','LIQUIDO','VALORFRANQUIA','COMISSAO'},'stock':{'FILIALESTOQUE','DEPOSITOATUAL','CODIGOPRODUTO','SALDO','VALORVENDA','CUSTOTOTAL','CATEGORIAREAL'},'burst':{'FORNECEDOR','CNPJ','FILIAL','ORDEM','DATACREDITO','VALORCREDITO','LOJA'}}[kind]
                        if kind=='burst' and headers.get('F')!='VALORCREDITO': raise ValueError('API_BURST: a coluna F precisa ser Valor Crédito.')
                        if not needed.issubset(headers.values()): raise ValueError(f'{kind}: colunas obrigatórias ausentes: {sorted(needed-set(headers.values()))}')
                        continue
                    record = {headers[k]:v for k,v in cells.items() if k in headers}
                    yield kind,number,record,[headers.get(k,k) for k in errors],[headers.get(k,k) for k in missing]


def category(v, fallback):
    if text(v) and norm(v) != '0': return norm(v)
    return norm(fallback) or 'SEM CLASSIFICACAO'


def liquid(v):
    return {'OK':'OK','NAO OK':'NAO OK'}.get(norm(text(v)), 'PENDENTE')


def load(path):
    data = {k:[] for k in SHEETS.values()}; report = {k:collections.Counter() for k in data}; errors = {k:collections.Counter() for k in data}; absent = {k:collections.Counter() for k in data}; area_map = {}; store_aliases=collections.defaultdict(set); burst_orders=collections.defaultdict(list)
    insurance=[]
    for kind, row_no, r, errs, missing in read_xlsm(path):
        g=lambda k:r.get(k)
        if kind=='insurance':
            if not any(text(g(k)) for k in ('DATA','VALORSEGURO','VENDEDOR','LOJA')): continue
            if set(errs+missing)&{'DATA','VALORSEGURO','VENDEDOR','LOJA'}: raise ValueError(f'SEGUROS linha {row_no}: confira os dados.')
            alias=text(g('LOJA2'))
            store=store_key(alias if alias and alias!='0' else re.sub(r'^TELECEL\s*-\s*','',norm(g('LOJA'))))
            if store=='SEM FILIAL':raise ValueError(f'SEGUROS linha {row_no}: loja ausente')
            insurance.append(dict(source_row=row_no,date=date(g('DATA')),store=store,seller=norm(text(g('VENDEDOR'))) or 'SEM VENDEDOR',status=norm(text(g('SITUACAO'))) or 'SEM STATUS',plan=text(g('PLANO')) or 'SEM PLANO',amount=g('VALORSEGURO')))
            continue
        if kind=='burst':
            if not any(text(g(k)) for k in ('ORDEM','DATACREDITO','VALORCREDITO','FILIAL')): continue
            try:
                if not text(g('ORDEM')) or not text(g('FILIAL')): raise ValueError('ordem ou filial ausente')
                if set(errs+missing)&{'DATACREDITO','VALORCREDITO','FILIAL','LOJA'}: raise ValueError('data, filial ou crédito com erro/fórmula sem cache')
                credit=num(g('VALORCREDITO'),True); d=date(g('DATACREDITO'))
                raw=store_key(g('FILIAL')); alias=store_key(g('LOJA') or g('FILIAL'))
                data[kind].append(dict(source_row=row_no,date=d,store=alias,credit=credit,raw_store=raw))
                # Identificador somente local para auditoria da repetição. CPF e serial não são importados.
                burst_orders[(norm(g('FORNECEDOR')),text(g('CNPJ')),text(g('ORDEM')))].append(credit)
            except ValueError as e: raise ValueError(f'API_BURST: linha {row_no}: {e}') from e
            continue
        # Linhas que contêm apenas fórmulas vazias não representam registros.
        anchor={'sales':'ID','services':'FILIAL','stock':'CODIGOPRODUTO'}[kind]
        if not text(g(anchor)):
            if kind=='sales' and not text(g('DATAPEDIDO')) and not text(g('FILIAL')): continue
            if kind=='services' and not text(g('DATAATIVACAO')): continue
            if kind=='stock' and not text(g('DESCRICAO')) and not text(g('SALDO')): continue
            raise ValueError(f'{kind}: linha {row_no}, identificador básico ausente.')
        errors[kind].update(errs); absent[kind].update(missing)
        try:
            if kind=='sales':
                s=store_key(g('LOJAPARABI') or g('FILIAL')); area=norm(text(g('AREA'))) or 'SEM AREA'; typ=norm(g('TIPODEPEDIDO'))
                if s=='SEM FILIAL' or not typ: raise ValueError('filial ou tipo de pedido ausente')
                store_aliases[store_key(g('FILIAL'))].add(s); store_aliases[s].add(s)
                if s in area_map and area_map[s]!=area: area_map[s]='MULTIPLAS AREAS'
                else: area_map[s]=area
                val=num(g('VALORTOTAL'),True); qty=num(g('QTDE'),True); net=num(g('VALORTOTALLIQUIDO')); st=liquid(g('LOJALIQUIDA')); sign=-1 if typ=='DEVOLUCAO' else 1
                # Devolução positiva na base entra como estorno; negativo já é mantido.
                signed=lambda v: -abs(v) if sign<0 else v
                cls=category(g('DESCRICAO2'),g('GRUPOESTOQUE'))
                stock_group=norm(g('GRUPOESTOQUE'))
                # Acessorios TIM precisam ser categoria separada no mix, nao aparelhos.
                # Priorizar o grupo original quando a categoria derivada for generica.
                if 'ACESSOR' in stock_group and 'TIM' in stock_group:
                    cls='ACESSORIOS TIM'
                elif 'ACESSOR' in cls and 'TIM' in cls:
                    cls='ACESSORIOS TIM'
                elif 'ACESSOR' in cls:
                    cls='ACESSORIO'
                elif 'APARELH' in cls:
                    cls='APARELHO'
                if cls=='SERVICO': cls='SERVICO'
                if is_error(g('DESCRICAO2')) or not text(g('DESCRICAO2')): report[kind]['categoria_fallback']+=1
                if st=='PENDENTE': report[kind]['liquido_pendente']+=1
                if net is None: report[kind]['valor_liquido_ausente']+=1
                if typ=='DEVOLUCAO': report[kind]['devolucoes']+=1
                data[kind].append(dict(source_row=row_no, order_id=text(g('ID')), date=date(g('DATAPEDIDO')), store=s, area=area, seller=norm(g('VENDEDOR')) or 'SEM VENDEDOR', order_type=typ, modality=norm(g('MODALIDADEVENDA')), product_code=text(g('CODPRODUTO')), product=text(g('DESCRICAOCOMERCIAL')) or text(g('DESCRICAO')) or 'SEM PRODUTO', category=cls, model=text(g('MODELO')), brand=text(g('MARCA')), coordinator=norm(text(g('COORDENADOR'))) or 'SEM COORDENADOR', liquid_status=st, quantity=signed(qty), source_total=val, revenue=signed(val), liquid_total=None if net is None else signed(net), unit_price=num(g('VALORUNITARIO')), cost=num(g('CUSTOLIQUIDO')), film=1 if norm(g('PELICULAS'))=='PELICULA' else 0))
            elif kind=='services':
                s=store_key(g('LOJAPARABI') or g('FILIAL')); modality=norm(g('MODALIDADE')); st=liquid(g('LIQUIDO')); cls=category(g('TIPOSERVICO'),'SEM CLASSIFICACAO')
                if not modality or s=='SEM FILIAL': raise ValueError('modalidade ou filial ausente')
                com=num(g('COMISSAO')); fran=num(g('VALORFRANQUIA'))
                if cls=='SEM CLASSIFICACAO':report[kind]['categoria_pendente']+=1
                if st=='PENDENTE':report[kind]['liquido_pendente']+=1
                if com is None:report[kind]['comissao_ausente']+=1
                if fran is None:report[kind]['franquia_ausente']+=1
                data[kind].append(dict(source_row=row_no,date=date(g('DATAATIVACAO')),sale_date=date(g('DATAVENDA'),False),store=s,area='',seller=norm(g('VENDEDOR')) or 'SEM VENDEDOR',modality=modality,category=cls,plan=text(g('PLANOOPERADORA')) or 'SEM PLANO',old_plan=text(g('PLANOANTIGO')),status=norm(g('STATUSATIVACAO')) or 'SEM STATUS',liquid_status=st, classification=norm(text(g('TIPOREAL'))) or 'SEM CLASSIFICACAO', loyalty=norm(g('FIDELIZACAO')),plan_value=num(g('VALORPLANO')),franchise=fran,commission=com))
            else:
                s=store_key(g('FILIALESTOQUE')); category_val=category(g('CATEGORIAREAL'),g('GRUPO')); deposit=norm(g('DEPOSITOATUAL')) or 'SEM DEPOSITO'; qty=num(g('SALDO'),True); p=num(g('VALORVENDA'),True); cost=num(g('CUSTOTOTAL'),True)
                if s=='SEM FILIAL':report[kind]['sem_filial']+=1
                data[kind].append(dict(source_row=row_no,store=s,area='',deposit=deposit,product_code=text(g('CODIGOPRODUTO')),product=text(g('DESCRICAO')),model=text(g('MODELO')) or text(g('DESCRICAO')),category=category_val,brand=norm(text(g('FABRICANTE'))) or 'SEM FABRICANTE',quantity=qty,unit_price=p,cost_total=cost,sale_value=qty*p,purchase_date=date(g('DATACOMPRA'),False),entry_date=date(g('DATAENTRADA'),False),available=1 if deposit=='NOVOS DISPONIVEIS' else 0))
            if missing: report[kind]['linhas_formula_sem_cache']+=1
        except ValueError as e: raise ValueError(f'{kind}: linha {row_no}: {e}') from e
    # Crédito pertence à filial e à data do crédito, nunca a um produto/vendedor.
    for row in data['burst']:
        alias=row.pop('raw_store'); candidates=store_aliases.get(row['store']) or store_aliases.get(alias) or set()
        if len(candidates)>1: raise ValueError(f'API_BURST: filial ambígua na linha {row["source_row"]}')
        if candidates: row['store']=next(iter(candidates))
        if row['store']=='SEM FILIAL': raise ValueError('API_BURST: filial não informada')
        if not candidates: report['burst']['filiais_sem_vendas_na_carga']+=1
    report['burst']['ordens_distintas']=len(burst_orders)
    report['burst']['ordens_repetidas']=sum(len(v)>1 for v in burst_orders.values())
    report['burst']['soma_primeiro_credito_por_ordem']=round(math.fsum(v[0] for v in burst_orders.values()),2)
    report['burst']['ordens_creditos_divergentes']=sum(len(set(v))>1 for v in burst_orders.values())
    for kind in ('services','stock'):
        for row in data[kind]:
            s=row['store']; row['area']=area_map.get(s,'DF' if s=='TIM CENTRO DE DISTRIBUICAO DF' else 'PA' if s=='TIM CENTRO DE DISTRIBUICAO PA' else 'SEM AREA')
    for k in data:
        if not data[k]: raise ValueError(f'{k}: aba sem registros; sincronização bloqueada para preservar a base existente.')
    # If formula caches missing, do not silently upload stale/unavailable derived values.
    for k in data:
        must={'sales':{'DESCRICAO2','LOJALIQUIDA','VALORTOTALLIQUIDO'},'services':{'TIPOSERVICO','LIQUIDO'},'stock':{'CATEGORIAREAL'},'burst':{'DATACREDITO','VALORCREDITO'}}[k]
        if any(absent[k][c] for c in must): raise ValueError(f'{k}: fórmula crítica sem valor salvo. Atualize/recalcule o Excel, salve e execute novamente.')
    quality={k:{**dict(report[k]),'erros_excel':dict(errors[k]),'formulas_sem_cache':dict(absent[k])} for k in data}
    # Não atribuir históricos antigos à competência atual.
    active_months=set(months(data['sales'])+months(data['services']))
    data['insurance']=[r for r in insurance if r['date'][:7] in active_months]
    for r in data['insurance']:
        r['amount']=num(r['amount'],True)
        choices=store_aliases.get(r['store'],set())
        if len(choices)==1:r['store']=next(iter(choices))
        if r['store'] not in area_map and not any(s['store']==r['store'] for s in data['services']):
            raise ValueError(f"SEGUROS linha {r['source_row']}: confira o vínculo da loja {r['store']}")
    quality['insurance']={'registros':len(data['insurance']),'fora_do_periodo':len(insurance)-len(data['insurance']),'valor':total(data['insurance'],'amount')}
    return data, quality


def months(rows):return sorted(set(r['date'][:7] for r in rows))
def total(rows,k):return round(math.fsum(r[k] or 0 for r in rows),2)

def audit(data,quality):
    sale,serv,stock=(data[k] for k in ('sales','services','stock'))
    return {'sales':{'rows':len(sale),'months':months(sale),'first':min(r['date'] for r in sale),'last':max(r['date'] for r in sale),'source_total':total(sale,'source_total'),'revenue':total(sale,'revenue'),'liquid_known':total(sale,'liquid_total'),'stores':len(set(r['store'] for r in sale)),'quantity':total([r for r in sale if r['order_type'] in ('VENDA','DEVOLUCAO')],'quantity')},'services':{'rows':len(serv),'months':months(serv),'first':min(r['date'] for r in serv),'last':max(r['date'] for r in serv),'released':sum(r['status']=='LIBERADO PARA PAGAMENTO' for r in serv),'pending_docs':sum(r['status']=='PENDENTE DE DOCUMENTACAO' for r in serv),'franchise':total(serv,'franchise'),'commission_known':total(serv,'commission')},'stock':{'rows':len(stock),'quantity':total(stock,'quantity'),'available_quantity':total([r for r in stock if r['available']],'quantity'),'cost_total':total(stock,'cost_total'),'sale_value':total(stock,'sale_value')},'burst':{'rows':len(data['burst']),'months':months(data['burst']),'first':min(r['date'] for r in data['burst']),'last':max(r['date'] for r in data['burst']),'credit':total(data['burst'],'credit'),'stores':len(set(r['store'] for r in data['burst']))},'quality':quality}


def encode(obj):return json.dumps(obj,ensure_ascii=False,allow_nan=False,separators=(',',':')).encode('utf-8')


def send(url, token, body):
    if not token or len(token)<32: raise ValueError('Configure TIM_SYNC_TOKEN (mínimo 32 caracteres) no Render e no terminal.')
    if not url.startswith('https://') and not re.match(r'^http://(localhost|127\.0\.0\.1)(:\d+)?$',url):raise ValueError('Use HTTPS ou localhost.')
    if len(body)>60*1024*1024:raise ValueError('Carga acima de 60 MB; divida por mês antes de importar.')
    request=urllib.request.Request(url.rstrip('/')+'/api/tim/sync',data=body,headers={'Content-Type':'application/json','Authorization':'Bearer '+token},method='POST')
    for attempt in range(1,5):
        try:
            with urllib.request.urlopen(request,timeout=300) as response:
                result=json.loads(response.read())
                if not result.get('ok'):raise RuntimeError('Resposta da API não confirma a publicação.')
                return result
        except urllib.error.HTTPError as e:
            msg=e.read(1000).decode('utf-8','replace')
            if e.code not in (429,502,503,504) or attempt==4:raise RuntimeError(f'HTTP {e.code}: {msg}') from e
            print(f'HTTP {e.code}; nova tentativa {attempt+1}/4.');time.sleep(attempt*4)
        except (urllib.error.URLError,TimeoutError) as e:
            if attempt==4:raise RuntimeError('Falha de conexão; consulte a última atualização antes de repetir.') from e
            print(f'Conexão indisponível; nova tentativa {attempt+1}/4.');time.sleep(attempt*4)


def save_local(path,data,digest,preserve_stock=False):
    path.parent.mkdir(parents=True,exist_ok=True)
    with sqlite3.connect(path) as db:
        db.execute('CREATE TABLE IF NOT EXISTS tim_rows (dataset TEXT, month TEXT, row_no INTEGER, data TEXT, PRIMARY KEY(dataset, month, row_no))')
        db.execute('CREATE TABLE IF NOT EXISTS tim_meta (key TEXT PRIMARY KEY,value TEXT)')
        for k,rows in data.items():
            if k=='stock' and preserve_stock:continue
            parts=months(rows) if k!='stock' else ['snapshot']
            for m in parts:db.execute('DELETE FROM tim_rows WHERE dataset=? AND month=?',(k,m))
            db.executemany('INSERT INTO tim_rows VALUES (?,?,?,?)',((k,r['date'][:7] if k!='stock' else 'snapshot',r['source_row'],encode(r).decode()) for r in rows))
        db.execute('INSERT OR REPLACE INTO tim_meta VALUES (?,?)',('source_hash',digest))


def resolve_token():
    token=os.getenv('TIM_SYNC_TOKEN','').strip()
    if len(token)<32 and os.name=='nt':
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER,'Environment') as key:
                token=str(winreg.QueryValueEx(key,'TIM_SYNC_TOKEN')[0]).strip()
        except OSError: pass
    if len(token)<32 and sys.stdin.isatty():
        import getpass
        token=getpass.getpass('Cole o TIM_SYNC_TOKEN cadastrado no Render (entrada oculta): ').strip()
    if len(token)<32: raise ValueError('TIM_SYNC_TOKEN ausente ou curto (mínimo 32 caracteres).')
    return token


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('excel',nargs='?',default=os.getenv('TIM_EXCEL_PATH',EXCEL_DEFAULT))
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument('--enviar',dest='enviar',action='store_true',help='publica os dados (padrão)')
    mode.add_argument('--conferir',dest='enviar',action='store_false',help='somente valida, sem enviar')
    parser.set_defaults(enviar=True)
    parser.add_argument('--url',default=os.getenv('TIM_BACKEND_URL',URL_DEFAULT))
    parser.add_argument('--preservar-estoque',action='store_true',help='importa também SEGUROS quando disponível, além de as partes históricas de vendas/serviços; mantém estoque remoto atual')
    parser.add_argument('--permitir-regressao',action='store_true',help='permite substituir mês por uma cobertura de datas menor; use apenas para correções homologadas')
    parser.add_argument('--db-local',default=str(HERE/'database'/'tim_vendas_local.db'))
    parser.add_argument('--auditoria',default=str(HERE/'tim_auditoria.json'))
    args=parser.parse_args(); path=Path(args.excel).expanduser()
    if not path.is_file(): raise FileNotFoundError(f'Arquivo não encontrado: {path.resolve()}')
    token=resolve_token() if args.enviar else ''
    print('Importando API_VENDAS, API_SERVICOS, API_ESTOQUE e API_BURST...')
    data,quality=load(path); summary=audit(data,quality); Path(args.auditoria).write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf8')
    print(json.dumps(summary,ensure_ascii=False,indent=2))
    if not args.enviar:
        print('CONFERÊNCIA CONCLUÍDA. Nada foi enviado. Use --enviar após validar os totais.');return
    payload={'version':VERSION,'rows':data,'allow_regression':args.permitir_regressao,'preserve_stock':args.preservar_estoque,'source':path.name}
    digest=hashlib.sha256(encode(payload)).hexdigest();payload['digest']=digest
    result=send(args.url,token,encode(payload));print('PUBLICAÇÃO CONFIRMADA:',json.dumps(result,ensure_ascii=False))
    try: save_local(Path(args.db_local),data,digest,args.preservar_estoque)
    except Exception as e: print('ATENÇÃO: servidor publicado, mas cópia local não foi gravada:',e);return
    print('TIM sincronizada. Cópia local:',args.db_local)


if __name__=='__main__':
    try:main()
    except Exception as exc:print('ERRO:',exc,file=sys.stderr);sys.exit(1)
