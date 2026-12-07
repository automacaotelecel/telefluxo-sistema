#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TeleFluxo: aciona o fechamento diário no Render, SEM buscar vendas localmente.

    py backend/scripts/enviar_fechamento_diario.py --conferir
    py backend/scripts/enviar_fechamento_diario.py --enviar

O servidor é a fonte da data (Brasília) e só permite o envio após 22h40,
com vendas sincronizadas após 22h30 e quando a automação estiver habilitada.
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
import urllib.error
import urllib.request

DEFAULT_SERVER = "https://telefluxo-aplicacao.onrender.com"
VAR = "TELEFLUXO_CLOSE_JOB_TOKEN"


def get_token() -> str:
    key = os.environ.get(VAR, "").strip()
    if len(key) < 32 and os.name == "nt":
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as registry:
                key = str(winreg.QueryValueEx(registry, VAR)[0]).strip()
        except (OSError, ImportError):
            pass
    if len(key) < 32 and sys.stdin.isatty():
        key = getpass.getpass(f"Informe {VAR} (entrada oculta): ").strip()
    if len(key) < 32:
        raise ValueError(f"{VAR} ausente (mínimo 32 caracteres). Configure no Windows para usar no agendamento.")
    return key


def post(url: str, token: str, dry_run: bool):
    payload = json.dumps({"dry_run": dry_run}).encode("utf-8")
    request = urllib.request.Request(
        url.rstrip("/") + "/api/notifications/daily/automation",
        data=payload, method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + token,
            "User-Agent": "TeleFluxo-Fechamento-Windows/1.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=90) as response:
            return response.status, json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        try:
            response = json.loads(error.read(100_000).decode("utf-8", "replace"))
        except (ValueError, UnicodeDecodeError):
            response = {"error": f"HTTP {error.code}"}
        return error.code, response


def main() -> int:
    parser = argparse.ArgumentParser(description="Consulta ou envia o fechamento diário TeleFluxo.")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--conferir", action="store_true", help="Somente avalia fontes, SEM enviar notificações.")
    mode.add_argument("--enviar", action="store_true", help="Envia APÓS 22h40, se todas as validações passarem.")
    parser.add_argument("--url", default=os.environ.get("TELEFLUXO_BACKEND_URL", DEFAULT_SERVER), help="URL base do backend Render.")
    args = parser.parse_args()
    base = args.url.rstrip("/")
    if not base.startswith("https://") and not base.startswith("http://localhost:") and not base.startswith("http://127.0.0.1:"):
        raise ValueError("Por segurança, o backend deve utilizar HTTPS (ou localhost no desenvolvimento).")
    code, result = post(base, get_token(), dry_run=args.conferir)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if code != 200 or not result.get("ok"):
        print(f"FECHAMENTO NÃO ENVIADO: HTTP {code}.", file=sys.stderr)
        return 1
    if args.conferir:
        warnings = result.get("warnings") or []
        if warnings:
            print("CONFERÊNCIA: ainda não pronto. NENHUMA notificação enviada.")
        else:
            print("CONFERÊNCIA: fontes prontas. NENHUMA notificação enviada.")
        return 0
    delivery = result.get("result") or {}
    if delivery.get("failed"):
        print("ATENÇÃO: alguns dispositivos recusaram o push; consulte o resultado.", file=sys.stderr)
        return 2
    print("FECHAMENTO ENVIADO: serviço push aceitou os envios. Confira os dispositivos inscritos.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, urllib.error.URLError, TimeoutError) as exc:
        print(f"ERRO: {exc}", file=sys.stderr)
        sys.exit(1)
