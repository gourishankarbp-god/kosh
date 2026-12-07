#!/usr/bin/env python3
"""Regenerates the TABLES block of web/src/schema.ts from the Room schema JSON (HANDOVER §7).
Usage: scripts/gen-web-schema.py 5"""
import json, re, sys
v = sys.argv[1]
db = json.load(open(f'app/schemas/com.prash.kosh.data.AppDatabase/{v}.json'))['database']
SYNCED = re.findall(r'"([a-z_]+)" to "[A-Za-z]+"', open('app/src/main/java/com/prash/kosh/data/Migrations.kt').read().split('SYNCED_TABLES')[1].split(')')[0])
ents = {e['tableName']: e for e in db['entities']}
kind = {'INTEGER': 'int', 'TEXT': 'text', 'REAL': 'real'}
lines = []
for t in SYNCED:
    e = ents[t]; pk = e['primaryKey']['columnNames'][0]
    cols = []
    for f in e['fields']:
        if f['columnName'] == pk and f['affinity'] == 'INTEGER': continue
        c = f"{{ name: '{f['columnName']}', kind: '{kind[f['affinity']]}', notNull: {'true' if f.get('notNull') else 'false'}"
        if 'defaultValue' in f: c += f", def: '{f['defaultValue'].strip(chr(39))}'"
        cols.append(c + ' }')
    lines.append(f"  {t}: {{ key: '{pk}', cols: [{', '.join(cols)}] }},")
p = 'web/src/schema.ts'; s = open(p).read()
s = re.sub(r'export const TABLES: .*?\n}\n', 'export const TABLES: Record<string, { key: string; cols: Col[] }> = {\n' + '\n'.join(lines) + '\n}\n', s, flags=re.S)
s = re.sub(r'export const TABLE_ORDER = \[.*?\]', 'export const TABLE_ORDER = ' + json.dumps(SYNCED).replace('", "', '", "'), s)
s = re.sub(r'\(app/schemas/\.\.\./\d+\.json\)', f'(app/schemas/.../{v}.json)', s)
open(p, 'w').write(s)
print('tables:', len(SYNCED))
