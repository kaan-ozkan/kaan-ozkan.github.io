"""Personal local item index. Public facts have source URLs and timestamps."""
from __future__ import annotations

import gzip
import os
import json
import re
import sqlite3
import time
from datetime import datetime, timezone
from contextlib import contextmanager
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, HTTPRedirectHandler, build_opener

ROOT = Path(__file__).resolve().parents[1]
STATE = Path(os.environ.get('LUSUS_STATE_DIR', str(ROOT / '.local' / 'lusus'))).resolve()
SITE = 'https://kaan-ozkan.github.io'
RECIPE_URL = 'https://auctionhouse.tk.gg/api/recipes'
ALLOWED_HOSTS = {'kaan-ozkan.github.io', 'auctionhouse.tk.gg', 'foreverdb.net'}


def utc():
    return datetime.now(timezone.utc).isoformat()


class FixedRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        target, original = urlsplit(newurl), urlsplit(request.full_url)
        if target.scheme != 'https' or target.hostname != original.hostname:
            raise ValueError('Cross-host reference redirect rejected')
        return super().redirect_request(request, fp, code, msg, headers, newurl)


def download(url, limit=20_000_000, timeout=15):
    target = urlsplit(url)
    if target.scheme != 'https' or target.hostname not in ALLOWED_HOSTS:
        raise ValueError('Unsupported data source')
    request = Request(url, headers={'User-Agent': 'Mozilla/5.0 (Lusus personal item research)', 'Accept': 'application/json,text/html'})
    deadline = time.monotonic() + timeout
    with build_opener(FixedRedirect()).open(request, timeout=timeout) as response:
        chunks, size = [], 0
        while True:
            if time.monotonic() > deadline: raise TimeoutError('Source exceeded its time budget')
            chunk = response.read1(min(65536, limit + 1 - size))
            if not chunk: return b''.join(chunks)
            size += len(chunk)
            if size > limit: raise ValueError('Source exceeds size limit')
            chunks.append(chunk)


def public_json(url):
    raw = download(url)
    if urlsplit(url).path.endswith('.gz'):
        raw = gzip.decompress(raw)
        if len(raw) > 40_000_000:
            raise ValueError('Decompressed source too large')
    return json.loads(raw)


class ItemText(HTMLParser):
    def __init__(self):
        super().__init__(); self.active = False; self.skip = 0; self.heading = False; self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style', 'svg'): self.skip += 1
        if tag == 'h1': self.active = True
        if tag == 'h2': self.heading = True
        if tag in ('p', 'li', 'div', 'h1', 'h2'): self.parts.append('\n')

    def handle_endtag(self, tag):
        if tag in ('script', 'style', 'svg'): self.skip = max(0, self.skip - 1)
        if tag == 'h2': self.heading = False

    def handle_data(self, data):
        if self.heading and 'Top resources' in data: self.active = False
        if self.active and not self.skip: self.parts.append(data.strip() + ' ')


def item_text(html):
    parser = ItemText(); parser.feed(html)
    return clean_reference(re.sub(r'[ \t]+', ' ', ''.join(parser.parts)).strip()[:5000])[:3200]


def clean_reference(text):
    # Public item pages combine static facts with older addon scans from several
    # rulesets/regions. Those prices must never enter the model's market context.
    start = re.search(r"Blizzard's auction house|Auction house \(|Price over time", text, flags=re.I)
    if not start: return text
    tail = text[start.start():]
    end = re.search(r'Where to get it|Created by|Used for|Raw data', tail, flags=re.I)
    return (text[:start.start()] + (tail[end.start():] if end else '')).strip()


class Knowledge:
    def __init__(self, path=None):
        self.path = Path(path or STATE / 'knowledge.sqlite3')
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY,name TEXT NOT NULL,data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS recipes(id INTEGER PRIMARY KEY,output INTEGER,data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS ingredients(recipe INTEGER,item INTEGER,quantity REAL);
                CREATE INDEX IF NOT EXISTS ingredient_item ON ingredients(item);
                CREATE TABLE IF NOT EXISTS documents(item INTEGER PRIMARY KEY,text TEXT,url TEXT,checked TEXT,epoch REAL);
                CREATE VIRTUAL TABLE IF NOT EXISTS item_search USING fts5(name,facts,item UNINDEXED);
                CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT);
            ''')

    @contextmanager
    def connect(self):
        connection = sqlite3.connect(self.path, timeout=20)
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def build(self, snapshot, catalog):
        items = {int(key): dict(value) for key, value in catalog.get('items', {}).items()}
        for key, value in snapshot.get('items', {}).items():
            items.setdefault(int(key), {}).update(value)
        with self.connect() as db:
            db.executescript('DELETE FROM items; DELETE FROM recipes; DELETE FROM ingredients; DELETE FROM item_search;')
            for item_id, meta in items.items():
                meta['id'] = item_id
                meta.setdefault('name', f'Item #{item_id}')
                if 'vendorCopper' not in meta: meta['vendorCopper'] = meta.get('sell')
                if 'vendorBuyCopper' not in meta: meta['vendorBuyCopper'] = meta.get('buy')
                db.execute('INSERT INTO items VALUES(?,?,?)', (item_id, meta['name'], json.dumps(meta)))
            for recipe in catalog.get('recipes', []):
                db.execute('INSERT OR REPLACE INTO recipes VALUES(?,?,?)', (recipe['id'], recipe.get('item'), json.dumps(recipe)))
                for item_id, quantity in recipe.get('r', []):
                    db.execute('INSERT INTO ingredients VALUES(?,?,?)', (recipe['id'], item_id, quantity))
            for item_id, meta in items.items():
                uses = [json.loads(row[0])['name'] for row in db.execute('SELECT r.data FROM recipes r JOIN ingredients i ON i.recipe=r.id WHERE i.item=?', (item_id,))]
                db.execute('INSERT INTO item_search VALUES(?,?,?)', (meta['name'], ' '.join(uses) + ' ' + str(meta.get('category', meta.get('cls', ''))), item_id))
            db.execute('INSERT OR REPLACE INTO metadata VALUES(?,?)', ('builtAt', utc()))
        return self.stats()

    def stats(self):
        with self.connect() as db:
            return {name: db.execute(f'SELECT count(*) FROM {name}').fetchone()[0] for name in ('items', 'recipes', 'documents')}

    def search(self, query, limit=5):
        stop = {'a', 'an', 'the', 'of', 'to', 'for', 'and', 'or', 'in', 'on', 'is', 'it', 'are', 'my', 'me', 'what', 'which', 'how', 'can', 'should', 'would', 'do', 'does', 'with', 'this', 'that', 'latest', 'snapshot', 'market', 'markets', 'buy', 'sell', 'flip', 'flipping', 'advice', 'route', 'selected', 'units', 'gold', 'silver', 'copper'}
        words = [word for word in re.findall(r'[\w]+', query.lower(), re.UNICODE) if word not in stop][:12]
        if not words: return []
        phrase = ' OR '.join('"' + word.replace('"', '') + '"' for word in words)
        with self.connect() as db:
            return [row[0] for row in db.execute('SELECT item FROM item_search WHERE item_search MATCH ? ORDER BY rank LIMIT ?', (phrase, limit))]

    def item(self, item_id):
        with self.connect() as db:
            found = db.execute('SELECT data FROM items WHERE id=?', (item_id,)).fetchone()
            return json.loads(found[0]) if found else None

    def named_matches(self, query, limit=2):
        words=set(re.findall(r'\w+',query.lower()))
        selected=[]
        for item_id in self.search(query,12):
            meta=self.item(item_id) or {}
            name_words=set(re.findall(r'\w+',meta.get('name','').lower()))-{'of','the','a','an','and'}
            if name_words and len(words & name_words)>=min(2,len(name_words)):
                selected.append(item_id)
                if len(selected)>=limit:break
        return selected

    def facts(self, item_id):
        meta = self.item(item_id)
        if not meta: return f'Item #{item_id}: no local metadata. Uses remain unverified.'
        with self.connect() as db:
            direct = [json.loads(row[0]) for row in db.execute('SELECT DISTINCT r.data FROM recipes r JOIN ingredients i ON i.recipe=r.id WHERE i.item=? LIMIT 8', (item_id,))]
            creating = [json.loads(row[0]) for row in db.execute('SELECT data FROM recipes WHERE output=? LIMIT 4', (item_id,))]
            downstream = []
            for recipe in direct:
                downstream += [json.loads(row[0]) for row in db.execute('SELECT DISTINCT r.data FROM recipes r JOIN ingredients i ON i.recipe=r.id WHERE i.item=? LIMIT 5', (recipe.get('item'),))]
        describe = lambda recipe: f"{recipe['name']} ({recipe.get('prof', 'profession unknown')}); creates {recipe.get('qty', '?')} units; ingredients " + ', '.join(f"{qty} × {(self.item(key) or {}).get('name', f'item #{key}')}" for key, qty in recipe.get('r', []))
        unique = {r['id']: r for r in downstream}
        return '\n'.join([
            f"{meta['name']} (ID {item_id}); category {meta.get('category', meta.get('cls', 'unknown'))}; vendor sell {meta.get('vendorCopper')} copper; vendor buy {meta.get('vendorBuyCopper')} copper. Vendor availability is unverified.",
            'Created by: ' + ('; '.join(map(describe, creating)) or 'no recipe recorded'),
            'Ingredient in: ' + ('; '.join(map(describe, direct)) or 'no recipe recorded; other uses remain unverified'),
            'Downstream uses: ' + ('; '.join(map(describe, list(unique.values())[:6])) or 'none in this catalog'),
            'Source: ' + RECIPE_URL,
        ])[:5500]

    def reference(self, item_id, fetch=True):
        with self.connect() as db:
            row = db.execute('SELECT text,url,checked,epoch FROM documents WHERE item=?', (item_id,)).fetchone()
        if row and (not fetch or time.time() - row[3] < 86400):
            return {'text': clean_reference(row[0]), 'url': row[1], 'checkedAt': row[2]}
        if not fetch: return None
        url = f'https://foreverdb.net/item/{item_id}'
        try:
            text = item_text(download(url, 250000, timeout=8).decode('utf-8', errors='replace'))
            if not text: return None
            checked = utc()
            with self.connect() as db:
                db.execute('INSERT OR REPLACE INTO documents VALUES(?,?,?,?,?)', (item_id, text, url, checked, time.time()))
            return {'text': text, 'url': url, 'checkedAt': checked}
        except (OSError, ValueError):
            return {'text': clean_reference(row[0]), 'url': row[1], 'checkedAt': row[2]} if row else None
