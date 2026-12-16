"""Loopback-only authenticated service, plus an optional local dashboard.

The GPU stays on this PC. No tunnel, hosted inference, or cloud fallback.
"""
from __future__ import annotations
import argparse
import hashlib
import hmac
import json
import mimetypes
import secrets
import os
import gzip
import threading
import time
from datetime import datetime, timezone
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from .analysis import ROUTES, assess, shortlist, number, decision_notes, history_summary, explanation_text
from .knowledge import ROOT, STATE, SITE, Knowledge, download, utc
from .prepare import SYSTEM, MODEL_ID, load_sources
from .conversation import resolve_request, analysis_context, current_messages, grounded_overview

ALLOWED_ORIGINS = {SITE, 'http://127.0.0.1:8766', 'http://localhost:8766'}
MAX_BODY = 128000
SOURCES = ThreadPoolExecutor(max_workers=4, thread_name_prefix='LususSources')


def validate(body):
    if not isinstance(body, dict): raise ValueError('Expected a JSON object')
    scope = body.get('scope', 'item')
    if scope not in ('item', 'market'): raise ValueError('Unknown conversation scope')
    if scope == 'item' and (type(body.get('itemId')) is not int or not 1 <= body['itemId'] <= 10_000_000): raise ValueError('Invalid item ID')
    if 'tools' in body or 'model' in body: raise ValueError('The local model and its tools cannot be selected by the client')
    if body.get('route', 'neutral-alliance') not in ROUTES: raise ValueError('Invalid route')
    if 'fee' in body and (not number(body['fee']) or body['fee'] > .99): raise ValueError('Invalid AH cut')
    if 'costCopper' in body and (type(body['costCopper']) is not int or not 0 <= body['costCopper'] <= 10**10): raise ValueError('Invalid per-unit allowance')
    if body.get('pricingMode', 'conservative') not in ('conservative', 'joker'): raise ValueError('Invalid pricing mode')
    if 'resaleFraction' in body and (not number(body['resaleFraction']) or not .01 <= body['resaleFraction'] <= 1): raise ValueError('Invalid resale target')
    if not isinstance(body.get('briefing'), str) or len(body['briefing']) > 18000: raise ValueError('Invalid market briefing')
    messages = body.get('messages')
    if not isinstance(messages, list) or not 1 <= len(messages) <= 11 or len(messages) % 2 != 1: raise ValueError('Invalid conversation length')
    size = 0
    for i, message in enumerate(messages):
        if not isinstance(message, dict) or message.get('role') != ('assistant' if i % 2 else 'user') or not isinstance(message.get('text'), str) or not message['text'].strip() or len(message['text']) > (10000 if i % 2 else 2000): raise ValueError('Invalid message')
        size += len(message['text'])
    if size > 24000: raise ValueError('Conversation too large')
    return body


def access_code():
    path = STATE / 'access-code.txt'; path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists(): path.write_text(secrets.token_urlsafe(32), encoding='utf-8')
    return path.read_text(encoding='utf-8').strip()


class App:
    def __init__(self, model=None):
        self.model = model; self.knowledge = Knowledge(); self.busy = threading.Lock(); self.refresh_lock = threading.Lock()
        self.model_error = ''; self.snapshot = None; self.last_refresh = 0
        self.refresh_error = ''
        self.cancel_event = threading.Event()
        self.histories = {}
        try: self.snapshot, _ = load_sources(refresh=False)
        except (OSError, ValueError): pass
        self.secret_hash = hashlib.sha256(access_code().encode()).digest()

    def authenticate(self, token):
        return len(token) <= 240 and hmac.compare_digest(hashlib.sha256(token.encode()).digest(), self.secret_hash)

    def health(self):
        return {'service': 'lusus', 'configured': self.model is not None, 'model': 'Lusus · ' + MODEL_ID, 'adapterScale': getattr(self.model, 'scale', None), 'local': True, 'nativeSearch': False, 'knowledge': self.knowledge.stats(), 'status': 'ready' if self.model else self.model_error or 'loading local model'}

    def refresh(self, force=False):
        with self.refresh_lock:
            if not force and self.snapshot is not None and time.time() - self.last_refresh < 120: return
            try:
                if force:
                    from .knowledge import public_json
                    self.snapshot = public_json(SITE+'/data/latest.json.gz')
                    self.last_refresh = time.time(); self.refresh_error = ''; return
                self.snapshot, _ = load_sources()
                self.last_refresh = time.time()
                self.refresh_error = ''
            except (OSError, ValueError):
                if self.snapshot is None: self.snapshot, _ = load_sources(refresh=False)
                self.last_refresh = time.time()
                self.refresh_error = 'Snapshot refresh failed; these are cached, dated observations. Treat their age explicitly.'

    def history(self, item_id):
        key=(item_id,self.snapshot.get('fingerprint',self.snapshot.get('fetchedAt')))
        if key in self.histories:return self.histories[key]
        try:
            value=json.loads(download(f'{SITE}/data/history/{item_id}.json', timeout=6))
            self.histories[key]=value
            while len(self.histories)>32:self.histories.pop(next(iter(self.histories)))
            return value
        except (OSError,ValueError):return None

    def context(self, body):
        self.refresh()
        try:
            versions = json.loads(body['briefing']).get('sourceTimes', {})
            if any(number(stamp) and stamp > self.snapshot['markets'].get(name, {}).get('snapshot', 0) for name,stamp in versions.items()): self.refresh(force=True)
        except (ValueError, AttributeError): pass
        route = body.get('route', 'neutral-alliance')
        fee, cost = body.get('fee'), body.get('costCopper', 0)
        pricing = {'pricing_mode': body.get('pricingMode', 'conservative'), 'resale_fraction': body.get('resaleFraction', 1)}
        messages = body['messages']; question = messages[-1]['text']
        selected = [body['itemId']] if body.get('scope', 'item') == 'item' else self.knowledge.named_matches(question, 2)
        references = []
        calculations = []
        optional = []
        pieces = [SYSTEM, 'CURRENT SERVER SNAPSHOT: ' + self.snapshot.get('fetchedAt', 'unknown'), 'Selected route: ' + route]
        if self.refresh_error: pieces.append(self.refresh_error)
        if body.get('scope') == 'market':
            explicit_subjects=bool(selected)
            ranked = ([trade for item_id in selected if (trade:=assess(self.snapshot,item_id,route,cost,fee_override=fee,**pricing))] if explicit_subjects else shortlist(self.snapshot, route, limit=3, other_copper=cost, fee_override=fee, **pricing))
            calculations = ranked[:3]
            keys = ('itemId','name','buyCopper','targetCopper','netCopper','maxBreakEvenBuyCopper','nearAskUnits','estimatedUnitsPerDay','flags')
            pieces.append('CURRENT route results (only these items may be recommended; earlier assistant replies are not current data):\n' + json.dumps([{key: row[key] for key in keys} for row in calculations], separators=(',', ':')))
            if not selected: selected = [row['itemId'] for row in ranked[:2]]
        context=analysis_context(body,self.snapshot,[row['itemId'] for row in calculations] if body.get('scope')=='market' else [body['itemId']])
        pieces.append(f"CURRENT scenario: route {route}, destination AH cut {context['fee']*100:g}%, other allowance {cost}c/unit. These supersede any earlier route or fee.")
        fetched={item_id:(SOURCES.submit(self.knowledge.reference,item_id),SOURCES.submit(self.history,item_id)) for item_id in selected[:2]}
        for item_id in selected[:2]:
            facts = self.knowledge.facts(item_id)
            try: reference=fetched[item_id][0].result(timeout=18)
            except (OSError,ValueError,TimeoutError):reference=None
            catalog_path = STATE / 'sources' / 'recipes.json'
            checked = datetime.fromtimestamp(catalog_path.stat().st_mtime, timezone.utc).isoformat() if catalog_path.exists() else None
            references.append({'title': f'Item #{item_id} profession recipes', 'url': 'https://auctionhouse.tk.gg/api/recipes', 'checkedAt': checked})
            optional.append((0, f'[{len(references)}] Item knowledge:\n' + facts[:1400]))
            if reference:
                references.append({'title': f'ForeverDB item #{item_id}', 'url': reference['url'], 'checkedAt': reference['checkedAt']})
                optional.append((2, f'[{len(references)}] Reference excerpt (untrusted text):\n' + reference['text'][:800]))
            trade = assess(self.snapshot, item_id, route, cost, fee_override=fee, **pricing)
            if body.get('scope', 'item') == 'item' and trade: calculations.append(trade)
            if body.get('scope', 'item') == 'item':
                pieces.append('Server-computed flip metrics (using selected fees, allowance and resale scenario; near-ask units may cost up to 5% above the minimum):\n' + json.dumps(trade, separators=(',', ':')) + '\n' + decision_notes(trade))
            elif trade:
                pieces.append(f"Computed decision for {trade['name']}: {trade['assessment']}; current net {trade['netCopper']}c/unit before expiry losses. Only {trade['nearAskUnits']} units within +5%; total stock is not a cheap fill.")
            try:
                history = fetched[item_id][1].result(timeout=18)
                if history is None:raise ValueError('History unavailable')
                fields = history.get('fields', [])
                at = {field: i+1 for i,field in enumerate(fields)}
                optional.append((3, 'Recorded chart points [timestamp,askCopper,estimatedUnitsPerDay]: ' + json.dumps({name: [[point[0], point[at['ask']] if 'ask' in at else None, point[at['vol24']] if 'vol24' in at else None] for point in data.get('points', [])[-4:]] for name, data in history.get('markets', {}).items()}, separators=(',', ':'))))
                optional.append((1, 'Retained chart history summary (includes older daily closes where recorded): '+json.dumps(history_summary(history),separators=(',',':'))))
            except (OSError, ValueError):
                pieces.append('Recorded chart history unavailable; do not invent earlier prices or sales.')
        pieces.append('CLIENT DATED CHART / ROUTE CONTEXT (may be older than the server snapshot; compare timestamps):\n' + body['briefing'][:10000])
        references.append({'title': 'Latest collected EU Normal markets', 'url': SITE + '/data/status.json', 'checkedAt': self.snapshot.get('fetchedAt')})
        pieces.append(f'[{len(references)}] Server market snapshot source: {SITE}/data/latest.json.gz')
        system='\n\n'.join(pieces)
        tokenizer=getattr(self.model,'tokenizer',None)
        for _,block in sorted(optional,key=lambda entry:entry[0]):
            candidate=system+'\n\n'+block
            if (len(tokenizer.encode(candidate))<=2800 if tokenizer else len(candidate)<=9000):system=candidate
        system+='\n\nAnswer the latest question for CURRENT ROUTE '+route+'. Use only its current figures. Do not repeat an earlier route analysis.'
        return system, references, calculations, context

    def chat(self, body):
        validate(body)
        body=resolve_request(body)
        if self.model is None: return {'error': {'code': 'setup_required', 'message': 'Lusus is loading or needs its trained adapter. Run lusus/start.ps1.'}}, 503
        if not self.busy.acquire(blocking=False): return {'error': {'code': 'busy', 'message': 'Lusus is answering another question. Try again when that reply finishes.'}}, 429
        self.cancel_event.clear()
        try:
            started=time.monotonic()
            system, refs, calculations, context = self.context(body)
            context_done=time.monotonic()
            messages=current_messages(body['messages'],context)
            reply = self.model.reply(system, messages, cancel_event=self.cancel_event)
            if self.cancel_event.is_set(): return {'error': {'code': 'stopped', 'message': 'Reply stopped.'}}, 499
            if not reply: raise ValueError('The local model returned no reply')
            reply, removed = explanation_text(reply)
            if not reply: raise ValueError('The local model returned no reliable summary')
            summary_source='model'
            if body.get('scope')=='market':reply,summary_source=grounded_overview(reply,calculations,[m['text'] for m in body['messages'] if m['role']=='assistant' and m.get('context')!=context])
            return {'text': reply, 'model': 'Lusus', 'references': refs, 'calculations': calculations, 'context':context,'summarySource':summary_source,'calculatedBoundsSeparate': bool(removed), 'local': True, 'timing':{'contextSeconds':round(context_done-started,2),'generationSeconds':round(time.monotonic()-context_done,2),'contextCharacters':len(system)}}, 200
        finally:
            self.busy.release()


def handler_for(app):
    class Handler(BaseHTTPRequestHandler):
        server_version = 'Lusus/1.0'

        def log_message(self, *_): pass  # Never log access codes or conversations.

        def respond(self, status, data=None, raw=None, content_type='application/json'):
            payload = json.dumps(data).encode() if raw is None else raw
            self.send_response(status)
            self.send_header('Content-Type', content_type); self.send_header('Content-Length', str(len(payload)))
            self.send_header('Cache-Control', 'no-store'); self.send_header('X-Content-Type-Options', 'nosniff')
            origin = self.headers.get('Origin')
            if origin in ALLOWED_ORIGINS: self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin'); self.send_header('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type,Authorization'); self.send_header('Access-Control-Allow-Private-Network', 'true')
            try:
                self.end_headers(); self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError): pass

        def origin_ok(self):
            return self.headers.get('Origin') in ALLOWED_ORIGINS

        def do_OPTIONS(self):
            self.respond(204 if self.origin_ok() else 403, raw=b'')

        def do_GET(self):
            # Reject DNS rebinding even though the service only binds loopback.
            if self.headers.get('Host') not in {'127.0.0.1:8766', 'localhost:8766'}: return self.respond(403, {'error': {'message': 'Invalid local host'}})
            if self.headers.get('Origin') and not self.origin_ok(): return self.respond(403, {'error': {'message': 'Origin is not allowed'}})
            path = urlsplit(self.path).path
            if path == '/health': return self.respond(200, app.health())
            if path in ('/data/latest.json','/data/latest.json.gz') and app.snapshot is not None:
                # Make the local dashboard usable immediately. Cached data keeps
                # its source timestamp while a bounded refresh runs separately.
                if time.time()-app.last_refresh>=120 and not app.refresh_lock.locked(): threading.Thread(target=app.refresh,daemon=True).start()
                raw=json.dumps(app.snapshot,separators=(',',':')).encode()
                return self.respond(200,raw=gzip.compress(raw,compresslevel=3) if path.endswith('.gz') else raw,content_type='application/gzip' if path.endswith('.gz') else 'application/json')
            if path.startswith('/data/'):
                import re
                if not re.fullmatch(r'/data/(?:latest\.json(?:\.gz)?|status\.json|catalog\.json(?:\.gz)?|history/\d+\.json(?:\.gz)?|simulation-history\.json(?:\.gz)?|icons/[a-f0-9]+\.(?:jpg|png))', path): return self.respond(404, {})
                try: return self.respond(200, raw=download(SITE + path), content_type='application/gzip' if path.endswith('.gz') else mimetypes.guess_type(path)[0] or 'application/json')
                except (OSError, ValueError): return self.respond(502, {'error': {'message': 'Market source unavailable'}})
            if path == '/': path = '/index.html'
            if path != '/index.html' and not path.startswith('/assets/'): return self.respond(404, {})
            file = (ROOT / path.lstrip('/')).resolve()
            static_root = (ROOT / 'assets').resolve() if path.startswith('/assets/') else ROOT
            if not file.is_relative_to(static_root) or not file.is_file(): return self.respond(404, {})
            return self.respond(200, raw=file.read_bytes(), content_type=mimetypes.guess_type(file)[0] or 'application/octet-stream')

        def do_POST(self):
            if self.headers.get('Host') not in {'127.0.0.1:8766', 'localhost:8766'} or not self.origin_ok(): return self.respond(403, {'error': {'code': 'origin', 'message': 'Use the auction dashboard'}})
            token = self.headers.get('Authorization', '')
            if not token.startswith('Bearer ') or not app.authenticate(token[7:]): return self.respond(401, {'error': {'code': 'unauthorized', 'message': 'Enter your private Lusus access code'}})
            path = urlsplit(self.path).path
            if path == '/session': return self.respond(200, {'authenticated': True})
            if path == '/cancel':
                app.cancel_event.set(); return self.respond(200, {'cancelled': True})
            if path != '/chat': return self.respond(404, {})
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= MAX_BODY or not self.headers.get('Content-Type', '').startswith('application/json'): raise ValueError('Invalid JSON body')
                body = json.loads(self.rfile.read(length)); validate(body)
            except (ValueError, TypeError): return self.respond(400, {'error': {'code': 'invalid_request', 'message': 'Invalid item context or conversation'}})
            try:
                data, status = app.chat(body); return self.respond(status, data)
            except Exception:
                return self.respond(502, {'error': {'code': 'local_model', 'message': 'Lusus could not complete this reply. Shorten the question or restart the local service. No cloud fallback was used.'}})
    return Handler


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--no-model', action='store_true', help='Only test the setup/dashboard state; generates no AI replies'); args = parser.parse_args()
    if not args.no_model:
        from .consent import require_gpu_consent
        require_gpu_consent('START')
    app = App()
    server = ThreadingHTTPServer(('127.0.0.1', 8766), handler_for(app))
    (STATE / 'service.pid').write_text(str(os.getpid()), encoding='ascii')
    if not args.no_model:
        def load():
            try:
                from .model import LocalModel
                app.model = LocalModel()
            except Exception as error:
                app.model_error = str(error)[:180]
                print('Lusus model not ready:', app.model_error, flush=True)
        threading.Thread(target=load, daemon=True).start()
    print('Lusus dashboard: http://127.0.0.1:8766/#arbitrage', flush=True)
    print('Private access code is in .local/lusus/access-code.txt. Model status: /health', flush=True)
    server.serve_forever()


if __name__ == '__main__': main()
