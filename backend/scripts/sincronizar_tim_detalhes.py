#!/usr/bin/env python3
"""Complemento anual TIM: totais por dia/vendedor/categoria e por dia/produto.

Nao altera o sincronizador diario, o historico anual de faturamento, nem dados Samsung.
Sempre conferir antes de enviar; cada mes e enviado por uma transacao isolada.
Exemplo:
  py backend/scripts/sincronizar_tim_detalhes.py --arquivo "C:\\...\\vendas_ano_atual.xlsx" --ano 2026 --ate 2026-11 --conferir
  py backend/scripts/sincronizar_tim_detalhes.py --arquivo "C:\\...\\vendas_ano_atual.xlsx" --ano 2026 --ate 2026-11 --enviar
"""
from __future__ import annotations
import argparse
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
FIELDS = {"A": "area", "B": "region", "D": "store", "F": "date", "G": "order_type", "J": "seller", "AB": "product_code", "AE": "product", "AF": "quantity", "AH": "value", "AP": "stock_group", "AR": "category"}
HEADERS = {"A": "AREA", "B": "REGIONAL", "D": "FILIAL", "F": "DATA PEDIDO", "G": "TIPO DE PEDIDO", "J": "VENDEDOR", "AB": "PRODUTO", "AE": "DESCRICAO COMERCIAL", "AF": "QTDE", "AH": "VALOR TOTAL", "AP": "GRUPO ESTOQUE", "AR": "CATEGORIA"}
SELLER_FIELDS = ("date", "store", "area", "region", "seller", "category", "cents", "quantity_milli", "records")
PRODUCT_FIELDS = ("date", "store", "area", "region", "category", "product_code", "product", "cents", "quantity_milli", "records")
URL = "https://telefluxo-aplicacao.onrender.com"


def norm(v: object) -> str:
    return re.sub(r"\s+", " ", "".join(c for c in unicodedata.normalize("NFKD", str(v or "")) if not unicodedata.combining(c)).upper()).strip()


def store_key(v: object) -> str:
    x = norm(v).replace("–", "-").replace("—", "-")
    x = re.sub(r"^TIM\s+", "", x)
    x = re.sub(r"\s*-\s*", " ", x)
    return "TIM " + x if x else "SEM FILIAL"


def val_decimal(v: object) -> Decimal:
    if v is None or str(v).strip() == "":
        raise ValueError("valor ou quantidade vazio")
    raw = str(v).strip().replace("R$", "").replace(" ", "").replace("\u00a0", "")
    if "," in raw:
        raw = raw.replace(".", "").replace(",", ".")
    try:
        dec = Decimal(raw)
    except InvalidOperation as e:
        raise ValueError("valor numerico invalido") from e
    if not dec.is_finite() or abs(dec) > 10**10:
        raise ValueError("valor numerico fora do intervalo")
    return dec


def scaled(dec: Decimal, factor: int) -> int:
    return int((dec * factor).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def parsedate(v: object) -> str:
    txt = str(v or "").strip()
    if not txt:
        raise ValueError("data nao preenchida")
    for f in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%Y/%m/%d"):
        try:
            return datetime.strptime(txt[:10], f).date().isoformat()
        except ValueError:
            pass
    try:
        x = val_decimal(txt)
        if 20000 <= x <= 100000:
            return (date(1899, 12, 30) + timedelta(days=int(x))).isoformat()
    except ValueError:
        pass
    raise ValueError("data invalida")


def classify(group: object, category: object, product: object) -> str:
    group, category = norm(group), norm(category)
    # A coluna AR frequentemente traz 'OUTRAS' mesmo para chips e acessorios.
    if "ACESSOR" in group and "TIM" in group:
        return "ACESSORIOS TIM"
    if "ACESSOR" in group:
        return "ACESSORIO"
    if any(x in group for x in ("APARELHO", "CELULAR", "SMARTPHONE")):
        return "APARELHO"
    if "CHIP" in group or "ESIM" in group or "E-SIM" in group:
        return "CHIP"
    if "SEGURO" in group:
        return "SEGURO"
    if "SERVICO" in group:
        return "SERVICO"
    if "ACESSOR" in category and "TIM" in category:
        return "ACESSORIOS TIM"
    if "ACESSOR" in category:
        return "ACESSORIO"
    if category and category != "OUTRAS":
        return category
    description = norm(product)
    if "TIMCHIP" in description or "E-SIM" in description:
        return "CHIP"
    return group if group and group not in ("OUTRAS", "GERAL") else "OUTRAS"


def rows(path: Path):
    with zipfile.ZipFile(path) as z:
        book = ET.fromstring(z.read("xl/workbook.xml"))
        prop = book.find(NS + "workbookPr")
        if prop is not None and prop.get("date1904") in ("1", "true"):
            raise ValueError("Calendario Excel 1904 nao suportado")
        links = {r.get("Id"): r.get("Target") for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
        target = None
        for sh in book.iter(NS + "sheet"):
            if sh.get("name") == "vendas_ano_atua":
                source = links[sh.get(REL + "id")]
                target = source.lstrip("/") if source.startswith("/") else str(PurePosixPath("xl") / source)
        if target is None:
            raise ValueError("A aba vendas_ano_atua nao foi encontrada")
        shared = []
        if "xl/sharedStrings.xml" in z.namelist():
            with z.open("xl/sharedStrings.xml") as f:
                for _, el in ET.iterparse(f, events=("end",)):
                    if el.tag == NS + "si":
                        shared.append("".join(t.text or "" for t in el.iter(NS + "t")))
                        el.clear()
        with z.open(target) as f:
            header = False
            for _, r in ET.iterparse(f, events=("end",)):
                if r.tag != NS + "row":
                    continue
                rownum = int(r.get("r", "0"))
                values: dict[str, str] = {}
                for c in r.findall(NS + "c"):
                    match = re.match(r"[A-Z]+", c.get("r", ""))
                    if not match or match.group() not in FIELDS:
                        continue
                    key = match.group()
                    v = c.findtext(NS + "v")
                    if c.get("t") == "s" and v is not None:
                        v = shared[int(v)]
                    elif c.get("t") == "inlineStr":
                        v = "".join(t.text or "" for t in c.iter(NS + "t"))
                    if c.get("t") == "e" or (c.find(NS + "f") is not None and v is None):
                        raise ValueError(f"Erro/fórmula sem cache: linha {rownum}, coluna {key}")
                    values[key] = v or ""
                r.clear()
                if not header:
                    if not values:
                        continue
                    bad = [c for c, expected in HEADERS.items() if norm(values.get(c)) != expected]
                    if bad:
                        raise ValueError("Cabecalhos alterados nas colunas: " + ", ".join(bad))
                    header = True
                    continue
                if values.get("D") and values.get("F"):
                    yield rownum, {name: values.get(col, "") for col, name in FIELDS.items()}


def aggregate(file: Path, year: int, last_month: str):
    sellers = defaultdict(lambda: [0, 0, 0]); products = defaultdict(lambda: [0, 0, 0]); metrics = Counter()
    bymonth = defaultdict(lambda: Counter())
    for rownum, r in rows(file):
        try:
            dt = parsedate(r["date"])
            if not dt.startswith(f"{year}-") or dt[:7] > last_month:
                continue
            store = store_key(r["store"])
            if store == "SEM FILIAL":
                raise ValueError("filial ausente")
            cents = scaled(val_decimal(r["value"]), 100)
            qty = scaled(val_decimal(r["quantity"]), 1000)
            if "DEVOLU" in norm(r["order_type"]):
                cents, qty = -abs(cents), -abs(qty)
            seller = norm(r["seller"]) or "SEM VENDEDOR"
            area, region = norm(r["area"]) or "SEM AREA", norm(r["region"]) or "SEM REGIONAL"
            product = norm(r["product"]) or "SEM PRODUTO"
            product_code = re.sub(r"\s+", " ", str(r["product_code"])).replace("\x1f", " ").strip() or "SEM CODIGO"
            category = classify(r["stock_group"], r["category"], product)
            if any(len(v) > 180 for v in (store, area, region, seller, product, product_code, category)):
                raise ValueError("texto acima de 180 caracteres")
        except ValueError as exc:
            raise ValueError(f"Vendas historicas: linha {rownum}: {exc}") from exc
        sk = (dt, store, area, region, seller, category)
        pk = (dt, store, area, region, category, product_code, product)
        for tbl, key in ((sellers, sk), (products, pk)):
            tbl[key][0] += cents; tbl[key][1] += qty; tbl[key][2] += 1
        metrics["rows"] += 1
        bymonth[dt[:7]]["revenue_cents"] += cents
        bymonth[dt[:7]]["rows"] += 1
        bymonth[dt[:7]][category] += cents
    seller_by_month, product_by_month = defaultdict(list), defaultdict(list)
    for key, (cents, qty, cnt) in sorted(sellers.items()):
        seller_by_month[key[0][:7]].append(dict(zip(SELLER_FIELDS, (*key, cents, qty, cnt))))
    for key, (cents, qty, cnt) in sorted(products.items()):
        product_by_month[key[0][:7]].append(dict(zip(PRODUCT_FIELDS, (*key, cents, qty, cnt))))
    months = [f"{year}-{m:02d}" for m in range(1, int(last_month[-2:]) + 1)]
    if not all(by_month in bymonth for by_month in months):
        raise ValueError("Meses historicos incompletos: " + ", ".join(set(months) - set(bymonth)))
    payloads = []
    for month in months:
        s, p = seller_by_month[month], product_by_month[month]
        sales_cents = bymonth[month]["revenue_cents"]
        if sum(r["cents"] for r in s) != sales_cents or sum(r["cents"] for r in p) != sales_cents:
            raise ValueError("Inconsistencia interna na competencia " + month)
        fields = [month, str(sales_cents)]
        fields.extend("\x1f".join(str(row[k]) for k in SELLER_FIELDS) for row in s)
        fields.extend("\x1f".join(str(row[k]) for k in PRODUCT_FIELDS) for row in p)
        digest = hashlib.sha256("\n".join(fields).encode("utf-8")).hexdigest()
        payloads.append(dict(version=1, month=month, sellers=s, products=p, revenue_cents=sales_cents, digest=digest))
    totals = {"ano":year, "ate":last_month,"linhas_origem":metrics["rows"],"grupos_vendedor_dia":len(sellers),"grupos_produto_dia":len(products),"total_faturamento":round(sum(m["revenue_cents"] for m in bymonth.values())/100,2),"por_mes":[{"mes":p["month"],"vendedores":len(p["sellers"]),"produtos":len(p["products"]),"faturamento":p["revenue_cents"]/100} for p in payloads],"categorias":{cat:round(cents/100,2) for cat,cents in sorted(sum((Counter({k:v for k,v in c.items() if k not in ("rows","revenue_cents")}) for c in bymonth.values()),Counter()).items())}}
    return payloads, totals


def token() -> str:
    val = os.getenv("TIM_SYNC_TOKEN", "").strip()
    if len(val) < 32 and os.name == "nt":
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as env:
                val = str(winreg.QueryValueEx(env, "TIM_SYNC_TOKEN")[0]).strip()
        except OSError:
            pass
    if len(val) < 32:
        raise ValueError("Defina o mesmo TIM_SYNC_TOKEN do Render no Windows")
    return val


def send(url: str, secret: str, payload: dict) -> dict:
    if not url.startswith("https://") and not re.fullmatch(r"http://(?:localhost|127\.0\.0\.1)(?::\d+)?", url):
        raise ValueError("URL invalida: use HTTPS ou localhost")
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    if len(body) > 50 * 1024 * 1024:
        raise ValueError("Competencia acima de 50 MB; reduza o detalhamento")
    request = urllib.request.Request(url.rstrip("/") + "/api/tim/annual/details/sync", data=body, headers={"Authorization":"Bearer "+secret,"Content-Type":"application/json"}, method="POST")
    for attempt in range(1, 5):
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                result = json.loads(response.read())
                if not result.get("ok"):
                    raise ValueError("Resposta sem confirmacao")
                return result
        except urllib.error.HTTPError as exc:
            msg=exc.read(900).decode("utf-8","replace")
            if exc.code not in (429,502,503,504) or attempt == 4:
                raise RuntimeError(f"HTTP {exc.code}: {msg}") from exc
            print(f"HTTP {exc.code}; tentativa {attempt + 1}/4")
            time.sleep(attempt * 4)
        except (TimeoutError, urllib.error.URLError) as exc:
            if attempt == 4:
                raise RuntimeError("Erro de conexao: confira o ultimo mes importado antes de repetir") from exc
            time.sleep(attempt * 4)


def main():
    a=argparse.ArgumentParser(description=__doc__)
    a.add_argument("--arquivo", required=True)
    a.add_argument("--ano", type=int, default=2026)
    a.add_argument("--ate", default="2026-11")
    actions=a.add_mutually_exclusive_group()
    actions.add_argument("--conferir", action="store_true")
    actions.add_argument("--enviar", action="store_true")
    a.add_argument("--url", default=os.getenv("TIM_BACKEND_URL", URL))
    a.add_argument("--auditoria", default="tim_detalhes_auditoria.json")
    args=a.parse_args()
    if not args.enviar:
        args.conferir=True
    if not re.fullmatch(r"20\d{2}-(0[1-9]|1[0-2])",args.ate) or not args.ate.startswith(str(args.ano)):
        raise ValueError("--ate precisa pertencer ao --ano")
    path=Path(args.arquivo)
    if not path.is_file():
        raise FileNotFoundError(path)
    print("Consolidando vendedores e produtos TIM:", path.name)
    data,summary=aggregate(path,args.ano,args.ate)
    Path(args.auditoria).write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding="utf8")
    print(json.dumps(summary,ensure_ascii=False,indent=2))
    if args.conferir:
        print("CONFERENCIA FINALIZADA, nada enviado")
        return
    secret=token()
    for item in data:
        result=send(args.url,secret,item)
        print("DETALHES TIM PUBLICADOS:",item["month"], json.dumps(result,ensure_ascii=False))
    print("TODOS OS MESES CONFIRMADOS. O Python diario continua independente.")

if __name__=="__main__":
    try:
        main()
    except Exception as exc:
        print("ERRO:",str(exc), file=sys.stderr)
        sys.exit(1)
